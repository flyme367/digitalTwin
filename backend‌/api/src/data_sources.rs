//! Project data source (`数据源`), table schema (`修改数据字段类型` / `编辑数据`),
//! atomic cross-source replacement (`替换数据`), and file download APIs.
//!
//! Aligns with ShanHaiBi v4.7.14 `▾ 数据操作` chapters (`添加数据`, `数据更新`, `编辑数据`,
//! `数据条件`, `替换数据`, `修改数据字段类型`) and persists atomically into each project's
//! canonical `DTPJ` FlatBuffers snapshot under optimistic `expectedRevision` control.

use std::collections::{HashMap, HashSet};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::{
    AppState,
    data_conditions::{
        DataConditionDto, RevisionOnlyQuery, ensure_home_scene_obj, ensure_project_settings_obj,
        read_conditions_from_home, read_folders_from_home, validate_safe_text,
        write_conditions_to_home,
    },
    error::ApiError,
    projects, scene,
};

const MAX_DATA_SOURCES: usize = 100;
const MAX_TABLES_PER_SOURCE: usize = 100;
const MAX_NAME_CHARS: usize = 120;
const TEXT_SOURCE_MIN_REFRESH_SEC: i64 = 10;
const REPLACE_NO_OP_FIELD: &str = "__none__";

// ---------------------------------------------------------------------------
// Wire DTOs
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListDataSourcesResponse {
    pub(crate) ok: bool,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) data_sources: Vec<Value>,
    pub(crate) used_source_table_keys: Vec<String>,
    pub(crate) connection_history: Vec<Value>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceDataSourcesRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) data_sources: Vec<Value>,
    #[serde(default)]
    pub(crate) connection_history: Option<Vec<Value>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateDataSourceRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    pub(crate) source: Value,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateDataSourceRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) patch: Option<Map<String, Value>>,
    #[serde(flatten)]
    pub(crate) extra: Map<String, Value>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateTableSchemaRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) row_carousel: Option<bool>,
    #[serde(default)]
    pub(crate) refresh_policy: Option<Value>,
    #[serde(default)]
    pub(crate) column_schemas: Option<Vec<Value>>,
    #[serde(default)]
    pub(crate) column_types: Option<Map<String, Value>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DataSourceMutationResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) table: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) deleted_id: Option<String>,
    pub(crate) data_sources: Vec<Value>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceFieldMappingDto {
    #[serde(default)]
    pub(crate) old_field: String,
    #[serde(default)]
    pub(crate) new_field: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceTableMappingPlanDto {
    #[serde(default)]
    pub(crate) old_source_id: String,
    #[serde(default)]
    pub(crate) old_table_id: String,
    #[serde(default)]
    pub(crate) old_table_name: String,
    #[serde(default)]
    pub(crate) new_source_id: String,
    #[serde(default)]
    pub(crate) new_table_id: String,
    #[serde(default)]
    pub(crate) new_table_name: String,
    #[serde(default)]
    pub(crate) field_mappings: Vec<ReplaceFieldMappingDto>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceProjectBindingsRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) plan: Vec<ReplaceTableMappingPlanDto>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceProjectBindingsResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    pub(crate) replaced_layer_count: usize,
    pub(crate) replaced_condition_count: usize,
    pub(crate) data_conditions: Vec<DataConditionDto>,
}

// ---------------------------------------------------------------------------
// Storage & Normalization Helpers
// ---------------------------------------------------------------------------

fn read_data_sources_from_home(home: &Map<String, Value>) -> Vec<Value> {
    home.get("dataSources")
        .or_else(|| {
            home.get("projectSettings")
                .and_then(|ps| ps.get("dataSources"))
        })
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn read_connection_history_from_home(home: &Map<String, Value>) -> Vec<Value> {
    home.get("projectSettings")
        .and_then(|ps| ps.get("connectionHistory"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn write_data_sources_to_home(
    home: &mut Map<String, Value>,
    sources: &[Value],
) -> Result<(), ApiError> {
    let val = Value::Array(sources.to_vec());
    home.insert("dataSources".to_owned(), val.clone());
    let settings = ensure_project_settings_obj(home);
    settings.insert("dataSources".to_owned(), val);
    Ok(())
}

fn effective_connector_lower(obj: &Map<String, Value>) -> String {
    obj.get("connectorType")
        .and_then(Value::as_str)
        .or_else(|| obj.get("type").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

/// Returns true for static text/spreadsheet file sources (`json`, `csv`, `excel`)
/// that enforce ShanHaiBi's 10-second minimum refresh interval.
pub(crate) fn is_static_text_refresh_source(obj: &Map<String, Value>) -> bool {
    let conn = effective_connector_lower(obj);
    if matches!(conn.as_str(), "json" | "csv" | "excel") {
        return true;
    }
    obj.get("dataCategory").and_then(Value::as_str) == Some("static")
}

fn normalize_refresh_policy_map(policy: &mut Map<String, Value>, enforce_static_min: bool) {
    if !enforce_static_min {
        return;
    }
    let enabled = policy
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let interval = policy
        .get("intervalSec")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    if policy.get("presetId").and_then(Value::as_str) == Some("1s") {
        policy.insert("presetId".to_owned(), Value::String("10s".to_owned()));
    }
    if (enabled || interval > 0) && interval < TEXT_SOURCE_MIN_REFRESH_SEC {
        policy.insert(
            "intervalSec".to_owned(),
            Value::Number(serde_json::Number::from(TEXT_SOURCE_MIN_REFRESH_SEC)),
        );
        if policy.get("mode").and_then(Value::as_str) == Some("custom")
            || policy.contains_key("customSec")
        {
            policy.insert(
                "customSec".to_owned(),
                Value::Number(serde_json::Number::from(TEXT_SOURCE_MIN_REFRESH_SEC)),
            );
        }
    }
}

/// Normalizes a single data source object and clamps static text/file refresh
/// intervals below 10 seconds to 10 seconds (matching ShanHaiBi v4.7.14).
pub(crate) fn normalize_data_source_value(
    raw: Value,
    assign_missing_id: bool,
) -> Result<Value, ApiError> {
    let mut obj = match raw {
        Value::Object(map) => map,
        _ => return Err(ApiError::Invalid("数据源格式必须为 JSON 对象")),
    };

    let raw_id = obj
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let id = if raw_id.trim().is_empty() {
        if assign_missing_id {
            format!("ds_{}", Uuid::new_v4().simple())
        } else {
            return Err(ApiError::Invalid("数据源缺少有效 id"));
        }
    } else {
        validate_safe_text(&raw_id, MAX_NAME_CHARS, "数据源 id 格式无效")?
    };
    obj.insert("id".to_owned(), Value::String(id));

    let raw_name = obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("未命名数据源")
        .to_owned();
    let name = validate_safe_text(&raw_name, MAX_NAME_CHARS, "数据源名称格式无效")?;
    let safe_name = if name.is_empty() {
        "未命名数据源".to_owned()
    } else {
        name
    };
    obj.insert("name".to_owned(), Value::String(safe_name));
    obj.insert("unsaved".to_owned(), Value::Bool(false));

    let is_static = is_static_text_refresh_source(&obj);
    if is_static {
        let refresh_sec = obj.get("refreshSec").and_then(Value::as_i64).unwrap_or(0);
        if refresh_sec > 0 && refresh_sec < TEXT_SOURCE_MIN_REFRESH_SEC {
            obj.insert(
                "refreshSec".to_owned(),
                Value::Number(serde_json::Number::from(TEXT_SOURCE_MIN_REFRESH_SEC)),
            );
        }
        if let Some(Value::Object(policy)) = obj.get_mut("refreshPolicy") {
            normalize_refresh_policy_map(policy, true);
        }
        if let Some(Value::Object(cfg)) = obj.get_mut("config")
            && cfg.get("refreshPreset").and_then(Value::as_str) == Some("1s")
        {
            cfg.insert("refreshPreset".to_owned(), Value::String("10s".to_owned()));
        }
    }

    if let Some(Value::Array(tables)) = obj.get_mut("tables") {
        if tables.len() > MAX_TABLES_PER_SOURCE {
            return Err(ApiError::Invalid("单个数据源内数据表数量超出上限 (100)"));
        }
        for tbl in tables.iter_mut() {
            if let Some(tbl_obj) = tbl.as_object_mut()
                && let Some(Value::Object(policy)) = tbl_obj.get_mut("refreshPolicy")
            {
                normalize_refresh_policy_map(policy, is_static);
            }
        }
    }

    Ok(Value::Object(obj))
}

fn collect_used_source_table_keys(
    runtimes: &[Value],
    sources: &[Value],
    conditions: &[DataConditionDto],
) -> Vec<String> {
    let mut keys = HashSet::new();
    let mut first_table_by_source: HashMap<String, String> = HashMap::new();
    for ds in sources {
        let Some(ds_obj) = ds.as_object() else {
            continue;
        };
        let Some(ds_id) = ds_obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        let first_tid = ds_obj
            .get("tables")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|t| t.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_owned();
        first_table_by_source.insert(ds_id.to_owned(), first_tid);
    }

    let mut record = |sid: Option<&str>, tid: Option<&str>| {
        let Some(source_id) = sid.map(str::trim).filter(|s| !s.is_empty()) else {
            return;
        };
        let table_id = tid
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                first_table_by_source
                    .get(source_id)
                    .cloned()
                    .unwrap_or_else(|| "default".to_owned())
            });
        keys.insert(format!("{source_id}:{table_id}"));
    };

    for rt in runtimes {
        let Some(cuboids) = rt.get("cuboids").and_then(Value::as_array) else {
            continue;
        };
        for layer in cuboids {
            if let Some(chart_data) = layer
                .get("chart")
                .and_then(|c| c.get("data"))
                .and_then(Value::as_object)
                && chart_data.get("sourceMode").and_then(Value::as_str) == Some("public")
            {
                record(
                    chart_data.get("publicSourceId").and_then(Value::as_str),
                    chart_data.get("publicTableId").and_then(Value::as_str),
                );
            }
            if let Some(kit_obj) = layer.get("kit").and_then(Value::as_object) {
                if kit_obj.get("sourceMode").and_then(Value::as_str) == Some("public") {
                    record(
                        kit_obj.get("publicSourceId").and_then(Value::as_str),
                        kit_obj.get("publicTableId").and_then(Value::as_str),
                    );
                }
                for opts in [
                    kit_obj.get("options").and_then(Value::as_object),
                    kit_obj
                        .get("source")
                        .and_then(|s| s.get("options"))
                        .and_then(Value::as_object),
                ]
                .into_iter()
                .flatten()
                {
                    if opts.get("__dt_source_mode").and_then(Value::as_str) == Some("public") {
                        record(
                            opts.get("__dt_public_source_id").and_then(Value::as_str),
                            opts.get("__dt_public_table_id").and_then(Value::as_str),
                        );
                    }
                }
            }
        }
    }

    for cond in conditions {
        for grp in &cond.groups {
            for rule in &grp.rules {
                let src = rule.source_id.trim();
                if src.is_empty() || src == "$current" || src == "builtin:project-params" {
                    continue;
                }
                if src.contains(':') {
                    keys.insert(src.to_owned());
                } else {
                    let first_tid = first_table_by_source
                        .get(src)
                        .map(String::as_str)
                        .unwrap_or("default");
                    keys.insert(format!("{src}:{first_tid}"));
                }
            }
        }
    }

    let mut out: Vec<String> = keys.into_iter().collect();
    out.sort();
    out
}

pub(crate) fn apply_table_schema_patch(
    source_obj: &mut Map<String, Value>,
    table_id: &str,
    req: &UpdateTableSchemaRequest,
) -> Result<Value, ApiError> {
    let is_static = is_static_text_refresh_source(source_obj);
    let source_name = source_obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("table")
        .to_owned();

    let tables_entry = source_obj
        .entry("tables".to_owned())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !tables_entry.is_array() {
        *tables_entry = Value::Array(Vec::new());
    }
    let tables = tables_entry
        .as_array_mut()
        .expect("tables ensured to be array");

    if tables.is_empty() && table_id == "default" {
        let mut default_tbl = Map::new();
        default_tbl.insert("id".to_owned(), Value::String("default".to_owned()));
        default_tbl.insert("name".to_owned(), Value::String(source_name));
        tables.push(Value::Object(default_tbl));
    }

    let target = tables
        .iter_mut()
        .filter_map(Value::as_object_mut)
        .find(|tbl| tbl.get("id").and_then(Value::as_str) == Some(table_id))
        .ok_or(ApiError::NotFound)?;

    if let Some(ref next_name) = req.name {
        let clean = validate_safe_text(next_name, MAX_NAME_CHARS, "数据表名称格式无效")?;
        if !clean.is_empty() {
            target.insert("name".to_owned(), Value::String(clean));
        }
    }
    if let Some(row_carousel) = req.row_carousel {
        target.insert("rowCarousel".to_owned(), Value::Bool(row_carousel));
    }
    if let Some(ref policy_val) = req.refresh_policy {
        let mut policy_obj = policy_val
            .as_object()
            .cloned()
            .ok_or(ApiError::Invalid("refreshPolicy 必须为 JSON 对象"))?;
        normalize_refresh_policy_map(&mut policy_obj, is_static);
        target.insert("refreshPolicy".to_owned(), Value::Object(policy_obj));
    }
    if let Some(ref schemas) = req.column_schemas {
        target.insert("columnSchemas".to_owned(), Value::Array(schemas.clone()));
    }
    if let Some(ref col_types) = req.column_types {
        target.insert("columnTypes".to_owned(), Value::Object(col_types.clone()));
    }

    Ok(Value::Object(target.clone()))
}

fn map_field_name(field: &str, field_map: &HashMap<String, String>) -> String {
    match field_map.get(field) {
        Some(mapped) if !mapped.is_empty() && mapped != REPLACE_NO_OP_FIELD => mapped.clone(),
        _ => field.to_owned(),
    }
}

fn build_field_map(plan: &ReplaceTableMappingPlanDto) -> HashMap<String, String> {
    plan.field_mappings
        .iter()
        .filter(|m| !m.old_field.is_empty())
        .map(|m| (m.old_field.clone(), m.new_field.clone()))
        .collect()
}

fn match_replacement_plan<'a>(
    plan: &'a [ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
    source_id: &str,
    table_id: Option<&str>,
) -> Option<&'a ReplaceTableMappingPlanDto> {
    if source_id.is_empty() {
        return None;
    }
    let tid = table_id.map(str::trim).unwrap_or("");
    if !tid.is_empty() {
        return plan
            .iter()
            .find(|p| p.old_source_id == source_id && p.old_table_id == tid);
    }
    if let Some(resolved_tid) = first_table_by_source.get(source_id) {
        return plan
            .iter()
            .find(|p| p.old_source_id == source_id && &p.old_table_id == resolved_tid);
    }
    plan.iter().find(|p| p.old_source_id == source_id)
}

fn remap_chart_data_object(
    data_obj: &mut Map<String, Value>,
    plan_item: &ReplaceTableMappingPlanDto,
    field_map: &HashMap<String, String>,
) {
    data_obj.insert(
        "publicSourceId".to_owned(),
        Value::String(plan_item.new_source_id.clone()),
    );
    data_obj.insert(
        "publicTableId".to_owned(),
        Value::String(plan_item.new_table_id.clone()),
    );

    if let Some(Value::Object(ci)) = data_obj.get_mut("chartInput")
        && let Some(Value::Object(cols)) = ci.get_mut("columns")
    {
        for v in cols.values_mut() {
            if let Some(col_name) = v.as_str()
                && !col_name.is_empty()
            {
                *v = Value::String(map_field_name(col_name, field_map));
            }
        }
    }

    for fields_key in ["tBarFields", "chartFields"] {
        if let Some(Value::Object(fields)) = data_obj.get_mut(fields_key) {
            for single_key in ["category", "series"] {
                if let Some(Value::String(s)) = fields.get_mut(single_key)
                    && !s.is_empty()
                {
                    *s = map_field_name(s, field_map);
                }
            }
            if let Some(Value::Array(vals)) = fields.get_mut("values") {
                for v in vals.iter_mut() {
                    if let Some(s) = v.as_str() {
                        *v = Value::String(map_field_name(s, field_map));
                    }
                }
            }
        }
    }

    if let Some(Value::Object(fb)) = data_obj.get_mut("fieldBindings") {
        for arr in fb.values_mut().filter_map(Value::as_array_mut) {
            for item in arr.iter_mut().filter_map(Value::as_object_mut) {
                if let Some(Value::String(f)) = item.get_mut("field")
                    && !f.is_empty()
                {
                    *f = map_field_name(f, field_map);
                }
            }
        }
    }
}

fn remap_kit_field_ref_value(val: &mut Value, field_map: &HashMap<String, String>) {
    match val {
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                remap_kit_field_ref_value(item, field_map);
            }
        }
        Value::Object(obj) => {
            if let Some(Value::Array(uid)) = obj.get_mut("uid")
                && let Some(last) = uid.last_mut()
                && let Some(old_field) = last.as_str()
                && !old_field.is_empty()
            {
                *last = Value::String(map_field_name(old_field, field_map));
            }
            if let Some(Value::String(id)) = obj.get_mut("id")
                && !id.is_empty()
            {
                *id = map_field_name(id, field_map);
            }
            if let Some(rf) = obj.get_mut("related-field") {
                remap_kit_field_ref_value(rf, field_map);
            }
        }
        _ => {}
    }
}

fn remap_kit_options_map(
    opts: &mut Map<String, Value>,
    plan_item: &ReplaceTableMappingPlanDto,
    field_map: &HashMap<String, String>,
) {
    opts.insert(
        "__dt_public_source_id".to_owned(),
        Value::String(plan_item.new_source_id.clone()),
    );
    if opts.contains_key("__dt_public_table_id") || !plan_item.new_table_id.is_empty() {
        opts.insert(
            "__dt_public_table_id".to_owned(),
            Value::String(plan_item.new_table_id.clone()),
        );
    }

    if let Some(Value::Object(related)) = opts.get_mut("related-fields") {
        for entry in related.values_mut() {
            remap_kit_field_ref_value(entry, field_map);
        }
    }
    if let Some(cond_fields) = opts.get_mut("data-condition-fields") {
        remap_kit_field_ref_value(cond_fields, field_map);
    }
    let keys: Vec<String> = opts.keys().cloned().collect();
    for k in keys {
        if (k.starts_with("axis-") || k.starts_with("overlay_"))
            && let Some(v) = opts.get_mut(&k)
        {
            remap_kit_field_ref_value(v, field_map);
        }
    }
}

fn remap_composite_source_field_token(
    raw: &str,
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    for sep in ["::", ".", "|"] {
        if !trimmed.contains(sep) {
            continue;
        }
        let parts: Vec<&str> = trimmed.split(sep).collect();
        if parts.len() >= 3 {
            let sid = parts[0].trim();
            let tid = parts[1].trim();
            let field = parts[2..].join(sep);
            if let Some(matched) =
                match_replacement_plan(plan, first_table_by_source, sid, Some(tid))
            {
                let fmap = build_field_map(matched);
                let next_field = map_field_name(field.trim(), &fmap);
                return Some(format!(
                    "{}{sep}{}{sep}{next_field}",
                    matched.new_source_id, matched.new_table_id
                ));
            }
        } else if parts.len() == 2 {
            let sid = parts[0].trim();
            let field = parts[1].trim();
            if let Some(matched) = match_replacement_plan(plan, first_table_by_source, sid, None) {
                let fmap = build_field_map(matched);
                let next_field = map_field_name(field, &fmap);
                return Some(format!("{}{sep}{next_field}", matched.new_source_id));
            }
        }
    }
    None
}

fn remap_source_table_pair(
    obj: &mut Map<String, Value>,
    source_key: &str,
    table_key: &str,
    field_keys: &[&str],
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> bool {
    let raw_src = obj
        .get(source_key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    if raw_src.is_empty() {
        return false;
    }
    let raw_tid = obj
        .get(table_key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let (sid, tid, is_composite_src) = if raw_tid.is_none()
        && let Some((s, t)) = raw_src.split_once(':')
    {
        (s.trim().to_owned(), Some(t.trim().to_owned()), true)
    } else {
        (raw_src.clone(), raw_tid.clone(), false)
    };
    let Some(matched) = match_replacement_plan(plan, first_table_by_source, &sid, tid.as_deref())
    else {
        return false;
    };
    let fmap = build_field_map(matched);
    if is_composite_src {
        obj.insert(
            source_key.to_owned(),
            Value::String(format!(
                "{}:{}",
                matched.new_source_id, matched.new_table_id
            )),
        );
    } else {
        obj.insert(
            source_key.to_owned(),
            Value::String(matched.new_source_id.clone()),
        );
        if obj.contains_key(table_key) || !matched.new_table_id.is_empty() {
            obj.insert(
                table_key.to_owned(),
                Value::String(matched.new_table_id.clone()),
            );
        }
    }
    for fk in field_keys {
        if let Some(Value::String(f)) = obj.get_mut(*fk)
            && !f.is_empty()
        {
            if let Some(remapped) =
                remap_composite_source_field_token(f, plan, first_table_by_source)
            {
                *f = remapped;
            } else {
                *f = map_field_name(f, &fmap);
            }
        }
    }
    true
}

fn remap_map2d_bindings_value(
    bindings: &mut Map<String, Value>,
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> bool {
    let mut changed = false;
    for val in bindings.values_mut() {
        match val {
            Value::String(s) => {
                if let Some(next) =
                    remap_composite_source_field_token(s, plan, first_table_by_source)
                {
                    *s = next;
                    changed = true;
                }
            }
            Value::Object(obj) => {
                if remap_source_table_pair(
                    obj,
                    "sourceId",
                    "tableId",
                    &["field", "valueField", "nameField", "lngField", "latField"],
                    plan,
                    first_table_by_source,
                ) {
                    changed = true;
                }
            }
            _ => {}
        }
    }
    changed
}

fn remap_twin_data_bindings_array(
    bindings: &mut [Value],
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> bool {
    let mut changed = false;
    for item in bindings.iter_mut() {
        let Some(obj) = item.as_object_mut() else {
            continue;
        };
        let sid = obj
            .get("sourceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let tid = obj
            .get("tableId")
            .and_then(Value::as_str)
            .or_else(|| {
                obj.get("fieldMap")
                    .and_then(Value::as_object)
                    .and_then(|fm| fm.get("tableId"))
                    .and_then(Value::as_str)
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if let Some(matched) =
            match_replacement_plan(plan, first_table_by_source, &sid, tid.as_deref())
        {
            let fmap = build_field_map(matched);
            obj.insert(
                "sourceId".to_owned(),
                Value::String(matched.new_source_id.clone()),
            );
            if obj.contains_key("tableId") {
                obj.insert(
                    "tableId".to_owned(),
                    Value::String(matched.new_table_id.clone()),
                );
            }
            if let Some(Value::Object(fm)) = obj.get_mut("fieldMap") {
                if fm.contains_key("tableId") || !matched.new_table_id.is_empty() {
                    fm.insert(
                        "tableId".to_owned(),
                        Value::String(matched.new_table_id.clone()),
                    );
                }
                for (k, v) in fm.iter_mut() {
                    if k == "tableId" || k == "alarmTargetId" {
                        continue;
                    }
                    if let Some(s) = v.as_str()
                        && !s.is_empty()
                    {
                        *v = Value::String(map_field_name(s, &fmap));
                    }
                }
            }
            if let Some(Value::Array(fms)) = obj.get_mut("fieldMappings") {
                for entry in fms.iter_mut().filter_map(Value::as_object_mut) {
                    for fk in ["field", "sourceField"] {
                        if let Some(Value::String(s)) = entry.get_mut(fk)
                            && !s.is_empty()
                        {
                            *s = map_field_name(s, &fmap);
                        }
                    }
                }
            }
            changed = true;
        }
        if remap_source_table_pair(
            obj,
            "dataFilterSourceId",
            "dataFilterTableId",
            &["dataFilterField"],
            plan,
            first_table_by_source,
        ) {
            changed = true;
        }
    }
    changed
}

fn remap_state_configs_map(
    configs: &mut Map<String, Value>,
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> bool {
    let mut changed = false;
    for cfg in configs.values_mut().filter_map(Value::as_object_mut) {
        if remap_source_table_pair(
            cfg,
            "dataSourceId",
            "dataTableId",
            &["dataField", "field"],
            plan,
            first_table_by_source,
        ) {
            changed = true;
        }
        if remap_source_table_pair(
            cfg,
            "sourceId",
            "tableId",
            &["dataField", "field"],
            plan,
            first_table_by_source,
        ) {
            changed = true;
        }
    }
    changed
}

fn remap_condition_style_entries(
    styles: &mut Map<String, Value>,
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> bool {
    let mut changed = false;
    for entry in styles.values_mut() {
        let Some(obj) = entry.as_object_mut() else {
            continue;
        };
        if remap_source_table_pair(
            obj,
            "sourceId",
            "tableId",
            &["field"],
            plan,
            first_table_by_source,
        ) {
            changed = true;
        }
        if remap_source_table_pair(
            obj,
            "boundSourceId",
            "boundTableId",
            &["boundField", "field"],
            plan,
            first_table_by_source,
        ) {
            changed = true;
        }
        if let Some(Value::Array(rules)) = obj.get_mut("rules") {
            for r in rules.iter_mut().filter_map(Value::as_object_mut) {
                if remap_source_table_pair(
                    r,
                    "sourceId",
                    "tableId",
                    &["field"],
                    plan,
                    first_table_by_source,
                ) {
                    changed = true;
                }
            }
        }
    }
    changed
}

fn remap_widget_config_bindings(
    wc: &mut Map<String, Value>,
    plan: &[ReplaceTableMappingPlanDto],
    first_table_by_source: &HashMap<String, String>,
) -> bool {
    let mut changed = false;

    // 1) Text / Media URL `fieldMappings`
    if let Some(Value::Array(mappings)) = wc.get_mut("fieldMappings") {
        for fm in mappings.iter_mut().filter_map(Value::as_object_mut) {
            if remap_source_table_pair(
                fm,
                "sourceId",
                "tableId",
                &["sourceField", "field"],
                plan,
                first_table_by_source,
            ) {
                changed = true;
            } else if let Some(Value::String(sf)) = fm.get_mut("sourceField")
                && let Some(next) =
                    remap_composite_source_field_token(sf, plan, first_table_by_source)
            {
                *sf = next;
                changed = true;
            }
        }
    }

    // 2) Text / Table / WordCloud `dataBinding`
    if let Some(Value::Object(db)) = wc.get_mut("dataBinding") {
        let sid = db
            .get("sourceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let tid = db
            .get("tableId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if let Some(matched) =
            match_replacement_plan(plan, first_table_by_source, &sid, tid.as_deref())
        {
            let fmap = build_field_map(matched);
            db.insert(
                "sourceId".to_owned(),
                Value::String(matched.new_source_id.clone()),
            );
            if db.contains_key("tableId") || !matched.new_table_id.is_empty() {
                db.insert(
                    "tableId".to_owned(),
                    Value::String(matched.new_table_id.clone()),
                );
            }
            for fk in [
                "field",
                "labelField",
                "valueField",
                "wordField",
                "weightField",
                "xField",
                "yField",
                "titleField",
            ] {
                if let Some(Value::String(s)) = db.get_mut(fk)
                    && !s.is_empty()
                {
                    *s = map_field_name(s, &fmap);
                }
            }
            if let Some(Value::Array(cols)) = db.get_mut("columns") {
                for c in cols.iter_mut() {
                    if let Some(s) = c.as_str()
                        && !s.is_empty()
                    {
                        *c = Value::String(map_field_name(s, &fmap));
                    } else if let Some(obj) = c.as_object_mut() {
                        for k in ["field", "key", "dataIndex"] {
                            if let Some(Value::String(s)) = obj.get_mut(k)
                                && !s.is_empty()
                            {
                                *s = map_field_name(s, &fmap);
                            }
                        }
                    }
                }
            }
            changed = true;
        }
    }

    // 3) Chinese report `reportCellBindings`
    if let Some(Value::Object(cells)) = wc.get_mut("reportCellBindings") {
        for cell in cells.values_mut().filter_map(Value::as_object_mut) {
            if remap_source_table_pair(
                cell,
                "sourceId",
                "tableId",
                &["field", "sourceField"],
                plan,
                first_table_by_source,
            ) {
                changed = true;
            }
        }
    }

    // 4) 2D Map (`whaleMap2d.dataBindings`, JSON `content.__whaleMap2d.dataBindings`, legacy)
    if let Some(Value::Object(map_cfg)) = wc.get_mut("whaleMap2d")
        && let Some(Value::Object(bindings)) = map_cfg.get_mut("dataBindings")
        && remap_map2d_bindings_value(bindings, plan, first_table_by_source)
    {
        changed = true;
    }
    if let Some(Value::String(content)) = wc.get_mut("content")
        && content.contains("__whaleMap2d")
        && let Ok(mut parsed) = serde_json::from_str::<Value>(content)
        && let Some(bindings) = parsed
            .get_mut("__whaleMap2d")
            .and_then(Value::as_object_mut)
            .and_then(|m| m.get_mut("dataBindings"))
            .and_then(Value::as_object_mut)
        && remap_map2d_bindings_value(bindings, plan, first_table_by_source)
        && let Ok(serialized) = serde_json::to_string(&parsed)
    {
        *content = serialized;
        changed = true;
    }
    for legacy_key in [
        "map2dDataBinding",
        "map2dPointsBinding",
        "mediaBinding",
        "mediaUrlBinding",
    ] {
        if let Some(Value::Object(obj)) = wc.get_mut(legacy_key)
            && remap_source_table_pair(
                obj,
                "sourceId",
                "tableId",
                &["field", "urlField", "nameField", "valueField"],
                plan,
                first_table_by_source,
            )
        {
            changed = true;
        }
    }

    // 5) Dynamic data items & condition styles (`optionRoleMeta.relatedFields`, `conditionStyles`)
    if let Some(Value::Object(meta)) = wc.get_mut("optionRoleMeta") {
        if let Some(Value::Object(related)) = meta.get_mut("relatedFields") {
            for entry in related.values_mut().filter_map(Value::as_object_mut) {
                if remap_source_table_pair(
                    entry,
                    "boundSourceId",
                    "boundTableId",
                    &["boundField", "field"],
                    plan,
                    first_table_by_source,
                ) {
                    changed = true;
                } else {
                    for fk in ["boundField", "field"] {
                        if let Some(Value::String(s)) = entry.get_mut(fk)
                            && let Some(next) =
                                remap_composite_source_field_token(s, plan, first_table_by_source)
                        {
                            *s = next;
                            changed = true;
                        }
                    }
                }
            }
        }
        if let Some(Value::Object(styles)) = meta.get_mut("conditionStyles")
            && remap_condition_style_entries(styles, plan, first_table_by_source)
        {
            changed = true;
        }
    }

    // 6) Multi-state `stateConfigs` & `stateOverrides`
    if let Some(Value::Object(sc)) = wc.get_mut("stateConfigs")
        && remap_state_configs_map(sc, plan, first_table_by_source)
    {
        changed = true;
    }
    if let Some(Value::Object(so)) = wc.get_mut("stateOverrides") {
        for ov in so.values_mut().filter_map(Value::as_object_mut) {
            if remap_widget_config_bindings(ov, plan, first_table_by_source) {
                changed = true;
            }
        }
    }

    // 7) Data filter cross-source refs (`dataFilterSourceId` / `dataFilterTableId` / `dataFilter`)
    if remap_source_table_pair(
        wc,
        "dataFilterSourceId",
        "dataFilterTableId",
        &["dataFilterField"],
        plan,
        first_table_by_source,
    ) {
        changed = true;
    }
    if let Some(Value::Object(df)) = wc.get_mut("dataFilter")
        && remap_source_table_pair(
            df,
            "directSourceId",
            "directTableId",
            &["directField", "field"],
            plan,
            first_table_by_source,
        )
    {
        changed = true;
    }

    changed
}

pub(crate) fn apply_replacement_plan_to_runtime(
    runtimes: &mut Vec<Value>,
    plan: &[ReplaceTableMappingPlanDto],
    validate_targets: bool,
) -> Result<(usize, usize, Vec<DataConditionDto>), ApiError> {
    let sources = {
        let home = ensure_home_scene_obj(runtimes);
        read_data_sources_from_home(home)
    };
    let mut first_table_by_source: HashMap<String, String> = HashMap::new();
    let mut valid_source_tables: HashSet<(String, String)> = HashSet::new();
    for ds in &sources {
        let Some(ds_obj) = ds.as_object() else {
            continue;
        };
        let Some(sid) = ds_obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        let tables = ds_obj
            .get("tables")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if let Some(first_tid) = tables
            .first()
            .and_then(|t| t.get("id"))
            .and_then(Value::as_str)
        {
            first_table_by_source.insert(sid.to_owned(), first_tid.to_owned());
        } else {
            first_table_by_source.insert(sid.to_owned(), "default".to_owned());
            valid_source_tables.insert((sid.to_owned(), "default".to_owned()));
        }
        for tbl in &tables {
            if let Some(tid) = tbl.get("id").and_then(Value::as_str) {
                valid_source_tables.insert((sid.to_owned(), tid.to_owned()));
            }
        }
    }

    if validate_targets {
        for item in plan {
            if item.new_source_id.is_empty() || item.new_table_id.is_empty() {
                return Err(ApiError::Invalid("替换计划缺少目标数据源或目标数据表 ID"));
            }
            if !valid_source_tables
                .contains(&(item.new_source_id.clone(), item.new_table_id.clone()))
            {
                return Err(ApiError::Invalid("替换计划指向的目标数据源或数据表不存在"));
            }
        }
    }

    fn remap_scene_object_bindings(
        scene_obj: &mut Map<String, Value>,
        plan: &[ReplaceTableMappingPlanDto],
        first_table_by_source: &HashMap<String, String>,
        depth: usize,
    ) -> usize {
        if depth > 4 {
            return 0;
        }
        if let Some(Value::Array(board_twin_bindings)) = scene_obj.get_mut("dataBindings") {
            let _ =
                remap_twin_data_bindings_array(board_twin_bindings, plan, first_table_by_source);
        }
        if let Some(ps_state_configs) = scene_obj
            .get_mut("projectSettings")
            .and_then(Value::as_object_mut)
            .and_then(|ps| ps.get_mut("stateConfigs"))
            .and_then(Value::as_object_mut)
        {
            let _ = remap_state_configs_map(ps_state_configs, plan, first_table_by_source);
        }

        let mut replaced_layer_count = 0_usize;
        if let Some(cuboids) = scene_obj.get_mut("cuboids").and_then(Value::as_array_mut) {
            for layer in cuboids.iter_mut() {
                let Some(layer_obj) = layer.as_object_mut() else {
                    continue;
                };
                let mut layer_changed = false;

                if let Some(chart_data) = layer_obj
                    .get_mut("chart")
                    .and_then(Value::as_object_mut)
                    .and_then(|c| c.get_mut("data"))
                    .and_then(Value::as_object_mut)
                {
                    if chart_data.get("sourceMode").and_then(Value::as_str) == Some("public") {
                        let sid = chart_data
                            .get("publicSourceId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        let tid = chart_data
                            .get("publicTableId")
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        if let Some(matched) = match_replacement_plan(
                            plan,
                            first_table_by_source,
                            &sid,
                            tid.as_deref(),
                        ) {
                            let fmap = build_field_map(matched);
                            remap_chart_data_object(chart_data, matched, &fmap);
                            layer_changed = true;
                        }
                    }
                    if let Some(Value::Object(df)) = chart_data.get_mut("dataFilter")
                        && remap_source_table_pair(
                            df,
                            "directSourceId",
                            "directTableId",
                            &["directField", "field"],
                            plan,
                            first_table_by_source,
                        )
                    {
                        layer_changed = true;
                    }
                    if let Some(Value::Object(pcs)) = chart_data.get_mut("propertyConditionStyles")
                        && remap_condition_style_entries(pcs, plan, first_table_by_source)
                    {
                        layer_changed = true;
                    }
                }

                if let Some(kit_obj) = layer_obj.get_mut("kit").and_then(Value::as_object_mut) {
                    if kit_obj.get("sourceMode").and_then(Value::as_str) == Some("public") {
                        let sid = kit_obj
                            .get("publicSourceId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        let tid = kit_obj
                            .get("publicTableId")
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        if let Some(matched) = match_replacement_plan(
                            plan,
                            first_table_by_source,
                            &sid,
                            tid.as_deref(),
                        ) {
                            let fmap = build_field_map(matched);
                            remap_chart_data_object(kit_obj, matched, &fmap);
                            layer_changed = true;
                        }
                    }

                    if let Some(Value::Object(direct_opts)) = kit_obj.get_mut("options") {
                        if direct_opts.get("__dt_source_mode").and_then(Value::as_str)
                            == Some("public")
                        {
                            let sid = direct_opts
                                .get("__dt_public_source_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let tid = direct_opts
                                .get("__dt_public_table_id")
                                .and_then(Value::as_str)
                                .map(str::to_owned);
                            if let Some(matched) = match_replacement_plan(
                                plan,
                                first_table_by_source,
                                &sid,
                                tid.as_deref(),
                            ) {
                                let fmap = build_field_map(matched);
                                remap_kit_options_map(direct_opts, matched, &fmap);
                                layer_changed = true;
                            }
                        }
                        if let Some(Value::String(ft)) = direct_opts.get_mut("filter-table") {
                            let (sid, tid) = match ft.split_once(':') {
                                Some((s, t)) => (s.trim(), Some(t.trim())),
                                None => (ft.trim(), None),
                            };
                            if let Some(matched) =
                                match_replacement_plan(plan, first_table_by_source, sid, tid)
                            {
                                *ft = if ft.contains(':') {
                                    format!("{}:{}", matched.new_source_id, matched.new_table_id)
                                } else {
                                    matched.new_source_id.clone()
                                };
                                layer_changed = true;
                            }
                        }
                    }

                    if let Some(Value::Object(source_opts)) = kit_obj
                        .get_mut("source")
                        .and_then(Value::as_object_mut)
                        .and_then(|s| s.get_mut("options"))
                    {
                        if source_opts.get("__dt_source_mode").and_then(Value::as_str)
                            == Some("public")
                        {
                            let sid = source_opts
                                .get("__dt_public_source_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let tid = source_opts
                                .get("__dt_public_table_id")
                                .and_then(Value::as_str)
                                .map(str::to_owned);
                            if let Some(matched) = match_replacement_plan(
                                plan,
                                first_table_by_source,
                                &sid,
                                tid.as_deref(),
                            ) {
                                let fmap = build_field_map(matched);
                                remap_kit_options_map(source_opts, matched, &fmap);
                                layer_changed = true;
                            }
                        }
                        if let Some(Value::String(ft)) = source_opts.get_mut("filter-table") {
                            let (sid, tid) = match ft.split_once(':') {
                                Some((s, t)) => (s.trim(), Some(t.trim())),
                                None => (ft.trim(), None),
                            };
                            if let Some(matched) =
                                match_replacement_plan(plan, first_table_by_source, sid, tid)
                            {
                                *ft = if ft.contains(':') {
                                    format!("{}:{}", matched.new_source_id, matched.new_table_id)
                                } else {
                                    matched.new_source_id.clone()
                                };
                                layer_changed = true;
                            }
                        }
                    }
                }

                // DEF-DATA-07: Text / Media / 2D Map / Dynamic Data Items / Multi-State / Filter bindings
                if let Some(Value::Object(wc)) = layer_obj.get_mut("widgetConfig")
                    && remap_widget_config_bindings(wc, plan, first_table_by_source)
                {
                    layer_changed = true;
                }

                // DEF-DATA-07: Embedded 3D WhaleTwin `layer.twinScene.dataBindings`
                if let Some(Value::Array(twin_bindings)) = layer_obj
                    .get_mut("twinScene")
                    .and_then(Value::as_object_mut)
                    .and_then(|ts| ts.get_mut("dataBindings"))
                    && remap_twin_data_bindings_array(twin_bindings, plan, first_table_by_source)
                {
                    layer_changed = true;
                }

                if layer_changed {
                    replaced_layer_count += 1;
                }
            }
        }

        // Also remap overlay boards (`foreboard` / `backboard`) persisted on the board runtime (`DEF-DATA-07`)
        for overlay_key in ["foreboard", "backboard"] {
            if let Some(overlay_obj) = scene_obj
                .get_mut(overlay_key)
                .and_then(Value::as_object_mut)
            {
                if let Some(nested_scene) =
                    overlay_obj.get_mut("scene").and_then(Value::as_object_mut)
                {
                    replaced_layer_count += remap_scene_object_bindings(
                        nested_scene,
                        plan,
                        first_table_by_source,
                        depth + 1,
                    );
                } else {
                    replaced_layer_count += remap_scene_object_bindings(
                        overlay_obj,
                        plan,
                        first_table_by_source,
                        depth + 1,
                    );
                }
            }
        }

        replaced_layer_count
    }

    let mut replaced_layer_count = 0_usize;
    for rt in runtimes.iter_mut() {
        if let Some(scene_obj) = rt.as_object_mut() {
            replaced_layer_count +=
                remap_scene_object_bindings(scene_obj, plan, &first_table_by_source, 0);
        }
    }

    let home = ensure_home_scene_obj(runtimes);
    let mut conditions = read_conditions_from_home(home);
    let folders = read_folders_from_home(home, &conditions);
    let mut replaced_condition_count = 0_usize;

    for cond in &mut conditions {
        let mut cond_changed = false;
        for grp in &mut cond.groups {
            for rule in &mut grp.rules {
                let raw_src = rule.source_id.clone();
                let (sid, tid) = match raw_src.split_once(':') {
                    Some((s, t)) => (s, Some(t)),
                    None => (raw_src.as_str(), None),
                };
                if let Some(matched) =
                    match_replacement_plan(plan, &first_table_by_source, sid, tid)
                {
                    let fmap = build_field_map(matched);
                    rule.source_id = if raw_src.contains(':') {
                        format!("{}:{}", matched.new_source_id, matched.new_table_id)
                    } else {
                        matched.new_source_id.clone()
                    };
                    rule.field = map_field_name(&rule.field, &fmap);
                    cond_changed = true;
                }
            }
        }
        // Also remap legacy flat `cond.field` when no groups exist (`DEF-DATA-07`)
        if cond.groups.is_empty() && !cond.field.trim().is_empty() {
            if let Some(next_tok) =
                remap_composite_source_field_token(&cond.field, plan, &first_table_by_source)
            {
                cond.field = next_tok;
                cond_changed = true;
            } else if let Some(first_plan) = plan.first() {
                let fmap = build_field_map(first_plan);
                let next_f = map_field_name(&cond.field, &fmap);
                if next_f != cond.field {
                    cond.field = next_f;
                    cond_changed = true;
                }
            }
        }
        if cond_changed {
            replaced_condition_count += 1;
        }
    }

    if replaced_condition_count > 0 {
        write_conditions_to_home(home, &conditions, &folders)?;
    }

    Ok((replaced_layer_count, replaced_condition_count, conditions))
}

fn sanitize_download_filename(raw: &str, fallback_ext: &str) -> String {
    let base: String = raw
        .chars()
        .map(|ch| {
            if matches!(ch, '/' | '\\' | '"' | '\r' | '\n' | '\0') {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = base.trim();
    if trimmed.is_empty() {
        format!("data.{fallback_ext}")
    } else if trimmed.contains('.') {
        trimmed.to_owned()
    } else {
        format!("{trimmed}.{fallback_ext}")
    }
}

pub(crate) fn extract_download_payload(
    source_obj: &Map<String, Value>,
) -> Result<(String, &'static str, Vec<u8>), ApiError> {
    let conn = effective_connector_lower(source_obj);
    let cfg = source_obj.get("config").and_then(Value::as_object);
    let default_ext = match conn.as_str() {
        "csv" => "csv",
        "excel" => "xlsx",
        _ => "json",
    };

    let raw_name = cfg
        .and_then(|c| c.get("filename"))
        .and_then(Value::as_str)
        .or_else(|| source_obj.get("filePath").and_then(Value::as_str))
        .or_else(|| source_obj.get("name").and_then(Value::as_str))
        .unwrap_or("data");
    let filename = sanitize_download_filename(raw_name, default_ext);

    let lower_filename = filename.to_ascii_lowercase();
    let content_type = if conn == "csv" || lower_filename.ends_with(".csv") {
        "text/csv; charset=utf-8"
    } else if lower_filename.ends_with(".xls") {
        "application/vnd.ms-excel"
    } else if conn == "excel" || lower_filename.ends_with(".xlsx") {
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    } else {
        "application/json; charset=utf-8"
    };

    if let Some(b64) = cfg
        .and_then(|c| c.get("contentBase64"))
        .and_then(Value::as_str)
        && !b64.trim().is_empty()
    {
        let clean = b64
            .trim()
            .strip_prefix("data:")
            .and_then(|rest| rest.split_once(";base64,").map(|(_, d)| d))
            .unwrap_or_else(|| b64.trim());
        let bytes = BASE64_STANDARD
            .decode(clean.as_bytes())
            .map_err(|_| ApiError::Invalid("文件内容 Base64 编码无效"))?;
        return Ok((filename, content_type, bytes));
    }

    if let Some(sample) = source_obj.get("sampleJson").and_then(Value::as_str)
        && !sample.trim().is_empty()
        && sample.trim() != "[]"
    {
        return Ok((filename, content_type, sample.as_bytes().to_vec()));
    }

    if let Some(cached) = cfg.and_then(|c| c.get("cachedData")) {
        let serialized = serde_json::to_vec_pretty(cached)?;
        return Ok((filename, "application/json; charset=utf-8", serialized));
    }

    let first_rows = source_obj
        .get("tables")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|t| t.get("rows"))
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let fallback_bytes = serde_json::to_vec_pretty(&first_rows)?;
    Ok((filename, "application/json; charset=utf-8", fallback_bytes))
}

// ---------------------------------------------------------------------------
// Axum HTTP Route Handlers
// ---------------------------------------------------------------------------

/// `GET /api/projects/{id}/data-sources`
pub(crate) async fn list_data_sources(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
) -> Result<Json<ListDataSourcesResponse>, ApiError> {
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let (data_sources, connection_history, conditions) = {
        let home = ensure_home_scene_obj(&mut runtimes);
        (
            read_data_sources_from_home(home),
            read_connection_history_from_home(home),
            read_conditions_from_home(home),
        )
    };
    let used_source_table_keys =
        collect_used_source_table_keys(&runtimes, &data_sources, &conditions);

    Ok(Json(ListDataSourcesResponse {
        ok: true,
        project_id: canonical_id,
        draft_revision,
        data_sources,
        used_source_table_keys,
        connection_history,
    }))
}

/// `PUT /api/projects/{id}/data-sources`
pub(crate) async fn replace_data_sources(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<ReplaceDataSourcesRequest>,
) -> Result<Json<DataSourceMutationResponse>, ApiError> {
    if req.data_sources.len() > MAX_DATA_SOURCES {
        return Err(ApiError::Invalid("项目数据源数量超出上限 (100)"));
    }

    let mut normalized = Vec::with_capacity(req.data_sources.len());
    let mut seen_ids = HashSet::new();
    for raw in req.data_sources {
        let src = normalize_data_source_value(raw, true)?;
        let sid = src
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        if !seen_ids.insert(sid) {
            return Err(ApiError::Conflict("存在重复的数据源 id"));
        }
        normalized.push(src);
    }

    let history = req.connection_history;
    let normalized_clone = normalized.clone();
    let (canonical_id, next_rev, ()) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        move |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            write_data_sources_to_home(home, &normalized_clone)?;
            if let Some(ref hist) = history {
                let settings = ensure_project_settings_obj(home);
                settings.insert("connectionHistory".to_owned(), Value::Array(hist.clone()));
            }
            Ok(())
        },
    )
    .await?;

    Ok(Json(DataSourceMutationResponse {
        ok: true,
        message: "保存成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        source: None,
        table: None,
        deleted_id: None,
        data_sources: normalized,
    }))
}

/// `POST /api/projects/{id}/data-sources`
pub(crate) async fn create_data_source(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<CreateDataSourceRequest>,
) -> Result<(StatusCode, Json<DataSourceMutationResponse>), ApiError> {
    let created = normalize_data_source_value(req.source, true)?;
    let created_id = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let created_clone = created.clone();

    let (canonical_id, next_rev, all_sources) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        move |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            let mut sources = read_data_sources_from_home(home);
            if sources.len() >= MAX_DATA_SOURCES {
                return Err(ApiError::Invalid("项目数据源数量超出上限 (100)"));
            }
            if sources
                .iter()
                .any(|s| s.get("id").and_then(Value::as_str) == Some(created_id.as_str()))
            {
                return Err(ApiError::Conflict("数据源 id 已存在"));
            }
            sources.push(created_clone.clone());
            write_data_sources_to_home(home, &sources)?;
            Ok(sources)
        },
    )
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(DataSourceMutationResponse {
            ok: true,
            message: "添加数据源成功".to_owned(),
            project_id: canonical_id,
            draft_revision: next_rev,
            source: Some(created),
            table: None,
            deleted_id: None,
            data_sources: all_sources,
        }),
    ))
}

/// `PATCH /api/projects/{id}/data-sources/{source_id}`
pub(crate) async fn update_data_source(
    State(state): State<AppState>,
    Path((project_id, source_id)): Path<(String, String)>,
    Json(req): Json<UpdateDataSourceRequest>,
) -> Result<Json<DataSourceMutationResponse>, ApiError> {
    let patch_map = match req.patch {
        Some(p) => p,
        None => req.extra,
    };

    let (canonical_id, next_rev, (updated_source, all_sources)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            move |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut sources = read_data_sources_from_home(home);
                let idx = sources
                    .iter()
                    .position(|s| s.get("id").and_then(Value::as_str) == Some(source_id.as_str()))
                    .ok_or(ApiError::NotFound)?;

                let mut merged = sources[idx].as_object().cloned().unwrap_or_default();
                for (k, v) in &patch_map {
                    if k == "id" {
                        continue;
                    }
                    merged.insert(k.clone(), v.clone());
                }
                let normalized = normalize_data_source_value(Value::Object(merged), false)?;
                sources[idx] = normalized.clone();
                write_data_sources_to_home(home, &sources)?;
                Ok((normalized, sources))
            },
        )
        .await?;

    Ok(Json(DataSourceMutationResponse {
        ok: true,
        message: "保存成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        source: Some(updated_source),
        table: None,
        deleted_id: None,
        data_sources: all_sources,
    }))
}

/// `DELETE /api/projects/{id}/data-sources/{source_id}`
pub(crate) async fn delete_data_source(
    State(state): State<AppState>,
    Path((project_id, source_id)): Path<(String, String)>,
    Query(query): Query<RevisionOnlyQuery>,
) -> Result<Json<DataSourceMutationResponse>, ApiError> {
    let target_id = source_id.clone();
    let (canonical_id, next_rev, all_sources) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        query.expected_revision.as_deref(),
        move |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            let mut sources = read_data_sources_from_home(home);
            let before = sources.len();
            sources.retain(|s| s.get("id").and_then(Value::as_str) != Some(target_id.as_str()));
            if sources.len() == before {
                return Err(ApiError::NotFound);
            }
            write_data_sources_to_home(home, &sources)?;
            Ok(sources)
        },
    )
    .await?;

    Ok(Json(DataSourceMutationResponse {
        ok: true,
        message: "删除数据源成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        source: None,
        table: None,
        deleted_id: Some(source_id),
        data_sources: all_sources,
    }))
}

/// `PATCH /api/projects/{id}/data-sources/{source_id}/tables/{table_id}/schema`
pub(crate) async fn update_table_schema(
    State(state): State<AppState>,
    Path((project_id, source_id, table_id)): Path<(String, String, String)>,
    Json(req): Json<UpdateTableSchemaRequest>,
) -> Result<Json<DataSourceMutationResponse>, ApiError> {
    let expected_revision = req.expected_revision.clone();
    let (canonical_id, next_rev, (updated_source, updated_table, all_sources)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            expected_revision.as_deref(),
            move |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut sources = read_data_sources_from_home(home);
                let idx = sources
                    .iter()
                    .position(|s| s.get("id").and_then(Value::as_str) == Some(source_id.as_str()))
                    .ok_or(ApiError::NotFound)?;

                let mut source_obj = sources[idx].as_object().cloned().unwrap_or_default();
                let updated_tbl = apply_table_schema_patch(&mut source_obj, &table_id, &req)?;
                let normalized = normalize_data_source_value(Value::Object(source_obj), false)?;
                sources[idx] = normalized.clone();
                write_data_sources_to_home(home, &sources)?;
                Ok((normalized, updated_tbl, sources))
            },
        )
        .await?;

    Ok(Json(DataSourceMutationResponse {
        ok: true,
        message: "保存成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        source: Some(updated_source),
        table: Some(updated_table),
        deleted_id: None,
        data_sources: all_sources,
    }))
}

/// `POST /api/projects/{id}/data-sources/replace`
pub(crate) async fn replace_project_data_source_bindings(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<ReplaceProjectBindingsRequest>,
) -> Result<Json<ReplaceProjectBindingsResponse>, ApiError> {
    if req.plan.is_empty() {
        return Err(ApiError::Invalid("请先选择需要替换的数据表"));
    }

    let plan = req.plan;
    let (canonical_id, next_rev, (replaced_layer_count, replaced_condition_count, data_conditions)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            move |_boards, runtimes| apply_replacement_plan_to_runtime(runtimes, &plan, true),
        )
        .await?;

    Ok(Json(ReplaceProjectBindingsResponse {
        ok: true,
        message: "替换成功!".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        replaced_layer_count,
        replaced_condition_count,
        data_conditions,
    }))
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceApiDomainRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) old_domain: String,
    #[serde(default)]
    pub(crate) new_domain: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceApiDomainResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    pub(crate) replaced_count: usize,
    pub(crate) matched_source_ids: Vec<String>,
    pub(crate) data_sources: Vec<Value>,
}

const DOMAIN_CONFIG_URL_KEYS: [&str; 5] = ["url", "endpoint", "baseUrl", "bridgeUrl", "wsUrl"];

fn replace_domain_in_map(
    map: &mut Map<String, Value>,
    old_domain: &str,
    new_domain: &str,
) -> usize {
    let mut count = 0_usize;
    if let Some(Value::String(ep)) = map.get_mut("endpoint")
        && ep.contains(old_domain)
    {
        *ep = ep.replace(old_domain, new_domain);
        count += 1;
    }
    if let Some(Value::Object(cfg)) = map.get_mut("config") {
        for key in DOMAIN_CONFIG_URL_KEYS {
            if let Some(Value::String(val)) = cfg.get_mut(key)
                && val.contains(old_domain)
            {
                *val = val.replace(old_domain, new_domain);
                count += 1;
            }
        }
    }
    count
}

pub(crate) fn replace_api_domain_in_sources(
    sources: &mut [Value],
    old_domain: &str,
    new_domain: &str,
) -> (usize, Vec<String>) {
    let mut total_replaced = 0_usize;
    let mut matched_ids = Vec::new();
    for entry in sources.iter_mut() {
        let Some(obj) = entry.as_object_mut() else {
            continue;
        };
        let mut hits = replace_domain_in_map(obj, old_domain, new_domain);
        if let Some(Value::Object(backup)) = obj.get_mut("_dynamicSourceBackup") {
            hits += replace_domain_in_map(backup, old_domain, new_domain);
        }
        if hits > 0 {
            total_replaced += hits;
            if let Some(id) = obj.get("id").and_then(Value::as_str) {
                let id_str = id.to_owned();
                if !matched_ids.contains(&id_str) {
                    matched_ids.push(id_str);
                }
            }
        }
    }
    (total_replaced, matched_ids)
}

/// `POST /api/projects/{id}/data-sources/replace-api-domain`
pub(crate) async fn replace_api_domain(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<ReplaceApiDomainRequest>,
) -> Result<Json<ReplaceApiDomainResponse>, ApiError> {
    let old_domain = req.old_domain.trim();
    let new_domain = req.new_domain.trim();
    if old_domain.is_empty() || old_domain.chars().any(char::is_control) {
        return Err(ApiError::Invalid("请输入有效的原 API 域名"));
    }
    if new_domain.is_empty() || new_domain.chars().any(char::is_control) {
        return Err(ApiError::Invalid("请输入有效的新 API 域名"));
    }
    if old_domain == new_domain {
        return Err(ApiError::Invalid("新域名不能与原域名相同"));
    }
    let old_owned = old_domain.to_owned();
    let new_owned = new_domain.to_owned();

    let (canonical_id, next_rev, (replaced_count, matched_source_ids, data_sources)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            move |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut sources = read_data_sources_from_home(home);
                let (replaced, matched) =
                    replace_api_domain_in_sources(&mut sources, &old_owned, &new_owned);
                if replaced > 0 {
                    write_data_sources_to_home(home, &sources)?;
                }
                Ok((replaced, matched, sources))
            },
        )
        .await?;

    let message = if replaced_count > 0 {
        format!(
            "已替换 {replaced_count} 处域名引用（涉及 {} 个数据源）",
            matched_source_ids.len()
        )
    } else {
        "未匹配到包含原域名的数据源".to_owned()
    };
    Ok(Json(ReplaceApiDomainResponse {
        ok: true,
        message,
        project_id: canonical_id,
        draft_revision: next_rev,
        replaced_count,
        matched_source_ids,
        data_sources,
    }))
}

/// `GET /api/projects/{id}/data-sources/{source_id}/download`
pub(crate) async fn download_data_source_file(
    State(state): State<AppState>,
    Path((project_id, source_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let (_, dtpj_bytes, _) = projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);
    let sources = read_data_sources_from_home(home);
    let source = sources
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(source_id.as_str()))
        .and_then(Value::as_object)
        .ok_or(ApiError::NotFound)?;

    let (filename, content_type, bytes) = extract_download_payload(source)?;
    let disposition_val = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
        .unwrap_or_else(|_| HeaderValue::from_static("attachment; filename=\"data.json\""));

    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (header::CONTENT_DISPOSITION, disposition_val),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        bytes,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// Comprehensive Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
    use serde_json::{Map, Value, json};

    use super::{
        ReplaceFieldMappingDto, ReplaceTableMappingPlanDto, UpdateTableSchemaRequest,
        apply_replacement_plan_to_runtime, apply_table_schema_patch, extract_download_payload,
        normalize_data_source_value,
    };

    #[test]
    fn normalize_static_refresh_interval_clamps_under_10s_but_preserves_dynamic() {
        let json_src = normalize_data_source_value(
            json!({
                "id": "ds-json",
                "name": "静态JSON",
                "type": "json",
                "connectorType": "json",
                "refreshSec": 1,
                "refreshPolicy": { "enabled": true, "intervalSec": 3, "mode": "custom", "customSec": 3, "presetId": "custom" },
                "config": { "refreshPreset": "1s" }
            }),
            false,
        )
        .expect("valid static json");
        assert_eq!(json_src["refreshSec"], json!(10));
        assert_eq!(json_src["refreshPolicy"]["intervalSec"], json!(10));
        assert_eq!(json_src["refreshPolicy"]["customSec"], json!(10));
        assert_eq!(json_src["config"]["refreshPreset"], json!("10s"));

        let api_src = normalize_data_source_value(
            json!({
                "id": "ds-api",
                "name": "实时API",
                "type": "api",
                "connectorType": "api",
                "dataCategory": "dynamic",
                "refreshSec": 1,
                "refreshPolicy": { "enabled": true, "intervalSec": 1, "mode": "preset", "presetId": "1s" }
            }),
            false,
        )
        .expect("valid dynamic api");
        assert_eq!(api_src["refreshSec"], json!(1));
        assert_eq!(api_src["refreshPolicy"]["intervalSec"], json!(1));
    }

    #[test]
    fn apply_table_schema_patch_updates_alias_types_carousel_and_policy() {
        let mut src_obj = json!({
            "id": "ds-1",
            "name": "销售数据",
            "type": "api",
            "connectorType": "api",
            "tables": [{
                "id": "tbl-1",
                "name": "orders",
                "columns": ["city", "amount"]
            }]
        })
        .as_object()
        .expect("object")
        .clone();

        let mut col_types = Map::new();
        col_types.insert("city".to_owned(), json!("string"));
        col_types.insert("amount".to_owned(), json!("number"));

        let updated = apply_table_schema_patch(
            &mut src_obj,
            "tbl-1",
            &UpdateTableSchemaRequest {
                expected_revision: None,
                name: Some("订单明细".to_owned()),
                row_carousel: Some(true),
                refresh_policy: Some(json!({ "enabled": true, "intervalSec": 60, "mode": "preset", "presetId": "1m" })),
                column_schemas: Some(vec![
                    json!({ "name": "城市", "originalName": "city", "alias": "城市", "type": "string" }),
                    json!({ "name": "金额", "originalName": "amount", "alias": "金额", "type": "number" }),
                ]),
                column_types: Some(col_types),
            },
        )
        .expect("patch table schema");

        assert_eq!(updated["name"], json!("订单明细"));
        assert_eq!(updated["rowCarousel"], json!(true));
        assert_eq!(updated["columnTypes"]["amount"], json!("number"));
        assert_eq!(updated["columnSchemas"][1]["alias"], json!("金额"));
    }

    #[test]
    fn apply_replacement_plan_remaps_chart_kit_and_conditions_across_boards() {
        let mut runtimes = vec![json!({
            "view": "board",
            "dataSources": [
                {
                    "id": "ds-old",
                    "name": "旧数据源",
                    "type": "json",
                    "tables": [{ "id": "t-old", "name": "old_tbl", "columns": ["cat", "val"] }]
                },
                {
                    "id": "ds-new",
                    "name": "新数据源",
                    "type": "json",
                    "tables": [{ "id": "t-new", "name": "new_tbl", "columns": ["region", "total"] }]
                }
            ],
            "dataConditions": [{
                "id": "cond-1",
                "name": "高额告警",
                "groups": [{
                    "id": "g-1",
                    "rules": [{
                        "id": "r-1",
                        "sourceId": "ds-old:t-old",
                        "selector": "any",
                        "field": "val",
                        "operator": "gt",
                        "value": "50"
                    }]
                }]
            }],
            "cuboids": [
                {
                    "id": "layer-chart",
                    "chart": {
                        "kind": "bar",
                        "data": {
                            "sourceMode": "public",
                            "publicSourceId": "ds-old",
                            "publicTableId": "t-old",
                            "fieldBindings": {
                                "name": [{ "field": "cat" }],
                                "value": [{ "field": "val", "aggregation": "sum" }]
                            }
                        }
                    }
                },
                {
                    "id": "layer-kit",
                    "kit": {
                        "source": {
                            "options": {
                                "__dt_source_mode": "public",
                                "__dt_public_source_id": "ds-old",
                                "__dt_public_table_id": "t-old",
                                "related-fields": {
                                    "[\"text\"]": [{ "uid": ["c_private", "t_private", "cat"] }]
                                }
                            }
                        }
                    }
                }
            ]
        })];

        let plan = vec![ReplaceTableMappingPlanDto {
            old_source_id: "ds-old".to_owned(),
            old_table_id: "t-old".to_owned(),
            old_table_name: "old_tbl".to_owned(),
            new_source_id: "ds-new".to_owned(),
            new_table_id: "t-new".to_owned(),
            new_table_name: "new_tbl".to_owned(),
            field_mappings: vec![
                ReplaceFieldMappingDto {
                    old_field: "cat".to_owned(),
                    new_field: "region".to_owned(),
                },
                ReplaceFieldMappingDto {
                    old_field: "val".to_owned(),
                    new_field: "total".to_owned(),
                },
            ],
        }];

        let (layers_count, conds_count, updated_conds) =
            apply_replacement_plan_to_runtime(&mut runtimes, &plan, true).expect("replace ok");

        assert_eq!(layers_count, 2);
        assert_eq!(conds_count, 1);
        assert_eq!(
            runtimes[0]["cuboids"][0]["chart"]["data"]["publicSourceId"],
            json!("ds-new")
        );
        assert_eq!(
            runtimes[0]["cuboids"][0]["chart"]["data"]["fieldBindings"]["value"][0]["field"],
            json!("total")
        );
        assert_eq!(
            runtimes[0]["cuboids"][1]["kit"]["source"]["options"]["__dt_public_source_id"],
            json!("ds-new")
        );
        assert_eq!(
            runtimes[0]["cuboids"][1]["kit"]["source"]["options"]["related-fields"]["[\"text\"]"]
                [0]["uid"][2],
            json!("region")
        );
        assert_eq!(
            updated_conds[0].groups[0].rules[0].source_id,
            "ds-new:t-new"
        );
        assert_eq!(updated_conds[0].groups[0].rules[0].field, "total");
    }

    #[test]
    fn extract_download_payload_prefers_content_base64_and_falls_back_to_sample() {
        let encoded = BASE64_STANDARD.encode(b"[{\"city\":\"Shanghai\",\"val\":42}]");
        let obj = json!({
            "id": "ds-file",
            "name": "销售",
            "type": "json",
            "config": {
                "filename": "sales.json",
                "contentBase64": encoded
            }
        })
        .as_object()
        .expect("obj")
        .clone();

        let (fname, ctype, bytes) = extract_download_payload(&obj).expect("extract ok");
        assert_eq!(fname, "sales.json");
        assert!(ctype.contains("application/json"));
        assert_eq!(
            String::from_utf8(bytes).expect("utf8"),
            "[{\"city\":\"Shanghai\",\"val\":42}]"
        );

        let csv_fallback = json!({
            "id": "ds-csv",
            "name": "报表",
            "type": "csv",
            "sampleJson": "name,value\nA,10\n"
        })
        .as_object()
        .expect("obj")
        .clone();
        let (csv_name, csv_ctype, csv_bytes) =
            extract_download_payload(&csv_fallback).expect("csv ok");
        assert_eq!(csv_name, "报表.csv");
        assert!(csv_ctype.contains("text/csv"));
        assert_eq!(
            String::from_utf8(csv_bytes).expect("utf8"),
            "name,value\nA,10\n"
        );
    }

    #[test]
    fn extract_download_payload_returns_empty_rows_json_when_unpopulated() {
        let empty = Map::new();
        let (fname, ctype, bytes) = extract_download_payload(&empty).expect("empty ok");
        assert_eq!(fname, "data.json");
        assert!(ctype.contains("application/json"));
        let parsed: Value = serde_json::from_slice(&bytes).expect("valid json");
        assert_eq!(parsed, json!([]));
    }

    #[test]
    fn replace_api_domain_updates_endpoints_config_and_dynamic_backup() {
        let mut sources = vec![
            json!({
                "id": "ds-api-1",
                "name": "主接口",
                "endpoint": "https://old.example.com/v1/metrics",
                "config": {
                    "url": "https://old.example.com/v1/metrics",
                    "baseUrl": "https://old.example.com",
                    "bridgeUrl": "https://other.example.com/bridge",
                    "wsUrl": "wss://old.example.com/ws"
                }
            }),
            json!({
                "id": "ds-static-backup",
                "name": "快照接口",
                "dataCategory": "static",
                "endpoint": "",
                "_dynamicSourceBackup": {
                    "endpoint": "https://old.example.com/v2/list",
                    "config": {
                        "endpoint": "https://old.example.com/v2/list"
                    }
                }
            }),
            json!({
                "id": "ds-untouched",
                "name": "无关接口",
                "endpoint": "https://unrelated.example.org/data"
            }),
        ];

        let (count, matched) = super::replace_api_domain_in_sources(
            &mut sources,
            "https://old.example.com",
            "https://new.example.com",
        );
        // Matches: endpoint, config.url, config.baseUrl, _dynamicSourceBackup.endpoint,
        // _dynamicSourceBackup.config.endpoint (wss:// scheme intentionally does not match https://).
        assert_eq!(count, 5);
        assert_eq!(matched, vec!["ds-api-1", "ds-static-backup"]);
        assert_eq!(
            sources[0]["config"]["wsUrl"],
            json!("wss://old.example.com/ws")
        );
        assert_eq!(
            sources[0]["endpoint"],
            json!("https://new.example.com/v1/metrics")
        );
        assert_eq!(
            sources[0]["config"]["baseUrl"],
            json!("https://new.example.com")
        );
        assert_eq!(
            sources[0]["config"]["bridgeUrl"],
            json!("https://other.example.com/bridge")
        );
        assert_eq!(
            sources[1]["_dynamicSourceBackup"]["config"]["endpoint"],
            json!("https://new.example.com/v2/list")
        );
        assert_eq!(
            sources[2]["endpoint"],
            json!("https://unrelated.example.org/data")
        );
    }

    #[test]
    fn def_data_07_replacement_plan_remaps_all_7_additional_binding_surfaces() {
        let mut runtimes = vec![json!({
            "dataSources": [
                { "id": "ds-old", "tables": [{ "id": "t-old", "name": "sales_old" }] },
                { "id": "ds-new", "tables": [{ "id": "t-new", "name": "sales_new" }] }
            ],
            "projectSettings": {
                "stateConfigs": {
                    "s-proj": { "dataSourceId": "ds-old", "dataTableId": "t-old", "dataField": "val" }
                }
            },
            "cuboids": [
                {
                    "id": "l-text-media",
                    "widgetConfig": {
                        "fieldMappings": [
                            { "id": "m1", "sourceId": "ds-old", "tableId": "t-old", "sourceField": "val", "targetProp": "media.srcs" }
                        ],
                        "dataBinding": { "sourceId": "ds-old", "tableId": "t-old", "labelField": "name", "valueField": "val" },
                        "optionRoleMeta": {
                            "relatedFields": {
                                "title": { "boundSourceId": "ds-old", "boundTableId": "t-old", "boundField": "val" }
                            },
                            "conditionStyles": {
                                "color": { "sourceId": "ds-old", "tableId": "t-old", "field": "val" }
                            }
                        },
                        "stateConfigs": {
                            "s1": { "dataSourceId": "ds-old", "dataTableId": "t-old", "dataField": "val" }
                        },
                        "dataFilterSourceId": "ds-old",
                        "dataFilterTableId": "t-old",
                        "dataFilterField": "val"
                    }
                },
                {
                    "id": "l-map2d",
                    "widgetConfig": {
                        "content": "{\"__whaleMap2d\":{\"dataBindings\":{\"value\":\"ds-old::t-old::val\"}}}"
                    }
                },
                {
                    "id": "l-twin",
                    "twinScene": {
                        "dataBindings": [
                            { "id": "b1", "sourceId": "ds-old", "fieldMap": { "tableId": "t-old", "value": "val" } }
                        ]
                    }
                }
            ],
            "foreboard": {
                "cuboids": [
                    {
                        "id": "l-fore",
                        "widgetConfig": {
                            "fieldMappings": [
                                { "targetField": "title", "sourceId": "ds-old", "tableId": "t-old", "sourceField": "val" }
                            ]
                        }
                    }
                ]
            },
            "backboard": {
                "scene": {
                    "cuboids": [
                        {
                            "id": "l-back",
                            "widgetConfig": {
                                "dataBinding": { "sourceId": "ds-old", "tableId": "t-old", "valueField": "val" }
                            }
                        }
                    ]
                }
            }
        })];

        let plan = vec![ReplaceTableMappingPlanDto {
            old_source_id: "ds-old".to_owned(),
            old_table_id: "t-old".to_owned(),
            old_table_name: "sales_old".to_owned(),
            new_source_id: "ds-new".to_owned(),
            new_table_id: "t-new".to_owned(),
            new_table_name: "sales_new".to_owned(),
            field_mappings: vec![super::ReplaceFieldMappingDto {
                old_field: "val".to_owned(),
                new_field: "score".to_owned(),
            }],
        }];

        let (replaced_layers, _, _) = apply_replacement_plan_to_runtime(&mut runtimes, &plan, true)
            .expect("replace all surfaces");
        assert_eq!(replaced_layers, 5);

        let rt = &runtimes[0];
        assert_eq!(
            rt["projectSettings"]["stateConfigs"]["s-proj"]["dataSourceId"],
            "ds-new"
        );
        assert_eq!(
            rt["projectSettings"]["stateConfigs"]["s-proj"]["dataField"],
            "score"
        );

        let wc0 = &rt["cuboids"][0]["widgetConfig"];
        assert_eq!(wc0["fieldMappings"][0]["sourceId"], "ds-new");
        assert_eq!(wc0["fieldMappings"][0]["sourceField"], "score");
        assert_eq!(wc0["dataBinding"]["sourceId"], "ds-new");
        assert_eq!(wc0["dataBinding"]["valueField"], "score");
        assert_eq!(
            wc0["optionRoleMeta"]["relatedFields"]["title"]["boundSourceId"],
            "ds-new"
        );
        assert_eq!(
            wc0["optionRoleMeta"]["relatedFields"]["title"]["boundField"],
            "score"
        );
        assert_eq!(
            wc0["optionRoleMeta"]["conditionStyles"]["color"]["field"],
            "score"
        );
        assert_eq!(wc0["stateConfigs"]["s1"]["dataSourceId"], "ds-new");
        assert_eq!(wc0["stateConfigs"]["s1"]["dataField"], "score");
        assert_eq!(wc0["dataFilterSourceId"], "ds-new");
        assert_eq!(wc0["dataFilterField"], "score");

        let map_json: Value = serde_json::from_str(
            rt["cuboids"][1]["widgetConfig"]["content"]
                .as_str()
                .expect("str"),
        )
        .expect("json");
        assert_eq!(
            map_json["__whaleMap2d"]["dataBindings"]["value"],
            "ds-new::t-new::score"
        );

        let twin_b = &rt["cuboids"][2]["twinScene"]["dataBindings"][0];
        assert_eq!(twin_b["sourceId"], "ds-new");
        assert_eq!(twin_b["fieldMap"]["tableId"], "t-new");
        assert_eq!(twin_b["fieldMap"]["value"], "score");

        assert_eq!(
            rt["foreboard"]["cuboids"][0]["widgetConfig"]["fieldMappings"][0]["sourceId"],
            "ds-new"
        );
        assert_eq!(
            rt["foreboard"]["cuboids"][0]["widgetConfig"]["fieldMappings"][0]["sourceField"],
            "score"
        );
        assert_eq!(
            rt["backboard"]["scene"]["cuboids"][0]["widgetConfig"]["dataBinding"]["sourceId"],
            "ds-new"
        );
        assert_eq!(
            rt["backboard"]["scene"]["cuboids"][0]["widgetConfig"]["dataBinding"]["valueField"],
            "score"
        );
    }
}
