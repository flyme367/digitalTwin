//! Pure FlatBuffers (`DTPC`) asset folders and asset templates handlers (zero JSON).

use std::collections::{HashMap, HashSet};

use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use flatbuffers::{FlatBufferBuilder, ForwardsUOffset, Vector, WIPOffset};
use serde::Deserialize;
use sqlx::{FromRow, MySql, MySqlConnection, MySqlPool, QueryBuilder, Transaction};
use uuid::Uuid;

use crate::{
    AppState, assets_gc, auth,
    error::ApiError,
    project_catalog_generated::{
        AssetFolderDetailMsg, AssetFolderDetailMsgArgs, AssetFolderItem, AssetFolderItemArgs,
        AssetFolderListMsg, AssetFolderListMsgArgs, AssetProjectRefItem, AssetProjectRefItemArgs,
        AssetReferencesRespMsg, AssetReferencesRespMsgArgs, AssetTemplateDetailMsg,
        AssetTemplateDetailMsgArgs, AssetTemplateItem, AssetTemplateItemArgs, AssetTemplateListMsg,
        AssetTemplateListMsgArgs, AssetTemplateUpsertMsg, AssetTemplateUpsertMsgArgs,
        AssetTrashAction, AssetTrashListMsg, AssetTrashListMsgArgs, AssetVersionItem,
        AssetVersionItemArgs, AssetVersionListMsg, AssetVersionListMsgArgs, CatalogField,
        CatalogFieldArgs, CatalogMessageKind, CatalogValue, CatalogValueArgs, CatalogValueKind,
        ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    },
    projects, scene,
};

pub(crate) const WORKSPACE_SCOPE_HEADER: &str = "x-workspace-scope";
pub(crate) const DEFAULT_OWNER_SCOPE: &str = "default";
const OWNER_SCOPE_LIMIT: usize = 64;

pub(crate) fn extract_owner_scope(headers: &HeaderMap) -> Result<String, ApiError> {
    let Some(raw) = headers.get(WORKSPACE_SCOPE_HEADER) else {
        return Ok(DEFAULT_OWNER_SCOPE.to_owned());
    };
    let text = raw
        .to_str()
        .map_err(|_| {
            ApiError::Invalid("工作空间标识格式无效（仅支持 1-64 位字母、数字、下划线或短横线）")
        })?
        .trim();
    if text.is_empty() {
        return Ok(DEFAULT_OWNER_SCOPE.to_owned());
    }
    if text.len() > OWNER_SCOPE_LIMIT
        || !text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(ApiError::Invalid(
            "工作空间标识格式无效（仅支持 1-64 位字母、数字、下划线或短横线）",
        ));
    }
    Ok(text.to_owned())
}

const NAME_LIMIT: usize = 120;
const SUBCATEGORY_LIMIT: usize = 64;
const PRESET_ID_LIMIT: usize = 96;
const DESCRIPTION_LIMIT: usize = 500;
const CHANGE_NOTE_LIMIT: usize = 255;
const THUMBNAIL_URL_LIMIT: usize = 255;
const THUMBNAIL_MAX_BYTES: usize = 2 * 1024 * 1024;
const PAYLOAD_MAX_BYTES: usize = 30 * 1024 * 1024;
const MAX_CATALOG_DEPTH: usize = 24;

const ALLOWED_CATEGORIES: [&str; 9] = [
    "chart", "text", "media", "control", "map", "3d", "topology", "suite", "shape",
];

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum CatalogValueOwned {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<CatalogValueOwned>),
    Fields(Vec<(String, CatalogValueOwned)>),
}

#[derive(FromRow)]
struct AssetFolderRow {
    id: String,
    name: String,
    parent_id: Option<String>,
    owner_scope: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(FromRow)]
struct AssetTemplateRow {
    id: String,
    folder_id: Option<String>,
    owner_scope: String,
    name: String,
    category: String,
    sub_category: Option<String>,
    preset_id: Option<String>,
    description: Option<String>,
    thumbnail_url: Option<String>,
    payload_fb: Option<Vec<u8>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListTemplatesQuery {
    folder_id: Option<String>,
    category: Option<String>,
    q: Option<String>,
}

struct DecodedFolderUpsert {
    name: Option<String>,
    parent_id: Option<Option<String>>,
}

struct DecodedTemplateUpsert {
    name: Option<String>,
    folder_id: Option<Option<String>>,
    category: Option<String>,
    sub_category: Option<Option<String>>,
    preset_id: Option<Option<String>>,
    description: Option<Option<String>>,
    thumbnail_bytes: Option<Vec<u8>>,
    thumbnail_mime: Option<String>,
    thumbnail_url: Option<Option<String>>,
    payload_fields: Option<Vec<(String, CatalogValueOwned)>>,
    change_note: Option<String>,
}

#[derive(FromRow)]
struct AssetTemplateVersionRow {
    id: String,
    template_id: String,
    version_number: u32,
    name: String,
    category: String,
    sub_category: Option<String>,
    preset_id: Option<String>,
    description: Option<String>,
    thumbnail_url: Option<String>,
    payload_fb: Option<Vec<u8>>,
    change_note: Option<String>,
    created_by: Option<String>,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct AssetTemplateRefLookupRow {
    thumbnail_url: Option<String>,
    payload: String,
    payload_fb: Option<Vec<u8>>,
}

fn fb_created_response(bytes: Vec<u8>) -> Response {
    (
        StatusCode::CREATED,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(scene::FLATBUFFERS_CONTENT_TYPE),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        bytes,
    )
        .into_response()
}

fn timestamp_ms(dt: DateTime<Utc>) -> u64 {
    u64::try_from(dt.timestamp_millis().max(0)).unwrap_or(0)
}

fn decode_catalog_value(
    val: CatalogValue<'_>,
    depth: usize,
) -> Result<CatalogValueOwned, ApiError> {
    if depth >= MAX_CATALOG_DEPTH {
        return Err(ApiError::Invalid("资产模板字段嵌套层级过深"));
    }
    match val.kind() {
        CatalogValueKind::Null => Ok(CatalogValueOwned::Null),
        CatalogValueKind::Bool => Ok(CatalogValueOwned::Bool(val.bool_val())),
        CatalogValueKind::Number => {
            let num = val.num_val();
            if !num.is_finite() {
                return Err(ApiError::Invalid("资产模板数值必须为有限数"));
            }
            Ok(CatalogValueOwned::Number(num))
        }
        CatalogValueKind::Text => Ok(CatalogValueOwned::Text(
            val.text_val().unwrap_or_default().to_owned(),
        )),
        CatalogValueKind::List => {
            let mut out = Vec::new();
            if let Some(items) = val.items() {
                out.reserve(items.len());
                for item in items {
                    out.push(decode_catalog_value(item, depth + 1)?);
                }
            }
            Ok(CatalogValueOwned::List(out))
        }
        CatalogValueKind::Fields => {
            let fields = val
                .fields()
                .map(|vec| decode_catalog_fields(vec, depth + 1))
                .transpose()?
                .unwrap_or_default();
            Ok(CatalogValueOwned::Fields(fields))
        }
        _ => Err(ApiError::Invalid("不支持的资产模板字段值类型")),
    }
}

fn decode_catalog_fields(
    vec: Vector<'_, ForwardsUOffset<CatalogField<'_>>>,
    depth: usize,
) -> Result<Vec<(String, CatalogValueOwned)>, ApiError> {
    if depth >= MAX_CATALOG_DEPTH {
        return Err(ApiError::Invalid("资产模板字段嵌套层级过深"));
    }
    let mut out = Vec::with_capacity(vec.len());
    for field in vec {
        out.push((
            field.key().to_owned(),
            decode_catalog_value(field.value(), depth + 1)?,
        ));
    }
    Ok(out)
}

fn build_catalog_value<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    val: &CatalogValueOwned,
) -> WIPOffset<CatalogValue<'a>> {
    match val {
        CatalogValueOwned::Null => CatalogValue::create(
            fbb,
            &CatalogValueArgs {
                kind: CatalogValueKind::Null,
                ..Default::default()
            },
        ),
        CatalogValueOwned::Bool(b) => CatalogValue::create(
            fbb,
            &CatalogValueArgs {
                kind: CatalogValueKind::Bool,
                bool_val: *b,
                ..Default::default()
            },
        ),
        CatalogValueOwned::Number(n) => CatalogValue::create(
            fbb,
            &CatalogValueArgs {
                kind: CatalogValueKind::Number,
                num_val: *n,
                ..Default::default()
            },
        ),
        CatalogValueOwned::Text(s) => {
            let off = fbb.create_string(s);
            CatalogValue::create(
                fbb,
                &CatalogValueArgs {
                    kind: CatalogValueKind::Text,
                    text_val: Some(off),
                    ..Default::default()
                },
            )
        }
        CatalogValueOwned::List(items) => {
            let offs: Vec<_> = items.iter().map(|i| build_catalog_value(fbb, i)).collect();
            let vec_off = fbb.create_vector(&offs);
            CatalogValue::create(
                fbb,
                &CatalogValueArgs {
                    kind: CatalogValueKind::List,
                    items: Some(vec_off),
                    ..Default::default()
                },
            )
        }
        CatalogValueOwned::Fields(fields) => {
            let vec_off = build_catalog_fields(fbb, fields);
            CatalogValue::create(
                fbb,
                &CatalogValueArgs {
                    kind: CatalogValueKind::Fields,
                    fields: Some(vec_off),
                    ..Default::default()
                },
            )
        }
    }
}

fn build_catalog_fields<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    fields: &[(String, CatalogValueOwned)],
) -> WIPOffset<Vector<'a, ForwardsUOffset<CatalogField<'a>>>> {
    let offs: Vec<_> = fields
        .iter()
        .map(|(k, v)| {
            let key_off = fbb.create_string(k);
            let val_off = build_catalog_value(fbb, v);
            CatalogField::create(
                fbb,
                &CatalogFieldArgs {
                    key: Some(key_off),
                    value: Some(val_off),
                },
            )
        })
        .collect();
    fbb.create_vector(&offs)
}

pub(crate) fn encode_payload_fb(
    fields: &[(String, CatalogValueOwned)],
) -> Result<Vec<u8>, ApiError> {
    validate_payload_fields(fields)?;
    let mut fbb = FlatBufferBuilder::new();
    let fields_off = build_catalog_fields(&mut fbb, fields);
    let upsert = AssetTemplateUpsertMsg::create(
        &mut fbb,
        &AssetTemplateUpsertMsgArgs {
            payload_fields: Some(fields_off),
            has_payload: true,
            ..Default::default()
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetTemplateUpsert,
            asset_template_upsert: Some(upsert),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    let bytes = fbb.finished_data().to_vec();
    if bytes.len() > PAYLOAD_MAX_BYTES {
        return Err(ApiError::Invalid("资产模板体积超过 30 MB 限制"));
    }
    Ok(bytes)
}

pub(crate) fn decode_payload_fb(
    bytes: Option<&[u8]>,
) -> Result<Vec<(String, CatalogValueOwned)>, ApiError> {
    let Some(raw) = bytes.filter(|b| !b.is_empty()) else {
        return Ok(Vec::new());
    };
    if raw.len() > PAYLOAD_MAX_BYTES || !scene::is_dtpc_buffer(raw) {
        return Err(ApiError::Invalid("存储的资产模板 FlatBuffers 载荷无效"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), raw)
        .map_err(|_| ApiError::Invalid("存储的资产模板 FlatBuffers 载荷校验失败"))?;
    let Some(upsert) = env.asset_template_upsert() else {
        return Ok(Vec::new());
    };
    upsert
        .payload_fields()
        .map(|vec| decode_catalog_fields(vec, 0))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn validate_payload_fields(fields: &[(String, CatalogValueOwned)]) -> Result<(), ApiError> {
    for (key, value) in fields {
        match key.as_str() {
            "center" => {
                validate_vec3_value(value, -10_000.0..=10_000.0, false, "资产坐标超出范围")?
            }
            "size" => validate_vec3_value(value, 0.0..=10_000.0, true, "资产尺寸超出范围")?,
            "color" => validate_vec3_value(value, 0.0..=1.0, false, "资产颜色值须在 0 到 1 之间")?,
            _ => {}
        }
    }
    Ok(())
}

fn validate_vec3_value(
    value: &CatalogValueOwned,
    range: std::ops::RangeInclusive<f64>,
    strictly_positive: bool,
    message: &'static str,
) -> Result<(), ApiError> {
    let CatalogValueOwned::List(arr) = value else {
        return Err(ApiError::Invalid(message));
    };
    if arr.len() != 3 {
        return Err(ApiError::Invalid(message));
    }
    for item in arr {
        let CatalogValueOwned::Number(num) = item else {
            return Err(ApiError::Invalid(message));
        };
        if !num.is_finite() || !range.contains(num) || (strictly_positive && *num <= 0.0) {
            return Err(ApiError::Invalid(message));
        }
    }
    Ok(())
}

fn build_folder_item<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    row: &AssetFolderRow,
) -> WIPOffset<AssetFolderItem<'a>> {
    let id = fbb.create_string(&row.id);
    let name = fbb.create_string(&row.name);
    let parent_id = row.parent_id.as_deref().map(|s| fbb.create_string(s));
    let owner_scope = fbb.create_string(&row.owner_scope);
    AssetFolderItem::create(
        fbb,
        &AssetFolderItemArgs {
            id: Some(id),
            name: Some(name),
            parent_id,
            created_at_ms: timestamp_ms(row.created_at),
            updated_at_ms: timestamp_ms(row.updated_at),
            deleted_at_ms: row.deleted_at.map_or(0, timestamp_ms),
            owner_scope: Some(owner_scope),
        },
    )
}

fn encode_folder_list_dtpc(rows: &[AssetFolderRow]) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let item_offs: Vec<_> = rows
        .iter()
        .map(|r| build_folder_item(&mut fbb, r))
        .collect();
    let items_vec = fbb.create_vector(&item_offs);
    let list_msg = AssetFolderListMsg::create(
        &mut fbb,
        &AssetFolderListMsgArgs {
            items: Some(items_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetFolderList,
            asset_folder_list: Some(list_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn encode_folder_detail_dtpc(row: &AssetFolderRow) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let item_off = build_folder_item(&mut fbb, row);
    let detail_msg = AssetFolderDetailMsg::create(
        &mut fbb,
        &AssetFolderDetailMsgArgs {
            item: Some(item_off),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetFolderDetail,
            asset_folder_detail: Some(detail_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn build_template_item<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    row: &AssetTemplateRow,
) -> Result<WIPOffset<AssetTemplateItem<'a>>, ApiError> {
    let payload_fields = decode_payload_fb(row.payload_fb.as_deref())?;
    let id = fbb.create_string(&row.id);
    let folder_id = row.folder_id.as_deref().map(|s| fbb.create_string(s));
    let name = fbb.create_string(&row.name);
    let category = fbb.create_string(&row.category);
    let sub_category = row.sub_category.as_deref().map(|s| fbb.create_string(s));
    let preset_id = row.preset_id.as_deref().map(|s| fbb.create_string(s));
    let description = row.description.as_deref().map(|s| fbb.create_string(s));
    let thumbnail_url = row.thumbnail_url.as_deref().map(|s| fbb.create_string(s));
    let owner_scope = fbb.create_string(&row.owner_scope);
    let fields_vec = build_catalog_fields(fbb, &payload_fields);
    Ok(AssetTemplateItem::create(
        fbb,
        &AssetTemplateItemArgs {
            id: Some(id),
            folder_id,
            name: Some(name),
            category: Some(category),
            sub_category,
            preset_id,
            description,
            thumbnail_url,
            payload_fields: Some(fields_vec),
            created_at_ms: timestamp_ms(row.created_at),
            updated_at_ms: timestamp_ms(row.updated_at),
            deleted_at_ms: row.deleted_at.map_or(0, timestamp_ms),
            owner_scope: Some(owner_scope),
        },
    ))
}

fn encode_trash_list_dtpc(
    folders: &[AssetFolderRow],
    templates: &[AssetTemplateRow],
) -> Result<Vec<u8>, ApiError> {
    let mut fbb = FlatBufferBuilder::new();
    let folder_offs: Vec<_> = folders
        .iter()
        .map(|f| build_folder_item(&mut fbb, f))
        .collect();
    let folders_vec = fbb.create_vector(&folder_offs);
    let mut template_offs = Vec::with_capacity(templates.len());
    for tpl in templates {
        template_offs.push(build_template_item(&mut fbb, tpl)?);
    }
    let templates_vec = fbb.create_vector(&template_offs);
    let trash_msg = AssetTrashListMsg::create(
        &mut fbb,
        &AssetTrashListMsgArgs {
            folders: Some(folders_vec),
            templates: Some(templates_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetTrashList,
            asset_trash_list: Some(trash_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(fbb.finished_data().to_vec())
}

fn encode_ok_dtpc() -> Vec<u8> {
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

fn encode_template_list_dtpc(rows: &[AssetTemplateRow]) -> Result<Vec<u8>, ApiError> {
    let mut fbb = FlatBufferBuilder::new();
    let mut item_offs = Vec::with_capacity(rows.len());
    for row in rows {
        item_offs.push(build_template_item(&mut fbb, row)?);
    }
    let items_vec = fbb.create_vector(&item_offs);
    let list_msg = AssetTemplateListMsg::create(
        &mut fbb,
        &AssetTemplateListMsgArgs {
            items: Some(items_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetTemplateList,
            asset_template_list: Some(list_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(fbb.finished_data().to_vec())
}

fn encode_template_detail_dtpc(row: &AssetTemplateRow) -> Result<Vec<u8>, ApiError> {
    let mut fbb = FlatBufferBuilder::new();
    let item_off = build_template_item(&mut fbb, row)?;
    let detail_msg = AssetTemplateDetailMsg::create(
        &mut fbb,
        &AssetTemplateDetailMsgArgs {
            item: Some(item_off),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetTemplateDetail,
            asset_template_detail: Some(detail_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(fbb.finished_data().to_vec())
}

fn decode_folder_upsert(bytes: &[u8]) -> Result<DecodedFolderUpsert, ApiError> {
    if bytes.len() > PAYLOAD_MAX_BYTES || !scene::is_dtpc_buffer(bytes) {
        return Err(ApiError::Invalid("请求体不是有效的 DTPC FlatBuffers"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), bytes)
        .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
    if env.kind() != CatalogMessageKind::AssetFolderUpsert {
        return Err(ApiError::Invalid("DTPC 消息类型不是 AssetFolderUpsert"));
    }
    let upsert = env
        .asset_folder_upsert()
        .ok_or(ApiError::Invalid("缺少 AssetFolderUpsert 载荷"))?;
    let parent_id = if upsert.clear_parent_id() {
        Some(None)
    } else {
        upsert.parent_id().map(|s| Some(s.to_owned()))
    };
    Ok(DecodedFolderUpsert {
        name: upsert.name().map(str::to_owned),
        parent_id,
    })
}

fn decode_template_upsert(bytes: &[u8]) -> Result<DecodedTemplateUpsert, ApiError> {
    if bytes.len() > PAYLOAD_MAX_BYTES || !scene::is_dtpc_buffer(bytes) {
        return Err(ApiError::Invalid("请求体不是有效的 DTPC FlatBuffers"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), bytes)
        .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
    if env.kind() != CatalogMessageKind::AssetTemplateUpsert {
        return Err(ApiError::Invalid("DTPC 消息类型不是 AssetTemplateUpsert"));
    }
    let upsert = env
        .asset_template_upsert()
        .ok_or(ApiError::Invalid("缺少 AssetTemplateUpsert 载荷"))?;
    let folder_id = if upsert.clear_folder_id() {
        Some(None)
    } else {
        upsert.folder_id().map(|s| Some(s.to_owned()))
    };
    let sub_category = if upsert.clear_sub_category() {
        Some(None)
    } else {
        upsert.sub_category().map(|s| Some(s.to_owned()))
    };
    let preset_id = if upsert.clear_preset_id() {
        Some(None)
    } else {
        upsert.preset_id().map(|s| Some(s.to_owned()))
    };
    let description = if upsert.clear_description() {
        Some(None)
    } else {
        upsert.description().map(|s| Some(s.to_owned()))
    };
    let thumbnail_url = if upsert.clear_thumbnail_url() {
        Some(None)
    } else {
        upsert.thumbnail_url().map(|s| Some(s.to_owned()))
    };
    let payload_fields = if upsert.has_payload() || upsert.payload_fields().is_some() {
        Some(
            upsert
                .payload_fields()
                .map(|vec| decode_catalog_fields(vec, 0))
                .transpose()?
                .unwrap_or_default(),
        )
    } else {
        None
    };

    Ok(DecodedTemplateUpsert {
        name: upsert.name().map(str::to_owned),
        folder_id,
        category: upsert.category().map(str::to_owned),
        sub_category,
        preset_id,
        description,
        thumbnail_bytes: upsert
            .thumbnail_bytes()
            .filter(|v| !v.is_empty())
            .map(|v| v.bytes().to_vec()),
        thumbnail_mime: upsert.thumbnail_mime().map(str::to_owned),
        thumbnail_url,
        payload_fields,
        change_note: upsert
            .change_note()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
    })
}

pub(crate) async fn list_templates(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(filter): Query<ListTemplatesQuery>,
) -> Result<Response, ApiError> {
    let resolved_scope = auth::resolve_owner_scope(&state.auth, &headers)?;
    let owner_scope = resolved_scope.owner_scope;
    let mut query = QueryBuilder::new(
        "SELECT id, folder_id, owner_scope, name, category, sub_category, preset_id, description, thumbnail_url, payload_fb, created_at, updated_at, deleted_at
         FROM asset_templates WHERE deleted_at IS NULL AND owner_scope = ",
    );
    query.push_bind(owner_scope);

    if let Some(folder_id) = filter
        .folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if folder_id == "root" {
            query.push(" AND folder_id IS NULL");
        } else {
            let normalized = normalize_uuid(folder_id, "资产目录不存在")?;
            query.push(" AND folder_id = ").push_bind(normalized);
        }
    }
    if let Some(category) = filter
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let validated = validate_category(category)?;
        query
            .push(" AND category = ")
            .push_bind(validated.to_owned());
    }
    if let Some(keyword) = filter.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let pattern = format!("%{keyword}%");
        query
            .push(" AND (name LIKE ")
            .push_bind(pattern.clone())
            .push(" OR description LIKE ")
            .push_bind(pattern)
            .push(")");
    }

    query.push(" ORDER BY updated_at DESC, id");
    let rows = query
        .build_query_as::<AssetTemplateRow>()
        .fetch_all(&state.mysql)
        .await?;

    Ok(scene::fb_response(encode_template_list_dtpc(&rows)?))
}

pub(crate) async fn create_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let resolved_scope = auth::resolve_owner_scope(&state.auth, &headers)?;
    let owner_scope = resolved_scope.owner_scope.clone();
    let actor = resolved_scope.actor_label();
    let input = decode_template_upsert(&body)?;
    let raw_name = input
        .name
        .as_deref()
        .ok_or(ApiError::Invalid("资产名称须为 1 到 120 个字符"))?;
    let name = projects::validate_label(raw_name, NAME_LIMIT, "资产名称须为 1 到 120 个字符")?;
    let raw_category = input
        .category
        .as_deref()
        .ok_or(ApiError::Invalid("不支持的资产分类"))?;
    let category = validate_category(raw_category)?;
    let folder_id =
        projects::normalize_folder_id(input.folder_id.as_ref().and_then(|v| v.as_deref()))?;
    let sub_category = normalize_optional_label(
        input.sub_category.as_ref().and_then(|v| v.as_deref()),
        SUBCATEGORY_LIMIT,
        "子分类名称须为 1 到 64 个字符",
    )?;
    let preset_id = normalize_optional_ascii(
        input.preset_id.as_ref().and_then(|v| v.as_deref()),
        PRESET_ID_LIMIT,
        "预设标识格式无效",
    )?;
    let description = normalize_optional_label(
        input.description.as_ref().and_then(|v| v.as_deref()),
        DESCRIPTION_LIMIT,
        "资产描述须在 500 个字符以内",
    )?;
    let change_note = normalize_optional_label(
        input.change_note.as_deref(),
        CHANGE_NOTE_LIMIT,
        "版本说明须在 255 个字符以内",
    )?;
    let payload_fields = input.payload_fields.unwrap_or_default();
    let payload_fb = encode_payload_fb(&payload_fields)?;

    let thumbnail_url = resolve_thumbnail_url(
        &state,
        input.thumbnail_bytes.as_deref(),
        input.thumbnail_mime.as_deref(),
        input.thumbnail_url.as_ref().and_then(|v| v.as_deref()),
    )
    .await?;

    let mut transaction = start_asset_write(&state.mysql).await?;
    validate_asset_folder(&mut transaction, folder_id.as_deref(), None, &owner_scope).await?;

    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO asset_templates
            (id, folder_id, owner_scope, name, category, sub_category, preset_id, description, thumbnail_url, payload, payload_fb)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)",
    )
    .bind(&id)
    .bind(folder_id.as_deref())
    .bind(&owner_scope)
    .bind(name)
    .bind(category)
    .bind(sub_category.as_deref())
    .bind(preset_id.as_deref())
    .bind(description.as_deref())
    .bind(thumbnail_url.as_deref())
    .bind(&payload_fb)
    .execute(&mut *transaction)
    .await?;

    let row = load_template(&mut transaction, &id, &owner_scope).await?;
    insert_template_version(
        &mut transaction,
        &row,
        1,
        change_note.as_deref().or(Some("初始版本")),
        actor,
    )
    .await?;
    transaction.commit().await?;
    Ok(fb_created_response(encode_template_detail_dtpc(&row)?))
}

pub(crate) async fn update_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let resolved_scope = auth::resolve_owner_scope(&state.auth, &headers)?;
    let owner_scope = resolved_scope.owner_scope.clone();
    let actor = resolved_scope.actor_label();
    let input = decode_template_upsert(&body)?;
    let name = input
        .name
        .as_deref()
        .map(|v| projects::validate_label(v, NAME_LIMIT, "资产名称须为 1 到 120 个字符"))
        .transpose()?;
    let category = input
        .category
        .as_deref()
        .map(validate_category)
        .transpose()?;
    let folder_dest = input
        .folder_id
        .as_ref()
        .map(|v| projects::normalize_folder_id(v.as_deref()))
        .transpose()?;
    let sub_category = input
        .sub_category
        .as_ref()
        .map(|v| {
            normalize_optional_label(
                v.as_deref(),
                SUBCATEGORY_LIMIT,
                "子分类名称须为 1 到 64 个字符",
            )
        })
        .transpose()?;
    let preset_id = input
        .preset_id
        .as_ref()
        .map(|v| normalize_optional_ascii(v.as_deref(), PRESET_ID_LIMIT, "预设标识格式无效"))
        .transpose()?;
    let description = input
        .description
        .as_ref()
        .map(|v| {
            normalize_optional_label(
                v.as_deref(),
                DESCRIPTION_LIMIT,
                "资产描述须在 500 个字符以内",
            )
        })
        .transpose()?;
    let change_note = normalize_optional_label(
        input.change_note.as_deref(),
        CHANGE_NOTE_LIMIT,
        "版本说明须在 255 个字符以内",
    )?;
    let payload_fb = input
        .payload_fields
        .as_deref()
        .map(encode_payload_fb)
        .transpose()?;

    let explicit_thumb = if let Some(bytes) = input.thumbnail_bytes.as_deref() {
        Some(
            resolve_thumbnail_url(&state, Some(bytes), input.thumbnail_mime.as_deref(), None)
                .await?,
        )
    } else if let Some(ref thumb_opt) = input.thumbnail_url {
        Some(resolve_thumbnail_url(&state, None, None, thumb_opt.as_deref()).await?)
    } else {
        None
    };

    let mut transaction = start_asset_write(&state.mysql).await?;
    let record = load_template(&mut transaction, &id, &owner_scope).await?;
    let max_version_raw: u64 = sqlx::query_scalar(
        "SELECT CAST(COALESCE(MAX(version_number), 0) AS UNSIGNED) FROM asset_template_versions WHERE template_id = ? AND owner_scope = ?",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_one(&mut *transaction)
    .await?;
    let max_version = u32::try_from(max_version_raw).unwrap_or(u32::MAX);
    let base_version = if max_version == 0 {
        insert_template_version(&mut transaction, &record, 1, Some("历史基线版本"), None).await?;
        1_u32
    } else {
        max_version
    };
    let next_folder = match folder_dest {
        Some(dest) => {
            validate_asset_folder(&mut transaction, dest.as_deref(), None, &owner_scope).await?;
            dest
        }
        None => record.folder_id,
    };

    let next_payload_fb = payload_fb.or(record.payload_fb);

    sqlx::query(
        "UPDATE asset_templates
         SET folder_id = ?, name = ?, category = ?, sub_category = ?, preset_id = ?,
             description = ?, thumbnail_url = ?, payload = '', payload_fb = ?, updated_at = UTC_TIMESTAMP(6)
         WHERE id = ? AND owner_scope = ?",
    )
    .bind(next_folder.as_deref())
    .bind(name.unwrap_or(&record.name))
    .bind(category.unwrap_or(&record.category))
    .bind(sub_category.unwrap_or(record.sub_category).as_deref())
    .bind(preset_id.unwrap_or(record.preset_id).as_deref())
    .bind(description.unwrap_or(record.description).as_deref())
    .bind(explicit_thumb.unwrap_or(record.thumbnail_url).as_deref())
    .bind(next_payload_fb.as_deref())
    .bind(&id)
    .bind(&owner_scope)
    .execute(&mut *transaction)
    .await?;

    let updated = load_template(&mut transaction, &id, &owner_scope).await?;
    insert_template_version(
        &mut transaction,
        &updated,
        base_version.saturating_add(1),
        change_note.as_deref().or(Some("更新资产")),
        actor,
    )
    .await?;
    transaction.commit().await?;
    Ok(scene::fb_response(encode_template_detail_dtpc(&updated)?))
}

pub(crate) async fn delete_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let result = sqlx::query(
        "UPDATE asset_templates SET deleted_at = UTC_TIMESTAMP(6) WHERE id = ? AND owner_scope = ? AND deleted_at IS NULL",
    )
    .bind(&id)
    .bind(&owner_scope)
    .execute(&state.mysql)
    .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn list_folders(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let rows = sqlx::query_as::<_, AssetFolderRow>(
        "SELECT id, name, parent_id, owner_scope, created_at, updated_at, deleted_at
         FROM asset_folders WHERE deleted_at IS NULL AND owner_scope = ? ORDER BY updated_at DESC, id",
    )
    .bind(&owner_scope)
    .fetch_all(&state.mysql)
    .await?;
    Ok(scene::fb_response(encode_folder_list_dtpc(&rows)))
}

pub(crate) async fn create_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let input = decode_folder_upsert(&body)?;
    let raw_name = input
        .name
        .as_deref()
        .ok_or(ApiError::Invalid("文件夹名称须为 1 到 120 个字符"))?;
    let name = projects::validate_label(raw_name, NAME_LIMIT, "文件夹名称须为 1 到 120 个字符")?;
    let parent_id =
        projects::normalize_folder_id(input.parent_id.as_ref().and_then(|v| v.as_deref()))?;

    let mut transaction = start_asset_write(&state.mysql).await?;
    validate_asset_folder(&mut transaction, parent_id.as_deref(), None, &owner_scope).await?;

    let id = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO asset_folders (id, name, parent_id, owner_scope) VALUES (?, ?, ?, ?)")
        .bind(&id)
        .bind(name)
        .bind(parent_id.as_deref())
        .bind(&owner_scope)
        .execute(&mut *transaction)
        .await?;

    let row = load_folder(&mut transaction, &id, &owner_scope).await?;
    transaction.commit().await?;
    Ok(fb_created_response(encode_folder_detail_dtpc(&row)))
}

pub(crate) async fn update_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let input = decode_folder_upsert(&body)?;
    let name = input
        .name
        .as_deref()
        .map(|v| projects::validate_label(v, NAME_LIMIT, "文件夹名称须为 1 到 120 个字符"))
        .transpose()?;
    let parent_dest = input
        .parent_id
        .as_ref()
        .map(|v| projects::normalize_folder_id(v.as_deref()))
        .transpose()?;

    let mut transaction = start_asset_write(&state.mysql).await?;
    let record = load_folder(&mut transaction, &id, &owner_scope).await?;
    let next_parent = match parent_dest {
        Some(dest) => {
            validate_asset_folder(
                &mut transaction,
                dest.as_deref(),
                Some(&record.id),
                &owner_scope,
            )
            .await?;
            dest
        }
        None => record.parent_id,
    };

    sqlx::query(
        "UPDATE asset_folders SET name = ?, parent_id = ?, updated_at = UTC_TIMESTAMP(6) WHERE id = ? AND owner_scope = ?",
    )
    .bind(name.unwrap_or(&record.name))
    .bind(next_parent.as_deref())
    .bind(&id)
    .bind(&owner_scope)
    .execute(&mut *transaction)
    .await?;

    let updated = load_folder(&mut transaction, &id, &owner_scope).await?;
    transaction.commit().await?;
    Ok(scene::fb_response(encode_folder_detail_dtpc(&updated)))
}

pub(crate) async fn delete_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let mut transaction = start_asset_write(&state.mysql).await?;
    let folder = load_folder(&mut transaction, &id, &owner_scope).await?;
    let folder_ids =
        collect_folder_subtree_ids(&mut transaction, &folder.id, &owner_scope, false).await?;

    for batch in folder_ids.chunks(500) {
        let mut tpl_query = QueryBuilder::<MySql>::new(
            "UPDATE asset_templates SET deleted_at = UTC_TIMESTAMP(6) WHERE deleted_at IS NULL AND owner_scope = ",
        );
        tpl_query.push_bind(&owner_scope);
        tpl_query.push(" AND folder_id IN (");
        let mut sep = tpl_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        tpl_query.build().execute(&mut *transaction).await?;

        let mut fld_query = QueryBuilder::<MySql>::new(
            "UPDATE asset_folders SET deleted_at = UTC_TIMESTAMP(6) WHERE deleted_at IS NULL AND owner_scope = ",
        );
        fld_query.push_bind(&owner_scope);
        fld_query.push(" AND id IN (");
        let mut sep = fld_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        fld_query.build().execute(&mut *transaction).await?;
    }

    transaction.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn list_trash(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let folders = sqlx::query_as::<_, AssetFolderRow>(
        "SELECT id, name, parent_id, owner_scope, created_at, updated_at, deleted_at
         FROM asset_folders WHERE deleted_at IS NOT NULL AND owner_scope = ?
         ORDER BY deleted_at DESC, id",
    )
    .bind(&owner_scope)
    .fetch_all(&state.mysql)
    .await?;
    let templates = sqlx::query_as::<_, AssetTemplateRow>(
        "SELECT id, folder_id, owner_scope, name, category, sub_category, preset_id, description, thumbnail_url, payload_fb, created_at, updated_at, deleted_at
         FROM asset_templates WHERE deleted_at IS NOT NULL AND owner_scope = ?
         ORDER BY deleted_at DESC, id",
    )
    .bind(&owner_scope)
    .fetch_all(&state.mysql)
    .await?;
    Ok(scene::fb_response(encode_trash_list_dtpc(
        &folders, &templates,
    )?))
}

pub(crate) async fn restore_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let mut transaction = start_asset_write(&state.mysql).await?;
    let row = sqlx::query_as::<_, AssetTemplateRow>(
        "SELECT id, folder_id, owner_scope, name, category, sub_category, preset_id, description, thumbnail_url, payload_fb, created_at, updated_at, deleted_at
         FROM asset_templates WHERE id = ? AND owner_scope = ? AND deleted_at IS NOT NULL FOR UPDATE",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(ApiError::NotFound)?;

    let clear_folder = if let Some(ref fid) = row.folder_id {
        let active: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM asset_folders WHERE id = ? AND owner_scope = ? AND deleted_at IS NULL",
        )
        .bind(fid)
        .bind(&owner_scope)
        .fetch_optional(&mut *transaction)
        .await?;
        active.is_none()
    } else {
        false
    };

    if clear_folder {
        sqlx::query(
            "UPDATE asset_templates SET folder_id = NULL, deleted_at = NULL, updated_at = UTC_TIMESTAMP(6) WHERE id = ? AND owner_scope = ?",
        )
        .bind(&id)
        .bind(&owner_scope)
        .execute(&mut *transaction)
        .await?;
    } else {
        sqlx::query(
            "UPDATE asset_templates SET deleted_at = NULL, updated_at = UTC_TIMESTAMP(6) WHERE id = ? AND owner_scope = ?",
        )
        .bind(&id)
        .bind(&owner_scope)
        .execute(&mut *transaction)
        .await?;
    }

    let restored = load_template(&mut transaction, &id, &owner_scope).await?;
    transaction.commit().await?;
    Ok(scene::fb_response(encode_template_detail_dtpc(&restored)?))
}

pub(crate) async fn purge_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let mut transaction = start_asset_write(&state.mysql).await?;
    let result = sqlx::query(
        "DELETE FROM asset_templates WHERE id = ? AND owner_scope = ? AND deleted_at IS NOT NULL",
    )
    .bind(&id)
    .bind(&owner_scope)
    .execute(&mut *transaction)
    .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    sqlx::query("DELETE FROM asset_template_versions WHERE template_id = ? AND owner_scope = ?")
        .bind(&id)
        .bind(&owner_scope)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn restore_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let mut transaction = start_asset_write(&state.mysql).await?;
    let folder = sqlx::query_as::<_, AssetFolderRow>(
        "SELECT id, name, parent_id, owner_scope, created_at, updated_at, deleted_at
         FROM asset_folders WHERE id = ? AND owner_scope = ? AND deleted_at IS NOT NULL FOR UPDATE",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(ApiError::NotFound)?;

    let folder_ids =
        collect_folder_subtree_ids(&mut transaction, &folder.id, &owner_scope, true).await?;

    let clear_parent = if let Some(ref pid) = folder.parent_id {
        let active: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM asset_folders WHERE id = ? AND owner_scope = ? AND deleted_at IS NULL",
        )
        .bind(pid)
        .bind(&owner_scope)
        .fetch_optional(&mut *transaction)
        .await?;
        active.is_none()
    } else {
        false
    };

    if clear_parent {
        sqlx::query("UPDATE asset_folders SET parent_id = NULL WHERE id = ? AND owner_scope = ?")
            .bind(&id)
            .bind(&owner_scope)
            .execute(&mut *transaction)
            .await?;
    }

    for batch in folder_ids.chunks(500) {
        let mut fld_query = QueryBuilder::<MySql>::new(
            "UPDATE asset_folders SET deleted_at = NULL, updated_at = UTC_TIMESTAMP(6) WHERE deleted_at IS NOT NULL AND owner_scope = ",
        );
        fld_query.push_bind(&owner_scope);
        fld_query.push(" AND id IN (");
        let mut sep = fld_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        fld_query.build().execute(&mut *transaction).await?;

        let mut tpl_query = QueryBuilder::<MySql>::new(
            "UPDATE asset_templates SET deleted_at = NULL, updated_at = UTC_TIMESTAMP(6) WHERE deleted_at IS NOT NULL AND owner_scope = ",
        );
        tpl_query.push_bind(&owner_scope);
        tpl_query.push(" AND folder_id IN (");
        let mut sep = tpl_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        tpl_query.build().execute(&mut *transaction).await?;
    }

    let restored = load_folder(&mut transaction, &id, &owner_scope).await?;
    transaction.commit().await?;
    Ok(scene::fb_response(encode_folder_detail_dtpc(&restored)))
}

pub(crate) async fn purge_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let mut transaction = start_asset_write(&state.mysql).await?;
    let folder = sqlx::query_as::<_, AssetFolderRow>(
        "SELECT id, name, parent_id, owner_scope, created_at, updated_at, deleted_at
         FROM asset_folders WHERE id = ? AND owner_scope = ? AND deleted_at IS NOT NULL FOR UPDATE",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(ApiError::NotFound)?;

    let folder_ids =
        collect_folder_subtree_ids(&mut transaction, &folder.id, &owner_scope, true).await?;

    for batch in folder_ids.chunks(500) {
        let mut ver_query = QueryBuilder::<MySql>::new(
            "DELETE v FROM asset_template_versions v
             INNER JOIN asset_templates t ON t.id = v.template_id
             WHERE t.owner_scope = ",
        );
        ver_query.push_bind(&owner_scope);
        ver_query.push(" AND t.folder_id IN (");
        let mut sep = ver_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        ver_query.build().execute(&mut *transaction).await?;

        let mut tpl_query =
            QueryBuilder::<MySql>::new("DELETE FROM asset_templates WHERE owner_scope = ");
        tpl_query.push_bind(&owner_scope);
        tpl_query.push(" AND folder_id IN (");
        let mut sep = tpl_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        tpl_query.build().execute(&mut *transaction).await?;

        let mut fld_query =
            QueryBuilder::<MySql>::new("DELETE FROM asset_folders WHERE owner_scope = ");
        fld_query.push_bind(&owner_scope);
        fld_query.push(" AND id IN (");
        let mut sep = fld_query.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        fld_query.build().execute(&mut *transaction).await?;
    }

    transaction.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn empty_trash(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    if !body.is_empty() {
        if !scene::is_dtpc_buffer(&body) {
            return Err(ApiError::Invalid("请求体不是有效的 DTPC FlatBuffers"));
        }
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
                .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
        if env.kind() != CatalogMessageKind::AssetTrashActionReq {
            return Err(ApiError::Invalid("DTPC 消息类型必须为 AssetTrashActionReq"));
        }
        let req = env
            .asset_trash_action_req()
            .ok_or(ApiError::Invalid("缺少 AssetTrashActionReq 载荷"))?;
        if req.action() != AssetTrashAction::EmptyTrash {
            return Err(ApiError::Invalid("资产回收站清空操作类型无效"));
        }
    }

    let mut transaction = start_asset_write(&state.mysql).await?;
    sqlx::query(
        "DELETE v FROM asset_template_versions v
         INNER JOIN asset_templates t ON t.id = v.template_id
         WHERE t.deleted_at IS NOT NULL AND t.owner_scope = ?",
    )
    .bind(&owner_scope)
    .execute(&mut *transaction)
    .await?;
    sqlx::query("DELETE FROM asset_templates WHERE deleted_at IS NOT NULL AND owner_scope = ?")
        .bind(&owner_scope)
        .execute(&mut *transaction)
        .await?;
    sqlx::query("DELETE FROM asset_folders WHERE deleted_at IS NOT NULL AND owner_scope = ?")
        .bind(&owner_scope)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(scene::fb_response(encode_ok_dtpc()))
}

async fn insert_template_version(
    transaction: &mut Transaction<'_, MySql>,
    row: &AssetTemplateRow,
    version_number: u32,
    change_note: Option<&str>,
    created_by: Option<&str>,
) -> Result<(), ApiError> {
    let version_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO asset_template_versions
            (id, template_id, owner_scope, version_number, name, category, sub_category, preset_id,
             description, thumbnail_url, payload_fb, change_note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&version_id)
    .bind(&row.id)
    .bind(&row.owner_scope)
    .bind(version_number)
    .bind(&row.name)
    .bind(&row.category)
    .bind(row.sub_category.as_deref())
    .bind(row.preset_id.as_deref())
    .bind(row.description.as_deref())
    .bind(row.thumbnail_url.as_deref())
    .bind(row.payload_fb.as_deref())
    .bind(change_note)
    .bind(created_by)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

fn encode_version_list_dtpc(rows: &[AssetTemplateVersionRow]) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let mut item_offs = Vec::with_capacity(rows.len());
    for row in rows {
        let id = fbb.create_string(&row.id);
        let template_id = fbb.create_string(&row.template_id);
        let name = fbb.create_string(&row.name);
        let category = fbb.create_string(&row.category);
        let sub_category = row.sub_category.as_deref().map(|s| fbb.create_string(s));
        let description = row.description.as_deref().map(|s| fbb.create_string(s));
        let thumbnail_url = row.thumbnail_url.as_deref().map(|s| fbb.create_string(s));
        let change_note = row.change_note.as_deref().map(|s| fbb.create_string(s));
        let created_by = row.created_by.as_deref().map(|s| fbb.create_string(s));
        let payload_byte_len = row
            .payload_fb
            .as_ref()
            .map_or(0, |b| u32::try_from(b.len()).unwrap_or(u32::MAX));
        item_offs.push(AssetVersionItem::create(
            &mut fbb,
            &AssetVersionItemArgs {
                id: Some(id),
                template_id: Some(template_id),
                version_number: row.version_number,
                name: Some(name),
                category: Some(category),
                sub_category,
                description,
                thumbnail_url,
                change_note,
                created_by,
                created_at_ms: timestamp_ms(row.created_at),
                payload_byte_len,
            },
        ));
    }
    let vec = fbb.create_vector(&item_offs);
    let msg = AssetVersionListMsg::create(&mut fbb, &AssetVersionListMsgArgs { items: Some(vec) });
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetVersionList,
            asset_version_list: Some(msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn encode_references_resp_dtpc(
    target_id: &str,
    asset_hashes: &[String],
    refs: &[assets_gc::AssetProjectReference],
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let target_off = fbb.create_string(target_id);
    let hash_offs: Vec<_> = asset_hashes.iter().map(|h| fbb.create_string(h)).collect();
    let hashes_vec = fbb.create_vector(&hash_offs);
    let mut ref_offs = Vec::with_capacity(refs.len());
    for item in refs {
        let pid = fbb.create_string(&item.project_id);
        let pname = fbb.create_string(&item.project_name);
        let matched_offs: Vec<_> = item
            .matched_hashes
            .iter()
            .map(|h| fbb.create_string(h))
            .collect();
        let matched_vec = fbb.create_vector(&matched_offs);
        ref_offs.push(AssetProjectRefItem::create(
            &mut fbb,
            &AssetProjectRefItemArgs {
                project_id: Some(pid),
                project_name: Some(pname),
                in_trash: item.in_trash,
                in_draft: item.in_draft,
                in_published: item.in_published,
                matched_hashes: Some(matched_vec),
            },
        ));
    }
    let refs_vec = fbb.create_vector(&ref_offs);
    let msg = AssetReferencesRespMsg::create(
        &mut fbb,
        &AssetReferencesRespMsgArgs {
            target_id: Some(target_off),
            asset_hashes: Some(hashes_vec),
            references: Some(refs_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetReferencesResp,
            asset_references_resp: Some(msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) async fn list_template_versions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM asset_templates WHERE id = ? AND owner_scope = ?")
            .bind(&id)
            .bind(&owner_scope)
            .fetch_optional(&state.mysql)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    let rows = sqlx::query_as::<_, AssetTemplateVersionRow>(
        "SELECT id, template_id, version_number, name, category, sub_category,
                preset_id, description, thumbnail_url, payload_fb, change_note, created_by, created_at
         FROM asset_template_versions
         WHERE template_id = ? AND owner_scope = ?
         ORDER BY version_number DESC",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_all(&state.mysql)
    .await?;
    Ok(scene::fb_response(encode_version_list_dtpc(&rows)))
}

pub(crate) async fn restore_template_version(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, version_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let resolved_scope = auth::resolve_owner_scope(&state.auth, &headers)?;
    let owner_scope = resolved_scope.owner_scope.clone();
    let actor = resolved_scope.actor_label();
    let mut transaction = start_asset_write(&state.mysql).await?;
    let _current = load_template(&mut transaction, &id, &owner_scope).await?;
    let target = sqlx::query_as::<_, AssetTemplateVersionRow>(
        "SELECT id, template_id, version_number, name, category, sub_category,
                preset_id, description, thumbnail_url, payload_fb, change_note, created_by, created_at
         FROM asset_template_versions
         WHERE id = ? AND template_id = ? AND owner_scope = ?",
    )
    .bind(&version_id)
    .bind(&id)
    .bind(&owner_scope)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(ApiError::NotFound)?;

    let max_version_raw: u64 = sqlx::query_scalar(
        "SELECT CAST(COALESCE(MAX(version_number), 0) AS UNSIGNED) FROM asset_template_versions WHERE template_id = ? AND owner_scope = ?",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_one(&mut *transaction)
    .await?;
    let max_version = u32::try_from(max_version_raw).unwrap_or(u32::MAX);

    sqlx::query(
        "UPDATE asset_templates
         SET name = ?, category = ?, sub_category = ?, preset_id = ?, description = ?,
             thumbnail_url = ?, payload = '', payload_fb = ?, updated_at = UTC_TIMESTAMP(6)
         WHERE id = ? AND owner_scope = ?",
    )
    .bind(&target.name)
    .bind(&target.category)
    .bind(target.sub_category.as_deref())
    .bind(target.preset_id.as_deref())
    .bind(target.description.as_deref())
    .bind(target.thumbnail_url.as_deref())
    .bind(target.payload_fb.as_deref())
    .bind(&id)
    .bind(&owner_scope)
    .execute(&mut *transaction)
    .await?;

    let updated = load_template(&mut transaction, &id, &owner_scope).await?;
    let note = format!("回滚至 v{}", target.version_number);
    insert_template_version(
        &mut transaction,
        &updated,
        max_version.saturating_add(1),
        Some(&note),
        actor,
    )
    .await?;
    transaction.commit().await?;
    Ok(scene::fb_response(encode_template_detail_dtpc(&updated)?))
}

pub(crate) async fn template_references(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let row = sqlx::query_as::<_, AssetTemplateRefLookupRow>(
        "SELECT thumbnail_url, payload, payload_fb
         FROM asset_templates WHERE id = ? AND owner_scope = ?",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_optional(&state.mysql)
    .await?
    .ok_or(ApiError::NotFound)?;

    let mut target_hashes = HashSet::new();
    if let Some(ref url) = row.thumbnail_url {
        assets_gc::extract_asset_hashes_from_bytes(url.as_bytes(), &mut target_hashes);
    }
    if !row.payload.is_empty() {
        assets_gc::extract_asset_hashes_from_bytes(row.payload.as_bytes(), &mut target_hashes);
    }
    if let Some(ref fb) = row.payload_fb {
        assets_gc::extract_asset_hashes_from_bytes(fb, &mut target_hashes);
    }
    let refs =
        assets_gc::find_projects_referencing_hashes(&state.mysql, &state.storage, &target_hashes)
            .await?;
    let mut sorted_hashes: Vec<String> = target_hashes.into_iter().collect();
    sorted_hashes.sort();
    Ok(scene::fb_response(encode_references_resp_dtpc(
        &id,
        &sorted_hashes,
        &refs,
    )))
}

pub(crate) async fn folder_references(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let owner_scope = auth::resolve_owner_scope(&state.auth, &headers)?.owner_scope;
    let mut transaction = start_asset_write(&state.mysql).await?;
    let folder = sqlx::query_as::<_, AssetFolderRow>(
        "SELECT id, name, parent_id, owner_scope, created_at, updated_at, deleted_at
         FROM asset_folders WHERE id = ? AND owner_scope = ?",
    )
    .bind(&id)
    .bind(&owner_scope)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(ApiError::NotFound)?;
    let include_deleted = folder.deleted_at.is_some();
    let folder_ids =
        collect_folder_subtree_ids(&mut transaction, &folder.id, &owner_scope, include_deleted)
            .await?;

    let mut target_hashes = HashSet::new();
    for batch in folder_ids.chunks(500) {
        let mut q = QueryBuilder::<MySql>::new(
            "SELECT thumbnail_url, payload, payload_fb FROM asset_templates WHERE owner_scope = ",
        );
        q.push_bind(&owner_scope);
        q.push(" AND folder_id IN (");
        let mut sep = q.separated(", ");
        for fid in batch {
            sep.push_bind(fid);
        }
        sep.push_unseparated(")");
        let rows = q
            .build_query_as::<AssetTemplateRefLookupRow>()
            .fetch_all(&mut *transaction)
            .await?;
        for row in rows {
            if let Some(ref url) = row.thumbnail_url {
                assets_gc::extract_asset_hashes_from_bytes(url.as_bytes(), &mut target_hashes);
            }
            if !row.payload.is_empty() {
                assets_gc::extract_asset_hashes_from_bytes(
                    row.payload.as_bytes(),
                    &mut target_hashes,
                );
            }
            if let Some(ref fb) = row.payload_fb {
                assets_gc::extract_asset_hashes_from_bytes(fb, &mut target_hashes);
            }
        }
    }
    transaction.commit().await?;

    let refs =
        assets_gc::find_projects_referencing_hashes(&state.mysql, &state.storage, &target_hashes)
            .await?;
    let mut sorted_hashes: Vec<String> = target_hashes.into_iter().collect();
    sorted_hashes.sort();
    Ok(scene::fb_response(encode_references_resp_dtpc(
        &id,
        &sorted_hashes,
        &refs,
    )))
}

async fn collect_folder_subtree_ids(
    connection: &mut MySqlConnection,
    root_id: &str,
    owner_scope: &str,
    include_deleted_only: bool,
) -> Result<Vec<String>, ApiError> {
    let mut folder_ids = vec![root_id.to_owned()];
    let mut seen = HashSet::from([root_id.to_ascii_lowercase()]);
    let query_sql = if include_deleted_only {
        "SELECT id, parent_id FROM asset_folders WHERE parent_id IS NOT NULL AND owner_scope = ? AND deleted_at IS NOT NULL ORDER BY id FOR UPDATE"
    } else {
        "SELECT id, parent_id FROM asset_folders WHERE parent_id IS NOT NULL AND owner_scope = ? AND deleted_at IS NULL ORDER BY id FOR UPDATE"
    };
    let entries = sqlx::query_as::<_, (String, String)>(query_sql)
        .bind(owner_scope)
        .fetch_all(connection)
        .await?;
    let mut children = HashMap::<String, Vec<String>>::new();
    for (entry_id, parent_id) in entries {
        children.entry(parent_id).or_default().push(entry_id);
    }
    let mut cursor = 0;
    while let Some(parent) = folder_ids.get(cursor).cloned() {
        if let Some(nested) = children.remove(&parent) {
            for cid in nested {
                if seen.insert(cid.to_ascii_lowercase()) {
                    folder_ids.push(cid);
                }
            }
        }
        cursor += 1;
    }
    Ok(folder_ids)
}

pub(crate) fn validate_category(raw: &str) -> Result<&'static str, ApiError> {
    let trimmed = raw.trim().to_ascii_lowercase();
    ALLOWED_CATEGORIES
        .into_iter()
        .find(|candidate| *candidate == trimmed)
        .ok_or(ApiError::Invalid("不支持的资产分类"))
}

pub(crate) fn validate_thumbnail_bytes(
    bytes: &[u8],
    mime_hint: Option<&str>,
) -> Result<&'static str, ApiError> {
    if bytes.is_empty() || bytes.len() > THUMBNAIL_MAX_BYTES {
        return Err(ApiError::Invalid("缩略图大小须在 1 字节到 2 MB 之间"));
    }
    let normalized = mime_hint.unwrap_or("").trim().to_ascii_lowercase();
    let subtype = match normalized.as_str() {
        "image/png" | "png" => "png",
        "image/jpeg" | "image/jpg" | "jpeg" | "jpg" => "jpeg",
        "image/webp" | "webp" => "webp",
        "image/gif" | "gif" => "gif",
        "image/svg+xml" | "svg+xml" => "svg+xml",
        "" => {
            if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                "png"
            } else if bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF] {
                "jpeg"
            } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
                "webp"
            } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
                "gif"
            } else {
                return Err(ApiError::Invalid("不支持的缩略图图片格式"));
            }
        }
        _ => return Err(ApiError::Invalid("不支持的缩略图图片格式")),
    };
    Ok(subtype)
}

pub(crate) fn validate_thumbnail_url(raw: &str) -> Result<Option<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > THUMBNAIL_URL_LIMIT
        || !trimmed.is_ascii()
        || trimmed.bytes().any(|b| b.is_ascii_control())
    {
        return Err(ApiError::Invalid("缩略图地址格式无效或过长"));
    }
    let allowed = trimmed.starts_with("/api/project-assets/")
        || trimmed.starts_with("/chart-thumbs/")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://");
    if !allowed {
        return Err(ApiError::Invalid("缩略图地址协议不受支持"));
    }
    Ok(Some(trimmed.to_owned()))
}

async fn resolve_thumbnail_url(
    state: &AppState,
    thumb_bytes: Option<&[u8]>,
    thumb_mime: Option<&str>,
    url: Option<&str>,
) -> Result<Option<String>, ApiError> {
    if let Some(bytes) = thumb_bytes.filter(|b| !b.is_empty()) {
        let subtype = validate_thumbnail_bytes(bytes, thumb_mime)?;
        let content_type = format!("image/{subtype}");
        let hash = state
            .storage
            .put_immutable("assets", "", Bytes::copy_from_slice(bytes), &content_type)
            .await?;
        return Ok(Some(format!("/api/project-assets/{hash}/image/{subtype}")));
    }
    match url {
        Some(raw) => validate_thumbnail_url(raw),
        None => Ok(None),
    }
}

fn normalize_uuid(raw: &str, err: &'static str) -> Result<String, ApiError> {
    Uuid::parse_str(raw)
        .map(|v| v.to_string())
        .map_err(|_| ApiError::Invalid(err))
}

fn normalize_optional_label(
    raw: Option<&str>,
    limit: usize,
    message: &'static str,
) -> Result<Option<String>, ApiError> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(value) => Ok(Some(
            projects::validate_label(value, limit, message)?.to_owned(),
        )),
        None => Ok(None),
    }
}

fn normalize_optional_ascii(
    raw: Option<&str>,
    limit: usize,
    message: &'static str,
) -> Result<Option<String>, ApiError> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(value) => {
            if value.len() > limit
                || !value.is_ascii()
                || value.bytes().any(|b| b.is_ascii_control())
            {
                return Err(ApiError::Invalid(message));
            }
            Ok(Some(value.to_owned()))
        }
        None => Ok(None),
    }
}

async fn load_template(
    connection: &mut MySqlConnection,
    id: &str,
    owner_scope: &str,
) -> Result<AssetTemplateRow, ApiError> {
    sqlx::query_as::<_, AssetTemplateRow>(
        "SELECT id, folder_id, owner_scope, name, category, sub_category, preset_id, description, thumbnail_url, payload_fb, created_at, updated_at, deleted_at
         FROM asset_templates WHERE id = ? AND owner_scope = ? AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(owner_scope)
    .fetch_optional(connection)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn start_asset_write(pool: &MySqlPool) -> Result<Transaction<'_, MySql>, ApiError> {
    let mut transaction = pool.begin().await?;
    // Serialize folder/template writes so concurrent moves and subtree deletes cannot race.
    sqlx::query_scalar::<_, u8>("SELECT id FROM workspace_lock WHERE id = 1 FOR UPDATE")
        .fetch_one(&mut *transaction)
        .await?;
    Ok(transaction)
}

async fn load_folder(
    connection: &mut MySqlConnection,
    id: &str,
    owner_scope: &str,
) -> Result<AssetFolderRow, ApiError> {
    sqlx::query_as::<_, AssetFolderRow>(
        "SELECT id, name, parent_id, owner_scope, created_at, updated_at, deleted_at
         FROM asset_folders WHERE id = ? AND owner_scope = ? AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .bind(owner_scope)
    .fetch_optional(connection)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn validate_asset_folder(
    connection: &mut MySqlConnection,
    destination: Option<&str>,
    move_id: Option<&str>,
    owner_scope: &str,
) -> Result<(), ApiError> {
    let mut current = destination.map(str::to_owned);
    let mut visited = HashSet::new();
    while let Some(folder_id) = current {
        if move_id.is_some_and(|id| id.eq_ignore_ascii_case(&folder_id)) {
            return Err(ApiError::Invalid("无法将资产文件夹移入自身或其子文件夹"));
        }
        if !visited.insert(folder_id.to_ascii_lowercase()) {
            return Err(ApiError::Invalid("检测到资产文件夹层级循环"));
        }
        let parent = sqlx::query_scalar::<_, Option<String>>(
            "SELECT parent_id FROM asset_folders WHERE id = ? AND owner_scope = ? AND deleted_at IS NULL FOR UPDATE",
        )
        .bind(folder_id)
        .bind(owner_scope)
        .fetch_optional(&mut *connection)
        .await?
        .ok_or(ApiError::Invalid("目标资产目录不存在"))?;
        current = parent;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::http::{HeaderMap, HeaderValue};
    use chrono::Utc;
    use flatbuffers::FlatBufferBuilder;

    use super::{
        AssetFolderRow, AssetTemplateRow, AssetTemplateVersionRow, CatalogValueOwned,
        DEFAULT_OWNER_SCOPE, WORKSPACE_SCOPE_HEADER, decode_folder_upsert, decode_payload_fb,
        decode_template_upsert, encode_folder_list_dtpc, encode_payload_fb,
        encode_references_resp_dtpc, encode_template_list_dtpc, encode_trash_list_dtpc,
        encode_version_list_dtpc, extract_owner_scope, validate_category, validate_thumbnail_bytes,
        validate_thumbnail_url,
    };
    use crate::{
        assets_gc,
        error::ApiError,
        project_catalog_generated::{
            AssetFolderUpsertMsg, AssetFolderUpsertMsgArgs, AssetTemplateUpsertMsg,
            AssetTemplateUpsertMsgArgs, CatalogMessageKind, ProjectCatalogEnvelope,
            ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
            project_catalog_envelope_buffer_has_identifier,
            root_as_project_catalog_envelope_with_opts,
        },
        scene::dtpc_verifier_options,
    };

    #[test]
    fn validates_categories_and_rejects_unknown_ones() {
        assert_eq!(validate_category("Chart").expect("chart"), "chart");
        assert_eq!(validate_category("3d").expect("3d"), "3d");
        assert!(matches!(
            validate_category("unknown"),
            Err(ApiError::Invalid(_))
        ));
    }

    #[test]
    fn validates_thumbnail_bytes_and_url() {
        let png_bytes = b"\x89PNG\r\n\x1a\nfake";
        assert_eq!(
            validate_thumbnail_bytes(png_bytes, Some("image/png")).expect("valid png"),
            "png"
        );
        assert!(validate_thumbnail_bytes(b"PGI+", Some("text/html")).is_err());
        assert_eq!(
            validate_thumbnail_url("/api/project-assets/abc/image/png").expect("relative path"),
            Some("/api/project-assets/abc/image/png".to_owned())
        );
        assert!(validate_thumbnail_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn encodes_and_validates_pure_flatbuffers_asset_payload_and_dtpc_envelopes() {
        let valid = vec![
            (
                "id".to_owned(),
                CatalogValueOwned::Text("layer-1".to_owned()),
            ),
            (
                "name".to_owned(),
                CatalogValueOwned::Text("基础柱状图".to_owned()),
            ),
            (
                "category".to_owned(),
                CatalogValueOwned::Text("chart".to_owned()),
            ),
            (
                "center".to_owned(),
                CatalogValueOwned::List(vec![
                    CatalogValueOwned::Number(0.0),
                    CatalogValueOwned::Number(0.0),
                    CatalogValueOwned::Number(0.0),
                ]),
            ),
            (
                "size".to_owned(),
                CatalogValueOwned::List(vec![
                    CatalogValueOwned::Number(420.0),
                    CatalogValueOwned::Number(260.0),
                    CatalogValueOwned::Number(1.0),
                ]),
            ),
            (
                "color".to_owned(),
                CatalogValueOwned::List(vec![
                    CatalogValueOwned::Number(0.2),
                    CatalogValueOwned::Number(0.6),
                    CatalogValueOwned::Number(1.0),
                ]),
            ),
            (
                "chart".to_owned(),
                CatalogValueOwned::Fields(vec![(
                    "kind".to_owned(),
                    CatalogValueOwned::Text("bar".to_owned()),
                )]),
            ),
        ];
        let fb = encode_payload_fb(&valid).expect("valid payload fb");
        assert!(project_catalog_envelope_buffer_has_identifier(&fb));
        let decoded = decode_payload_fb(Some(&fb)).expect("decode payload fb");
        assert_eq!(decoded, valid);

        let bad_size = vec![(
            "size".to_owned(),
            CatalogValueOwned::List(vec![
                CatalogValueOwned::Number(0.0),
                CatalogValueOwned::Number(100.0),
                CatalogValueOwned::Number(1.0),
            ]),
        )];
        assert!(encode_payload_fb(&bad_size).is_err());

        let now = Utc::now();
        let folders = vec![AssetFolderRow {
            id: "f-1".to_owned(),
            name: "智慧园区".to_owned(),
            parent_id: None,
            owner_scope: "team_a".to_owned(),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        }];
        let folder_bytes = encode_folder_list_dtpc(&folders);
        let env =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &folder_bytes)
                .expect("valid folder DTPC");
        assert_eq!(env.kind(), CatalogMessageKind::AssetFolderList);
        let first_folder = env
            .asset_folder_list()
            .expect("list")
            .items()
            .expect("items")
            .get(0);
        assert_eq!(first_folder.owner_scope(), Some("team_a"));
        assert_eq!(first_folder.deleted_at_ms(), 0);

        let templates = vec![AssetTemplateRow {
            id: "t-1".to_owned(),
            folder_id: Some("f-1".to_owned()),
            owner_scope: "team_a".to_owned(),
            name: "柱状图".to_owned(),
            category: "chart".to_owned(),
            sub_category: None,
            preset_id: Some("bar-basic".to_owned()),
            description: Some("demo".to_owned()),
            thumbnail_url: None,
            payload_fb: Some(fb),
            created_at: now,
            updated_at: now,
            deleted_at: Some(now),
        }];
        let tpl_bytes = encode_template_list_dtpc(&templates).expect("valid template DTPC");
        let tpl_env =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &tpl_bytes)
                .expect("decode tpl DTPC");
        assert_eq!(tpl_env.kind(), CatalogMessageKind::AssetTemplateList);

        let trash_bytes =
            encode_trash_list_dtpc(&folders, &templates).expect("valid trash list DTPC");
        let trash_env =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &trash_bytes)
                .expect("decode trash DTPC");
        assert_eq!(trash_env.kind(), CatalogMessageKind::AssetTrashList);
        let trash_list = trash_env.asset_trash_list().expect("trash list");
        assert_eq!(trash_list.folders().expect("f").len(), 1);
        assert_eq!(trash_list.templates().expect("t").len(), 1);
        assert!(trash_list.templates().expect("t").get(0).deleted_at_ms() > 0);
        assert_eq!(
            trash_list.templates().expect("t").get(0).owner_scope(),
            Some("team_a")
        );

        let mut fbb = FlatBufferBuilder::new();
        let name_off = fbb.create_string("新目录");
        let fu = AssetFolderUpsertMsg::create(
            &mut fbb,
            &AssetFolderUpsertMsgArgs {
                name: Some(name_off),
                clear_parent_id: true,
                ..Default::default()
            },
        );
        let fu_env = ProjectCatalogEnvelope::create(
            &mut fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::AssetFolderUpsert,
                asset_folder_upsert: Some(fu),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb, fu_env);
        let decoded_fu = decode_folder_upsert(fbb.finished_data()).expect("decode folder upsert");
        assert_eq!(decoded_fu.name.as_deref(), Some("新目录"));
        assert_eq!(decoded_fu.parent_id, Some(None));

        let mut tbb = FlatBufferBuilder::new();
        let tname = tbb.create_string("新资产");
        let tcat = tbb.create_string("3d");
        let tu = AssetTemplateUpsertMsg::create(
            &mut tbb,
            &AssetTemplateUpsertMsgArgs {
                name: Some(tname),
                category: Some(tcat),
                has_payload: true,
                ..Default::default()
            },
        );
        let tu_env = ProjectCatalogEnvelope::create(
            &mut tbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::AssetTemplateUpsert,
                asset_template_upsert: Some(tu),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut tbb, tu_env);
        let decoded_tu = decode_template_upsert(tbb.finished_data()).expect("decode tpl upsert");
        assert_eq!(decoded_tu.name.as_deref(), Some("新资产"));
        assert_eq!(decoded_tu.category.as_deref(), Some("3d"));
    }

    #[test]
    fn validates_workspace_owner_scope_header() {
        let empty = HeaderMap::new();
        assert_eq!(
            extract_owner_scope(&empty).expect("default"),
            DEFAULT_OWNER_SCOPE
        );

        let mut ok_headers = HeaderMap::new();
        ok_headers.insert(
            WORKSPACE_SCOPE_HEADER,
            HeaderValue::from_static("team-42_prod"),
        );
        assert_eq!(
            extract_owner_scope(&ok_headers).expect("valid scope"),
            "team-42_prod"
        );

        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(WORKSPACE_SCOPE_HEADER, HeaderValue::from_static("../evil"));
        assert!(extract_owner_scope(&bad_headers).is_err());

        let mut long_headers = HeaderMap::new();
        long_headers.insert(
            WORKSPACE_SCOPE_HEADER,
            HeaderValue::from_str(&"a".repeat(65)).expect("header"),
        );
        assert!(extract_owner_scope(&long_headers).is_err());
    }

    #[test]
    fn encodes_asset_version_list_and_references_resp_dtpc() {
        let now = Utc::now();
        let versions = vec![AssetTemplateVersionRow {
            id: "v-2".to_owned(),
            template_id: "t-1".to_owned(),
            version_number: 2,
            name: "厂房模型 v2".to_owned(),
            category: "3d".to_owned(),
            sub_category: Some("导入模型".to_owned()),
            preset_id: None,
            description: Some("updated".to_owned()),
            thumbnail_url: None,
            payload_fb: Some(vec![1, 2, 3, 4]),
            change_note: Some("重命名".to_owned()),
            created_by: Some("alice".to_owned()),
            created_at: now,
        }];
        let v_bytes = encode_version_list_dtpc(&versions);
        let v_env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &v_bytes)
            .expect("valid version list");
        assert_eq!(v_env.kind(), CatalogMessageKind::AssetVersionList);
        let v_item = v_env
            .asset_version_list()
            .expect("list")
            .items()
            .expect("items")
            .get(0);
        assert_eq!(v_item.version_number(), 2);
        assert_eq!(v_item.change_note(), Some("重命名"));
        assert_eq!(v_item.created_by(), Some("alice"));
        assert_eq!(v_item.payload_byte_len(), 4);

        let hash = "a".repeat(64);
        let refs = vec![assets_gc::AssetProjectReference {
            project_id: "p-1".to_owned(),
            project_name: "智慧工厂".to_owned(),
            in_trash: false,
            in_draft: true,
            in_published: true,
            matched_hashes: vec![hash.clone()],
        }];
        let r_bytes = encode_references_resp_dtpc("t-1", std::slice::from_ref(&hash), &refs);
        let r_env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &r_bytes)
            .expect("valid refs");
        assert_eq!(r_env.kind(), CatalogMessageKind::AssetReferencesResp);
        let r_msg = r_env.asset_references_resp().expect("refs msg");
        assert_eq!(r_msg.target_id(), "t-1");
        let first_ref = r_msg.references().expect("refs").get(0);
        assert_eq!(first_ref.project_name(), "智慧工厂");
        assert!(first_ref.in_draft() && first_ref.in_published() && !first_ref.in_trash());
    }
}
