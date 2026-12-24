//! Data conditions (`数据条件`), condition folders (`条件分组`), board/component states
//! (`看板状态` / `组件状态`), and server-side OR-of-AND evaluation / state resolution APIs.
//!
//! Aligns with ShanHaiBi v4.7.14 (`https://www.shanhaibi.com/docs/v1/isz9fh/`) while persisting
//! atomically into each project's canonical `DTPJ` FlatBuffers snapshot (`runtime[0]` & board
//! scenes) under a MySQL `FOR UPDATE` lock with optimistic `expectedRevision` concurrency control.

use std::collections::{HashMap, HashSet};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::{AppState, error::ApiError, projects, scene};

const MAX_CONDITIONS: usize = 200;
const MAX_FOLDERS: usize = 100;
const MAX_GROUPS_PER_CONDITION: usize = 30;
const MAX_RULES_PER_GROUP: usize = 30;
const MAX_STATES: usize = 100;
const MAX_NAME_CHARS: usize = 120;
const MAX_FIELD_CHARS: usize = 120;
const MAX_VALUE_CHARS: usize = 512;

// ---------------------------------------------------------------------------
// Wire DTOs (Editor-native + ShanHaiBi v4.7.14 dual-schema support)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DataConditionRuleDto {
    #[serde(default)]
    pub(crate) id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) source_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) selector: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) index: Option<i64>,
    #[serde(default)]
    pub(crate) field: String,
    #[serde(default, alias = "func")]
    pub(crate) operator: String,
    #[serde(default, alias = "args")]
    pub(crate) value: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DataConditionGroupDto {
    #[serde(default)]
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) rules: Vec<DataConditionRuleDto>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShanhaibiConditionGroupDto {
    pub(crate) uid: String,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DataConditionDto {
    #[serde(default, alias = "uid")]
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) folder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) group_id: Option<String>,
    #[serde(default)]
    pub(crate) field: String,
    #[serde(default = "default_operator")]
    pub(crate) operator: String,
    #[serde(default)]
    pub(crate) value: String,
    #[serde(default)]
    pub(crate) groups: Vec<DataConditionGroupDto>,
    /// Optional ShanHaiBi v4.7.14 2D OR-of-AND matrix (`rules: [[{ field, func, args }]]`)
    /// accepted on input for 1:1 interoperability.
    #[serde(default, skip_serializing)]
    pub(crate) rules: Option<Vec<Vec<DataConditionRuleDto>>>,
}

fn default_operator() -> String {
    "eq".to_owned()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShanhaibiConditionRuleView {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) source_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) field: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) selector: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) index: Option<i64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) func: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) args: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShanhaibiConditionView {
    pub(crate) uid: String,
    pub(crate) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) group_id: Option<String>,
    pub(crate) rules: Vec<Vec<ShanhaibiConditionRuleView>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectParamDto {
    pub(crate) key: String,
    #[serde(default)]
    pub(crate) value: String,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "type")]
    pub(crate) param_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) locked: Option<bool>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DataSourceTableSummaryDto {
    pub(crate) source_id: String,
    pub(crate) source_name: String,
    pub(crate) table_id: String,
    pub(crate) table_name: String,
    pub(crate) columns: Vec<String>,
    pub(crate) row_count: usize,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListConditionsQuery {
    #[serde(default)]
    pub(crate) keyword: Option<String>,
    #[serde(default)]
    pub(crate) folder: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConditionsPayloadResponse {
    pub(crate) ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) data_condition_folders: Vec<String>,
    pub(crate) data_condition_groups: Vec<ShanhaibiConditionGroupDto>,
    pub(crate) data_conditions: Vec<DataConditionDto>,
    pub(crate) shanhaibi_conditions: Vec<ShanhaibiConditionView>,
    pub(crate) project_params: Vec<ProjectParamDto>,
    pub(crate) data_source_tables: Vec<DataSourceTableSummaryDto>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceConditionsRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) data_conditions: Vec<DataConditionDto>,
    #[serde(default)]
    pub(crate) data_condition_folders: Option<Vec<String>>,
    #[serde(default)]
    pub(crate) data_condition_groups: Option<Vec<ShanhaibiConditionGroupDto>>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateConditionRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) id: Option<String>,
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) folder: Option<String>,
    #[serde(default)]
    pub(crate) group_id: Option<String>,
    #[serde(default)]
    pub(crate) groups: Option<Vec<DataConditionGroupDto>>,
    #[serde(default)]
    pub(crate) rules: Option<Vec<Vec<DataConditionRuleDto>>>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateConditionRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) folder: Option<String>,
    #[serde(default)]
    pub(crate) groups: Option<Vec<DataConditionGroupDto>>,
    #[serde(default)]
    pub(crate) rules: Option<Vec<Vec<DataConditionRuleDto>>>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RevisionOnlyQuery {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateFolderRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) name: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenameFolderRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConditionMutationResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) condition: Option<DataConditionDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) folder: Option<String>,
    pub(crate) data_condition_folders: Vec<String>,
    pub(crate) data_condition_groups: Vec<ShanhaibiConditionGroupDto>,
    pub(crate) data_conditions: Vec<DataConditionDto>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvaluateConditionRequest {
    #[serde(default)]
    pub(crate) condition_id: Option<String>,
    #[serde(default)]
    pub(crate) condition: Option<DataConditionDto>,
    #[serde(default)]
    pub(crate) rows: Vec<Map<String, Value>>,
    #[serde(default)]
    pub(crate) current_source_id: Option<String>,
    #[serde(default)]
    pub(crate) param_overrides: HashMap<String, Value>,
    #[serde(default)]
    pub(crate) source_tables: HashMap<String, Vec<Map<String, Value>>>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleEvalDetail {
    pub(crate) rule_id: String,
    pub(crate) matched: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupEvalDetail {
    pub(crate) group_id: String,
    pub(crate) matched: bool,
    pub(crate) rule_results: Vec<RuleEvalDetail>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvaluateConditionResponse {
    pub(crate) ok: bool,
    pub(crate) condition_id: String,
    pub(crate) matched: bool,
    pub(crate) matched_row_indices: Vec<usize>,
    pub(crate) group_results: Vec<GroupEvalDetail>,
}

// ---------------------------------------------------------------------------
// Board & Component State DTOs
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StateItemDto {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) builtin: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StateConfigDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) show_advanced: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) follow_board_state_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) auto_switch_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) condition_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) use_current_condition_field: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) field_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) condition_operator: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) field_value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) locked: Option<bool>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShanhaibiStateView {
    pub(crate) uid: String,
    pub(crate) name: String,
    pub(crate) follow_board_states: Vec<String>,
    pub(crate) follow_data_condition_states: Vec<String>,
    pub(crate) use_current_data_condition_field: bool,
    pub(crate) data_condition_func: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) data_condition_value: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GetStatesQuery {
    #[serde(default)]
    pub(crate) board_id: Option<String>,
    #[serde(default)]
    pub(crate) layer_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LayerStatesSummaryDto {
    pub(crate) board_id: String,
    pub(crate) layer_id: String,
    pub(crate) layer_name: String,
    pub(crate) active_state_id: String,
    pub(crate) states: Vec<StateItemDto>,
    pub(crate) state_configs: HashMap<String, StateConfigDto>,
    pub(crate) shanhaibi_states: Vec<ShanhaibiStateView>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GetStatesResponse {
    pub(crate) ok: bool,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) board_states: Vec<StateItemDto>,
    pub(crate) board_state_configs: HashMap<String, StateConfigDto>,
    pub(crate) board_state_overrides: Value,
    pub(crate) shanhaibi_board_states: Vec<ShanhaibiStateView>,
    pub(crate) component_states: Vec<LayerStatesSummaryDto>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StateScope {
    Board,
    Component,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommitStatesRequest {
    pub(crate) scope: StateScope,
    #[serde(default)]
    pub(crate) board_id: Option<String>,
    #[serde(default)]
    pub(crate) layer_id: Option<String>,
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    pub(crate) states: Vec<StateItemDto>,
    #[serde(default)]
    pub(crate) active_state_id: Option<String>,
    #[serde(default)]
    pub(crate) state_configs: HashMap<String, StateConfigDto>,
    #[serde(default)]
    pub(crate) board_state_overrides: Option<Map<String, Value>>,
    #[serde(default)]
    pub(crate) copied_from_by_new_id: HashMap<String, String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommitStatesResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    pub(crate) scope: StateScope,
    pub(crate) active_state_id: String,
    pub(crate) states: Vec<StateItemDto>,
    pub(crate) state_configs: HashMap<String, StateConfigDto>,
    pub(crate) shanhaibi_states: Vec<ShanhaibiStateView>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolveStatesRequest {
    #[serde(default)]
    pub(crate) board_id: Option<String>,
    #[serde(default)]
    pub(crate) layer_id: Option<String>,
    #[serde(default)]
    pub(crate) board_state_id: Option<String>,
    #[serde(default)]
    pub(crate) manual_layer_state_id: Option<String>,
    #[serde(default)]
    pub(crate) rows: Vec<Map<String, Value>>,
    #[serde(default)]
    pub(crate) param_overrides: HashMap<String, Value>,
    #[serde(default)]
    pub(crate) source_tables: HashMap<String, Vec<Map<String, Value>>>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolveStatesResponse {
    pub(crate) ok: bool,
    pub(crate) board_state_id: String,
    pub(crate) effective_state_id: String,
    pub(crate) matched_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) matched_condition_id: Option<String>,
}

// ---------------------------------------------------------------------------
// Normalization, Validation & ShanHaiBi Projections
// ---------------------------------------------------------------------------

pub(crate) fn validate_safe_text(
    value: &str,
    max_chars: usize,
    err_msg: &'static str,
) -> Result<String, ApiError> {
    let trimmed = value.trim();
    if trimmed.chars().count() > max_chars || trimmed.chars().any(char::is_control) {
        return Err(ApiError::Invalid(err_msg));
    }
    Ok(trimmed.to_owned())
}

fn validate_safe_field_name(field: &str) -> Result<String, ApiError> {
    let trimmed = validate_safe_text(field, MAX_FIELD_CHARS, "条件字段名称格式无效或超出长度上限")?;
    for segment in trimmed.split('.') {
        if matches!(segment, "__proto__" | "constructor" | "prototype") {
            return Err(ApiError::Invalid("条件字段包含不安全的属性路径"));
        }
    }
    Ok(trimmed)
}

fn canonical_operator(raw: &str) -> &'static str {
    match raw.trim() {
        "" => "",
        "=" | "eq" => "eq",
        "!=" | "neq" | "ne" => "neq",
        ">" | "gt" => "gt",
        ">=" | "gte" => "gte",
        "<" | "lt" => "lt",
        "<=" | "lte" => "lte",
        "⊃" | "contains" => "contains",
        "!⊃" | "notContains" | "not_contains" => "notContains",
        "∅" | "empty" => "empty",
        "!∅" | "notEmpty" | "not_empty" => "notEmpty",
        _ => "",
    }
}

fn shanhaibi_operator_symbol(op: &str) -> &'static str {
    match canonical_operator(op) {
        "eq" => "=",
        "neq" => "!=",
        "gt" => ">",
        "gte" => ">=",
        "lt" => "<",
        "lte" => "<=",
        "contains" => "⊃",
        "notContains" => "!⊃",
        "empty" => "∅",
        "notEmpty" => "!∅",
        _ => "",
    }
}

fn canonical_selector(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "first" => "first",
        "last" => "last",
        "any" | "" => "any",
        "all" | "every" => "all",
        "index" => "index",
        "each" => "each",
        _ => "any",
    }
}

fn canonical_special_field(field: &str) -> &str {
    match field.trim() {
        "<行号>" | "row" => "$row",
        "<倒数行号>" | "reverse-row" => "$reverse-row",
        "<数据条数>" | "count" => "$count",
        other => other,
    }
}

fn normalize_rule(
    raw: DataConditionRuleDto,
    fallback_idx: usize,
) -> Result<DataConditionRuleDto, ApiError> {
    let id = if raw.id.trim().is_empty() {
        format!("rule_{}_{}", Uuid::new_v4().simple(), fallback_idx)
    } else {
        validate_safe_text(&raw.id, MAX_FIELD_CHARS, "条件规则 ID 无效")?
    };
    let source_id = validate_safe_text(&raw.source_id, MAX_FIELD_CHARS, "数据源标识格式无效")?;
    let field_clean = validate_safe_field_name(&raw.field)?;
    let field = canonical_special_field(&field_clean).to_owned();
    let selector = canonical_selector(&raw.selector).to_owned();
    let operator = canonical_operator(&raw.operator).to_owned();
    let value = if raw.value.chars().count() > MAX_VALUE_CHARS {
        return Err(ApiError::Invalid("条件值超出长度上限"));
    } else {
        raw.value
    };
    // Preserve non-positive indices (e.g. `index: 0`) so out-of-bounds index rules evaluate to
    // `matched: false` matching frontend `sanitizeOutOfBoundsIndexForVendor` (`DEF-DATA-19`).
    let index = raw.index.map(|i| i.clamp(-1_000_000, 1_000_000));

    Ok(DataConditionRuleDto {
        id,
        source_id,
        selector,
        index,
        field,
        operator,
        value,
    })
}

fn normalize_condition(
    mut raw: DataConditionDto,
    fallback_index: usize,
    group_uid_to_name: &HashMap<String, String>,
) -> Result<DataConditionDto, ApiError> {
    let id = if raw.id.trim().is_empty() {
        format!("cond_{}", Uuid::new_v4().simple())
    } else {
        validate_safe_text(&raw.id, MAX_FIELD_CHARS, "数据条件 ID 无效")?
    };

    let name = validate_safe_text(&raw.name, MAX_NAME_CHARS, "数据条件名称格式无效")?;
    let name = if name.is_empty() {
        format!("条件{}", fallback_index + 1)
    } else {
        name
    };

    let folder_from_group_id = raw
        .group_id
        .as_deref()
        .and_then(|gid| group_uid_to_name.get(gid))
        .cloned()
        .unwrap_or_default();
    let raw_folder = if raw.folder.trim().is_empty() {
        folder_from_group_id
    } else {
        raw.folder
    };
    let folder = validate_safe_text(&raw_folder, MAX_NAME_CHARS, "数据条件分组名称格式无效")?;

    // Support both editor-native `groups` and ShanHaiBi v4.7.14 2D `rules`.
    let raw_groups: Vec<DataConditionGroupDto> = if !raw.groups.is_empty() {
        raw.groups
    } else if let Some(matrix) = raw.rules.take() {
        matrix
            .into_iter()
            .enumerate()
            .map(|(gi, row_rules)| DataConditionGroupDto {
                id: format!("grp_{}_{}", id, gi + 1),
                rules: row_rules,
            })
            .collect()
    } else if !raw.field.trim().is_empty() {
        vec![DataConditionGroupDto {
            id: format!("grp_{id}"),
            rules: vec![DataConditionRuleDto {
                id: format!("rule_{id}"),
                source_id: "$current".to_owned(),
                selector: "any".to_owned(),
                index: Some(1),
                field: raw.field.clone(),
                operator: raw.operator.clone(),
                value: raw.value.clone(),
            }],
        }]
    } else {
        Vec::new()
    };

    if raw_groups.len() > MAX_GROUPS_PER_CONDITION {
        return Err(ApiError::Invalid("单个数据条件的分组数量超出上限 (30)"));
    }

    let mut groups = Vec::with_capacity(raw_groups.len());
    for (gi, grp) in raw_groups.into_iter().enumerate() {
        if grp.rules.len() > MAX_RULES_PER_GROUP {
            return Err(ApiError::Invalid("单个条件组内规则数量超出上限 (30)"));
        }
        let grp_id = if grp.id.trim().is_empty() {
            format!("grp_{}_{}", Uuid::new_v4().simple(), gi + 1)
        } else {
            validate_safe_text(&grp.id, MAX_FIELD_CHARS, "条件分组 ID 无效")?
        };
        let mut rules = Vec::with_capacity(grp.rules.len());
        for (ri, rule) in grp.rules.into_iter().enumerate() {
            rules.push(normalize_rule(rule, ri + 1)?);
        }
        groups.push(DataConditionGroupDto { id: grp_id, rules });
    }

    let (summary_field, summary_op, summary_val) = groups
        .first()
        .and_then(|g| g.rules.first())
        .map(|first| {
            let op = match first.operator.as_str() {
                "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" => first.operator.clone(),
                _ => "eq".to_owned(),
            };
            (first.field.clone(), op, first.value.clone())
        })
        .unwrap_or_else(|| (String::new(), "eq".to_owned(), String::new()));

    Ok(DataConditionDto {
        id,
        name,
        folder,
        group_id: None,
        field: summary_field,
        operator: summary_op,
        value: summary_val,
        groups,
        rules: None,
    })
}

fn stable_folder_uid(folder_name: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in folder_name.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("grp_{hash:012x}")
}

fn build_shanhaibi_condition_groups(folders: &[String]) -> Vec<ShanhaibiConditionGroupDto> {
    folders
        .iter()
        .map(|name| ShanhaibiConditionGroupDto {
            uid: stable_folder_uid(name),
            name: name.clone(),
        })
        .collect()
}

fn build_shanhaibi_conditions_view(
    conditions: &[DataConditionDto],
    folder_name_to_uid: &HashMap<String, String>,
) -> Vec<ShanhaibiConditionView> {
    conditions
        .iter()
        .map(|cond| {
            let group_id = if cond.folder.is_empty() {
                None
            } else {
                folder_name_to_uid
                    .get(&cond.folder)
                    .cloned()
                    .or_else(|| Some(stable_folder_uid(&cond.folder)))
            };
            let rules = cond
                .groups
                .iter()
                .map(|grp| {
                    grp.rules
                        .iter()
                        .map(|r| ShanhaibiConditionRuleView {
                            source_id: r.source_id.clone(),
                            field: r.field.clone(),
                            selector: r.selector.clone(),
                            index: r.index,
                            func: shanhaibi_operator_symbol(&r.operator).to_owned(),
                            args: r.value.clone(),
                        })
                        .collect()
                })
                .collect();
            ShanhaibiConditionView {
                uid: cond.id.clone(),
                name: cond.name.clone(),
                group_id,
                rules,
            }
        })
        .collect()
}

fn build_shanhaibi_states_view(
    states: &[StateItemDto],
    configs: &HashMap<String, StateConfigDto>,
) -> Vec<ShanhaibiStateView> {
    states
        .iter()
        .map(|st| {
            let cfg = configs.get(&st.id);
            let uid = if st.id == "default" || st.builtin {
                String::new()
            } else {
                st.id.clone()
            };
            let follow_board_states = cfg
                .and_then(|c| c.follow_board_state_id.as_deref())
                .filter(|s| !s.is_empty())
                .map(|s| {
                    vec![if s == "default" {
                        String::new()
                    } else {
                        s.to_owned()
                    }]
                })
                .unwrap_or_default();
            let follow_data_condition_states = cfg
                .and_then(|c| c.condition_id.as_deref())
                .filter(|s| !s.is_empty())
                .map(|s| vec![s.to_owned()])
                .unwrap_or_default();
            let use_current = cfg
                .and_then(|c| c.use_current_condition_field)
                .unwrap_or(false);
            let func = cfg
                .and_then(|c| c.condition_operator.as_deref())
                .map(shanhaibi_operator_symbol)
                .filter(|s| !s.is_empty())
                .unwrap_or("=")
                .to_owned();
            let val = cfg
                .and_then(|c| c.field_value.clone())
                .filter(|v| !v.is_empty());
            ShanhaibiStateView {
                uid,
                name: st.name.clone(),
                follow_board_states,
                follow_data_condition_states,
                use_current_data_condition_field: use_current,
                data_condition_func: func,
                data_condition_value: val,
            }
        })
        .collect()
}

fn next_unique_prefixed_name<'a>(existing: impl Iterator<Item = &'a str>, prefix: &str) -> String {
    let used: HashSet<&str> = existing.map(str::trim).collect();
    let mut n = 1_usize;
    loop {
        let candidate = format!("{prefix}{n}");
        if !used.contains(candidate.as_str()) {
            return candidate;
        }
        n += 1;
    }
}

fn normalize_folders_list(
    raw_folders: Option<&[String]>,
    raw_groups: Option<&[ShanhaibiConditionGroupDto]>,
    conditions: &[DataConditionDto],
) -> Result<(Vec<String>, HashMap<String, String>), ApiError> {
    let mut seen = HashSet::new();
    let mut folders = Vec::new();
    let mut uid_to_name = HashMap::new();

    if let Some(groups) = raw_groups {
        for g in groups {
            let name = validate_safe_text(&g.name, MAX_NAME_CHARS, "条件分组名称格式无效")?;
            if !name.is_empty() {
                uid_to_name.insert(g.uid.clone(), name.clone());
                if seen.insert(name.clone()) {
                    folders.push(name);
                }
            }
        }
    }

    if let Some(list) = raw_folders {
        for raw in list {
            let name = validate_safe_text(raw, MAX_NAME_CHARS, "条件分组名称格式无效")?;
            if !name.is_empty() && seen.insert(name.clone()) {
                folders.push(name);
            }
        }
    }

    for cond in conditions {
        let f = cond.folder.trim();
        if !f.is_empty() && seen.insert(f.to_owned()) {
            folders.push(f.to_owned());
        }
    }

    if folders.len() > MAX_FOLDERS {
        return Err(ApiError::Invalid("数据条件分组数量超出上限 (100)"));
    }

    Ok((folders, uid_to_name))
}

// ---------------------------------------------------------------------------
// Reading & Writing Runtime Home Scene (`runtime[0]`)
// ---------------------------------------------------------------------------

pub(crate) fn ensure_home_scene_obj(runtimes: &mut Vec<Value>) -> &mut Map<String, Value> {
    if runtimes.is_empty() {
        let mut obj = Map::new();
        obj.insert("view".to_owned(), Value::String("board".to_owned()));
        obj.insert("cuboids".to_owned(), Value::Array(Vec::new()));
        runtimes.push(Value::Object(obj));
    }
    if !runtimes[0].is_object() {
        let mut obj = Map::new();
        obj.insert("view".to_owned(), Value::String("board".to_owned()));
        obj.insert("cuboids".to_owned(), Value::Array(Vec::new()));
        runtimes[0] = Value::Object(obj);
    }
    runtimes[0]
        .as_object_mut()
        .expect("home scene ensured to be JSON object")
}

pub(crate) fn ensure_project_settings_obj(
    home: &mut Map<String, Value>,
) -> &mut Map<String, Value> {
    let entry = home
        .entry("projectSettings".to_owned())
        .or_insert_with(|| Value::Object(Map::new()));
    if !entry.is_object() {
        *entry = Value::Object(Map::new());
    }
    entry
        .as_object_mut()
        .expect("projectSettings ensured to be JSON object")
}

pub(crate) fn read_conditions_from_home(home: &Map<String, Value>) -> Vec<DataConditionDto> {
    let raw = home.get("dataConditions").or_else(|| {
        home.get("projectSettings")
            .and_then(|ps| ps.get("dataConditions"))
    });
    let Some(Value::Array(arr)) = raw else {
        return Vec::new();
    };
    let empty_map = HashMap::new();
    arr.iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let dto: DataConditionDto = serde_json::from_value(item.clone()).ok()?;
            normalize_condition(dto, idx, &empty_map).ok()
        })
        .collect()
}

pub(crate) fn read_folders_from_home(
    home: &Map<String, Value>,
    conditions: &[DataConditionDto],
) -> Vec<String> {
    let raw = home
        .get("projectSettings")
        .and_then(|ps| ps.get("dataConditionFolders"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect::<Vec<_>>()
        });
    normalize_folders_list(raw.as_deref(), None, conditions)
        .map(|(folders, _)| folders)
        .unwrap_or_default()
}

fn read_params_from_home(home: &Map<String, Value>) -> Vec<ProjectParamDto> {
    let mut params = Vec::new();
    if let Some(arr) = home
        .get("projectSettings")
        .and_then(|ps| ps.get("params"))
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Ok(p) = serde_json::from_value::<ProjectParamDto>(item.clone())
                && !p.key.trim().is_empty()
            {
                params.push(p);
            }
        }
    }
    params
}

fn parse_csv_rows_basic(raw: &str) -> Vec<Map<String, Value>> {
    let mut lines = raw.lines().filter(|line| !line.trim().is_empty());
    let Some(header_line) = lines.next() else {
        return Vec::new();
    };
    let headers: Vec<String> = header_line
        .split(',')
        .map(|s| s.trim().trim_matches('"').to_owned())
        .collect();
    if headers.is_empty() {
        return Vec::new();
    }
    let mut rows = Vec::new();
    for line in lines {
        let cells: Vec<&str> = line.split(',').collect();
        let mut row = Map::new();
        for (idx, col) in headers.iter().enumerate() {
            let cell = cells
                .get(idx)
                .copied()
                .unwrap_or("")
                .trim()
                .trim_matches('"');
            let val = if let Ok(n) = cell.parse::<i64>() {
                Value::Number(serde_json::Number::from(n))
            } else if let Ok(f) = cell.parse::<f64>()
                && f.is_finite()
            {
                serde_json::Number::from_f64(f)
                    .map(Value::Number)
                    .unwrap_or_else(|| Value::String(cell.to_owned()))
            } else {
                Value::String(cell.to_owned())
            };
            row.insert(col.clone(), val);
        }
        rows.push(row);
    }
    rows
}

fn extract_rows_from_payload(payload: &Value) -> Vec<Map<String, Value>> {
    match payload {
        Value::Array(arr) => arr
            .iter()
            .filter_map(|item| item.as_object().cloned())
            .collect(),
        Value::Object(map) => {
            for key in ["rows", "data", "items", "list", "records"] {
                if let Some(Value::Array(arr)) = map.get(key) {
                    return arr
                        .iter()
                        .filter_map(|item| item.as_object().cloned())
                        .collect();
                }
            }
            vec![map.clone()]
        }
        _ => Vec::new(),
    }
}

fn collect_columns(rows: &[Map<String, Value>], explicit_cols: Option<&[Value]>) -> Vec<String> {
    if let Some(cols) = explicit_cols {
        let out: Vec<String> = cols
            .iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .filter(|s| !s.is_empty())
            .collect();
        if !out.is_empty() {
            return out;
        }
    }
    let mut seen = HashSet::new();
    let mut cols = Vec::new();
    for row in rows.iter().take(64) {
        for key in row.keys() {
            if seen.insert(key.clone()) {
                cols.push(key.clone());
            }
        }
    }
    cols
}

type SourceTablesMap = HashMap<String, Vec<Map<String, Value>>>;

fn extract_project_data_sources(
    home: &Map<String, Value>,
) -> (Vec<DataSourceTableSummaryDto>, SourceTablesMap) {
    let mut summaries = Vec::new();
    let mut tables_map: HashMap<String, Vec<Map<String, Value>>> = HashMap::new();

    let raw = home.get("dataSources").or_else(|| {
        home.get("projectSettings")
            .and_then(|ps| ps.get("dataSources"))
    });
    let Some(Value::Array(sources)) = raw else {
        return (summaries, tables_map);
    };

    for ds in sources {
        let Some(ds_obj) = ds.as_object() else {
            continue;
        };
        let ds_id = ds_obj
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        if ds_id.is_empty() {
            continue;
        }
        let ds_name = ds_obj
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&ds_id)
            .to_owned();

        let mut added_primary = false;
        if let Some(Value::Array(tbls)) = ds_obj.get("tables")
            && !tbls.is_empty()
        {
            for tbl in tbls {
                let Some(tbl_obj) = tbl.as_object() else {
                    continue;
                };
                let tbl_id = tbl_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("default")
                    .to_owned();
                let tbl_name = tbl_obj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(&ds_name)
                    .to_owned();
                let rows = tbl_obj
                    .get("rows")
                    .map(extract_rows_from_payload)
                    .unwrap_or_default();
                let columns = collect_columns(
                    &rows,
                    tbl_obj
                        .get("columns")
                        .and_then(Value::as_array)
                        .map(Vec::as_slice),
                );
                summaries.push(DataSourceTableSummaryDto {
                    source_id: ds_id.clone(),
                    source_name: ds_name.clone(),
                    table_id: tbl_id.clone(),
                    table_name: tbl_name,
                    columns,
                    row_count: rows.len(),
                });
                if !added_primary {
                    tables_map.insert(ds_id.clone(), rows.clone());
                    added_primary = true;
                }
                tables_map.insert(format!("{ds_id}:{tbl_id}"), rows);
            }
        }

        if !added_primary {
            let rows = if let Some(cached) = ds_obj.get("config").and_then(|c| c.get("cachedData"))
            {
                extract_rows_from_payload(cached)
            } else if let Some(sample) = ds_obj.get("sampleJson").and_then(Value::as_str) {
                let trimmed = sample.trim();
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    extract_rows_from_payload(&parsed)
                } else {
                    parse_csv_rows_basic(trimmed)
                }
            } else {
                Vec::new()
            };
            let columns = collect_columns(&rows, None);
            summaries.push(DataSourceTableSummaryDto {
                source_id: ds_id.clone(),
                source_name: ds_name.clone(),
                table_id: "default".to_owned(),
                table_name: ds_name,
                columns,
                row_count: rows.len(),
            });
            tables_map.insert(format!("{ds_id}:default"), rows.clone());
            tables_map.insert(ds_id, rows);
        }
    }

    (summaries, tables_map)
}

pub(crate) fn write_conditions_to_home(
    home: &mut Map<String, Value>,
    conditions: &[DataConditionDto],
    folders: &[String],
) -> Result<(), ApiError> {
    let conds_val = serde_json::to_value(conditions)?;
    let folders_val = serde_json::to_value(folders)?;

    if conditions.is_empty() {
        home.remove("dataConditions");
    } else {
        home.insert("dataConditions".to_owned(), conds_val.clone());
    }

    let settings = ensure_project_settings_obj(home);
    if conditions.is_empty() {
        settings.remove("dataConditions");
    } else {
        settings.insert("dataConditions".to_owned(), conds_val);
    }
    if folders.is_empty() {
        settings.remove("dataConditionFolders");
    } else {
        settings.insert("dataConditionFolders".to_owned(), folders_val);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Server-Side Condition Evaluation & State Resolution Engine (Pure Rust)
// ---------------------------------------------------------------------------

fn value_is_empty(val: Option<&Value>) -> bool {
    match val {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        _ => false,
    }
}

fn value_to_string(val: &Value) -> String {
    match val {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn value_to_f64(val: &Value) -> Option<f64> {
    match val {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                t.parse::<f64>().ok().filter(|v| v.is_finite())
            }
        }
        _ => None,
    }
}

pub(crate) fn match_operator(actual: Option<&Value>, operator: &str, expected: &str) -> bool {
    let op = canonical_operator(operator);
    if op.is_empty() {
        return false;
    }
    let is_empty = value_is_empty(actual);
    if op == "empty" {
        return is_empty;
    }
    if op == "notEmpty" {
        return !is_empty;
    }
    let Some(val) = actual else {
        return false;
    };
    if is_empty {
        return false;
    }

    let text = value_to_string(val);
    match op {
        "eq" => text == expected,
        "neq" => text != expected,
        "contains" => text.contains(expected),
        "notContains" => !text.contains(expected),
        "gt" | "gte" | "lt" | "lte" => {
            let cmp = if !expected.is_empty()
                && let (Some(a), Some(b)) = (
                    value_to_f64(val),
                    expected
                        .trim()
                        .parse::<f64>()
                        .ok()
                        .filter(|v| v.is_finite()),
                ) {
                a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal)
            } else {
                text.as_str().cmp(expected)
            };
            match op {
                "gt" => cmp.is_gt(),
                "gte" => cmp.is_ge(),
                "lt" => cmp.is_lt(),
                "lte" => cmp.is_le(),
                _ => false,
            }
        }
        _ => false,
    }
}

fn lookup_nested_value<'a>(row: &'a Map<String, Value>, path: &str) -> Option<&'a Value> {
    if let Some(direct) = row.get(path) {
        return Some(direct);
    }
    let mut segments = path.split('.');
    let first = segments.next()?;
    let mut current = row.get(first)?;
    for seg in segments {
        current = current.as_object()?.get(seg)?;
    }
    Some(current)
}

fn resolve_row_field_value(
    row: &Map<String, Value>,
    field: &str,
    row_idx: usize,
    total_rows: usize,
) -> Option<Value> {
    match canonical_special_field(field) {
        "$row" => Some(Value::Number(serde_json::Number::from(
            (row_idx + 1) as u64,
        ))),
        "$reverse-row" => Some(Value::Number(serde_json::Number::from(
            total_rows.saturating_sub(row_idx) as u64,
        ))),
        "$count" => Some(Value::Number(serde_json::Number::from(total_rows as u64))),
        regular => lookup_nested_value(row, regular).cloned(),
    }
}

pub(crate) struct ConditionEvalContext<'a> {
    pub(crate) current_rows: &'a [Map<String, Value>],
    pub(crate) current_source_id: Option<&'a str>,
    pub(crate) source_tables: &'a HashMap<String, Vec<Map<String, Value>>>,
    pub(crate) project_params: &'a HashMap<String, Value>,
}

fn evaluate_single_rule_for_row(
    rule: &DataConditionRuleDto,
    ctx: &ConditionEvalContext<'_>,
    row_opt: Option<(&Map<String, Value>, usize)>,
) -> bool {
    let field = canonical_special_field(&rule.field);
    if field.is_empty() || canonical_operator(&rule.operator).is_empty() {
        return false;
    }

    let src_id = if rule.source_id.trim().is_empty() {
        "$current"
    } else {
        rule.source_id.trim()
    };

    if src_id == "builtin:project-params" {
        let param_val = ctx.project_params.get(field);
        return match_operator(param_val, &rule.operator, &rule.value);
    }

    let is_current = src_id == "$current" || ctx.current_source_id == Some(src_id);
    let rows: &[Map<String, Value>] = if is_current {
        ctx.current_rows
    } else {
        ctx.source_tables
            .get(src_id)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    };

    if rows.is_empty() {
        return false;
    }

    let selector = canonical_selector(&rule.selector);
    if selector == "each" && is_current {
        return match row_opt {
            Some((row, idx)) => {
                let actual = resolve_row_field_value(row, field, idx, rows.len());
                match_operator(actual.as_ref(), &rule.operator, &rule.value)
            }
            None => false,
        };
    }

    let test_row = |row: &Map<String, Value>, idx: usize| {
        let actual = resolve_row_field_value(row, field, idx, rows.len());
        match_operator(actual.as_ref(), &rule.operator, &rule.value)
    };

    match selector {
        "first" => rows.first().is_some_and(|r| test_row(r, 0)),
        "last" => rows
            .last()
            .is_some_and(|r| test_row(r, rows.len().saturating_sub(1))),
        "index" => {
            let Some(idx_1based) = rule.index.filter(|&i| i >= 1) else {
                return false;
            };
            let idx = (idx_1based - 1) as usize;
            rows.get(idx).is_some_and(|r| test_row(r, idx))
        }
        "all" => rows.iter().enumerate().all(|(i, r)| test_row(r, i)),
        _ => rows.iter().enumerate().any(|(i, r)| test_row(r, i)),
    }
}

pub(crate) fn evaluate_condition_dto(
    condition: &DataConditionDto,
    ctx: &ConditionEvalContext<'_>,
) -> EvaluateConditionResponse {
    let non_empty_groups: Vec<&DataConditionGroupDto> = condition
        .groups
        .iter()
        .filter(|g| !g.rules.is_empty())
        .collect();

    if non_empty_groups.is_empty() {
        return EvaluateConditionResponse {
            ok: true,
            condition_id: condition.id.clone(),
            matched: false,
            matched_row_indices: Vec::new(),
            group_results: Vec::new(),
        };
    }

    let mut matched_row_indices = Vec::new();
    for (row_idx, row) in ctx.current_rows.iter().enumerate() {
        let row_matches = non_empty_groups.iter().any(|grp| {
            grp.rules
                .iter()
                .all(|rule| evaluate_single_rule_for_row(rule, ctx, Some((row, row_idx))))
        });
        if row_matches {
            matched_row_indices.push(row_idx);
        }
    }

    let mut group_results = Vec::with_capacity(non_empty_groups.len());
    let mut overall_matched = !matched_row_indices.is_empty();

    for grp in &non_empty_groups {
        let mut rule_results = Vec::with_capacity(grp.rules.len());
        let grp_matched_any_row = if ctx.current_rows.is_empty() {
            let mut all_ok = true;
            for rule in &grp.rules {
                let ok = evaluate_single_rule_for_row(rule, ctx, None);
                if !ok {
                    all_ok = false;
                }
                rule_results.push(RuleEvalDetail {
                    rule_id: rule.id.clone(),
                    matched: ok,
                });
            }
            all_ok
        } else {
            // Check per-rule summary and group match across current rows.
            for rule in &grp.rules {
                let rule_ok = ctx
                    .current_rows
                    .iter()
                    .enumerate()
                    .any(|(i, r)| evaluate_single_rule_for_row(rule, ctx, Some((r, i))));
                rule_results.push(RuleEvalDetail {
                    rule_id: rule.id.clone(),
                    matched: rule_ok,
                });
            }
            ctx.current_rows.iter().enumerate().any(|(i, r)| {
                grp.rules
                    .iter()
                    .all(|rule| evaluate_single_rule_for_row(rule, ctx, Some((r, i))))
            })
        };

        if grp_matched_any_row {
            overall_matched = true;
        }
        group_results.push(GroupEvalDetail {
            group_id: grp.id.clone(),
            matched: grp_matched_any_row,
            rule_results,
        });
    }

    EvaluateConditionResponse {
        ok: true,
        condition_id: condition.id.clone(),
        matched: overall_matched,
        matched_row_indices,
        group_results,
    }
}

fn evaluate_state_auto_switch(
    states: &[StateItemDto],
    configs: &HashMap<String, StateConfigDto>,
    conditions: &[DataConditionDto],
    ctx: &ConditionEvalContext<'_>,
) -> Option<(String, &'static str, Option<String>)> {
    for st in states {
        if st.id == "default" || st.builtin {
            continue;
        }
        let Some(cfg) = configs.get(&st.id) else {
            continue;
        };
        let use_field = cfg.use_current_condition_field.unwrap_or(false)
            || cfg.auto_switch_mode.as_deref() == Some("data-field");

        if use_field {
            if let Some(field_name) = cfg
                .field_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let op = cfg
                    .condition_operator
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("eq");
                let expected = cfg.field_value.as_deref().unwrap_or("");
                let matched = ctx.current_rows.iter().enumerate().any(|(idx, row)| {
                    let actual =
                        resolve_row_field_value(row, field_name, idx, ctx.current_rows.len());
                    match_operator(actual.as_ref(), op, expected)
                });
                if matched {
                    return Some((st.id.clone(), "data-field", None));
                }
            }
        } else if let Some(cond_id) = cfg
            .condition_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            && let Some(cond) = conditions.iter().find(|c| c.id == cond_id)
        {
            let res = evaluate_condition_dto(cond, ctx);
            if res.matched {
                return Some((st.id.clone(), "data-condition", Some(cond_id.to_owned())));
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// State Read / Write Helpers
// ---------------------------------------------------------------------------

fn default_states_list() -> Vec<StateItemDto> {
    vec![StateItemDto {
        id: "default".to_owned(),
        name: "默认状态".to_owned(),
        builtin: true,
    }]
}

fn normalize_states_list(raw: Vec<StateItemDto>) -> Result<Vec<StateItemDto>, ApiError> {
    if raw.len() > MAX_STATES {
        return Err(ApiError::Invalid("状态数量超出上限 (100)"));
    }
    let mut out = Vec::with_capacity(raw.len().max(1));
    let mut seen_ids = HashSet::new();
    let mut seen_names = HashSet::new();
    let mut has_default = false;

    for st in raw {
        let id = validate_safe_text(&st.id, MAX_FIELD_CHARS, "状态 ID 无效")?;
        if id.is_empty() {
            return Err(ApiError::Invalid("状态 ID 不能为空"));
        }
        let name = validate_safe_text(&st.name, MAX_NAME_CHARS, "状态名称格式无效")?;
        if name.is_empty() {
            return Err(ApiError::Invalid("状态名称不能为空"));
        }
        if !seen_ids.insert(id.clone()) {
            return Err(ApiError::Invalid("状态 ID 存在重复"));
        }
        if !seen_names.insert(name.clone()) {
            return Err(ApiError::InvalidDetail(format!(
                "状态名称「{name}」重复，请修改"
            )));
        }
        let builtin = id == "default" || st.builtin;
        if id == "default" {
            has_default = true;
        }
        out.push(StateItemDto { id, name, builtin });
    }

    if !has_default {
        out.insert(
            0,
            StateItemDto {
                id: "default".to_owned(),
                name: "默认状态".to_owned(),
                builtin: true,
            },
        );
    }
    Ok(out)
}

fn read_board_states(home: &Map<String, Value>) -> Vec<StateItemDto> {
    let raw = home
        .get("states")
        .or_else(|| home.get("projectSettings").and_then(|ps| ps.get("states")));
    let Some(Value::Array(arr)) = raw else {
        return default_states_list();
    };
    let parsed: Vec<StateItemDto> = arr
        .iter()
        .filter_map(|v| serde_json::from_value::<StateItemDto>(v.clone()).ok())
        .collect();
    if parsed.is_empty() {
        default_states_list()
    } else {
        normalize_states_list(parsed).unwrap_or_else(|_| default_states_list())
    }
}

fn read_state_configs_map(val: Option<&Value>) -> HashMap<String, StateConfigDto> {
    val.and_then(Value::as_object)
        .map(|obj| {
            obj.iter()
                .filter_map(|(k, v)| {
                    serde_json::from_value::<StateConfigDto>(v.clone())
                        .ok()
                        .map(|cfg| (k.clone(), cfg))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn read_layer_states_summary(
    board_id: &str,
    layer: &Map<String, Value>,
) -> Option<LayerStatesSummaryDto> {
    let layer_id = layer.get("id").and_then(Value::as_str)?.to_owned();
    let layer_name = layer
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&layer_id)
        .to_owned();

    let bag = layer
        .get("chart")
        .and_then(|c| c.get("data"))
        .and_then(Value::as_object)
        .or_else(|| layer.get("widgetConfig").and_then(Value::as_object));

    let raw_states = bag
        .and_then(|b| b.get("componentStates"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value::<StateItemDto>(v.clone()).ok())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let states = if raw_states.is_empty() {
        default_states_list()
    } else {
        normalize_states_list(raw_states).unwrap_or_else(|_| default_states_list())
    };

    let active_state_id = bag
        .and_then(|b| b.get("activeComponentStateId"))
        .and_then(Value::as_str)
        .filter(|id| states.iter().any(|s| s.id == *id))
        .unwrap_or("default")
        .to_owned();

    let state_configs = read_state_configs_map(bag.and_then(|b| b.get("stateConfigs")));
    let shanhaibi_states = build_shanhaibi_states_view(&states, &state_configs);

    Some(LayerStatesSummaryDto {
        board_id: board_id.to_owned(),
        layer_id,
        layer_name,
        active_state_id,
        states,
        state_configs,
        shanhaibi_states,
    })
}

fn prune_and_clone_overrides(
    overrides: &mut Map<String, Value>,
    valid_ids: &HashSet<String>,
    copied_from_by_new_id: &HashMap<String, String>,
) {
    for (new_id, src_id) in copied_from_by_new_id {
        if valid_ids.contains(new_id)
            && !overrides.contains_key(new_id)
            && let Some(src_val) = overrides.get(src_id).cloned()
        {
            overrides.insert(new_id.clone(), src_val);
        }
    }
    overrides.retain(|k, _| valid_ids.contains(k));
}

fn find_layer_mut<'a>(
    boards_meta: &[scene::DtpjBoardMeta],
    runtimes: &'a mut [Value],
    board_id: Option<&str>,
    layer_id: &str,
) -> Option<&'a mut Map<String, Value>> {
    for (idx, rt) in runtimes.iter_mut().enumerate() {
        if let Some(target_bid) = board_id
            && boards_meta.get(idx).is_some_and(|m| m.id != target_bid)
        {
            continue;
        }
        let Some(scene_obj) = rt.as_object_mut() else {
            continue;
        };
        if let Some(Value::Array(cuboids)) = scene_obj.get_mut("cuboids") {
            for layer in cuboids {
                if let Some(layer_obj) = layer.as_object_mut()
                    && layer_obj.get("id").and_then(Value::as_str) == Some(layer_id)
                {
                    return Some(layer_obj);
                }
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Axum HTTP Route Handlers
// ---------------------------------------------------------------------------

/// `GET /api/projects/{id}/data-conditions`
pub(crate) async fn list_conditions(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(query): Query<ListConditionsQuery>,
) -> Result<Json<ConditionsPayloadResponse>, ApiError> {
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);

    let all_conditions = read_conditions_from_home(home);
    let folders = read_folders_from_home(home, &all_conditions);
    let params = read_params_from_home(home);
    let (data_source_tables, _) = extract_project_data_sources(home);

    let kw = query
        .keyword
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let folder_filter = query
        .folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let filtered: Vec<DataConditionDto> = all_conditions
        .into_iter()
        .filter(|cond| {
            if let Some(target_folder) = folder_filter
                && cond.folder != target_folder
            {
                return false;
            }
            if kw.is_empty() {
                return true;
            }
            cond.name.to_ascii_lowercase().contains(&kw)
                || cond.folder.to_ascii_lowercase().contains(&kw)
        })
        .collect();

    let groups = build_shanhaibi_condition_groups(&folders);
    let folder_name_to_uid: HashMap<String, String> = groups
        .iter()
        .map(|g| (g.name.clone(), g.uid.clone()))
        .collect();
    let shanhaibi_conditions = build_shanhaibi_conditions_view(&filtered, &folder_name_to_uid);

    Ok(Json(ConditionsPayloadResponse {
        ok: true,
        message: None,
        project_id: canonical_id,
        draft_revision,
        data_condition_folders: folders,
        data_condition_groups: groups,
        data_conditions: filtered,
        shanhaibi_conditions,
        project_params: params,
        data_source_tables,
    }))
}

/// `PUT /api/projects/{id}/data-conditions`
pub(crate) async fn replace_conditions(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<ReplaceConditionsRequest>,
) -> Result<Json<ConditionsPayloadResponse>, ApiError> {
    if req.data_conditions.len() > MAX_CONDITIONS {
        return Err(ApiError::Invalid("项目数据条件数量超出上限 (200)"));
    }

    let (_, uid_to_name) = normalize_folders_list(
        req.data_condition_folders.as_deref(),
        req.data_condition_groups.as_deref(),
        &[],
    )?;

    let mut normalized = Vec::with_capacity(req.data_conditions.len());
    for (idx, cond) in req.data_conditions.into_iter().enumerate() {
        normalized.push(normalize_condition(cond, idx, &uid_to_name)?);
    }

    let (folders, _) = normalize_folders_list(
        req.data_condition_folders.as_deref(),
        req.data_condition_groups.as_deref(),
        &normalized,
    )?;

    let normalized_clone = normalized.clone();
    let folders_clone = folders.clone();
    let (canonical_id, next_rev, (params, data_source_tables)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                write_conditions_to_home(home, &normalized_clone, &folders_clone)?;
                let params = read_params_from_home(home);
                let (tables, _) = extract_project_data_sources(home);
                Ok((params, tables))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    let folder_name_to_uid: HashMap<String, String> = groups
        .iter()
        .map(|g| (g.name.clone(), g.uid.clone()))
        .collect();
    let shanhaibi_conditions = build_shanhaibi_conditions_view(&normalized, &folder_name_to_uid);

    Ok(Json(ConditionsPayloadResponse {
        ok: true,
        message: Some("保存成功".to_owned()),
        project_id: canonical_id,
        draft_revision: Some(next_rev),
        data_condition_folders: folders,
        data_condition_groups: groups,
        data_conditions: normalized,
        shanhaibi_conditions,
        project_params: params,
        data_source_tables,
    }))
}

/// `POST /api/projects/{id}/data-conditions`
pub(crate) async fn create_condition(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<CreateConditionRequest>,
) -> Result<(StatusCode, Json<ConditionMutationResponse>), ApiError> {
    let (canonical_id, next_rev, (created, conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut conditions = read_conditions_from_home(home);
                if conditions.len() >= MAX_CONDITIONS {
                    return Err(ApiError::Invalid("项目数据条件数量超出上限 (200)"));
                }
                let mut folders = read_folders_from_home(home, &conditions);
                let uid_to_name: HashMap<String, String> = folders
                    .iter()
                    .map(|f| (stable_folder_uid(f), f.clone()))
                    .collect();

                let resolved_name =
                    match req.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        Some(n) => validate_safe_text(n, MAX_NAME_CHARS, "数据条件名称格式无效")?,
                        None => next_unique_prefixed_name(
                            conditions.iter().map(|c| c.name.as_str()),
                            "条件",
                        ),
                    };

                let raw = DataConditionDto {
                    id: req.id.unwrap_or_default(),
                    name: resolved_name,
                    folder: req.folder.unwrap_or_default(),
                    group_id: req.group_id,
                    field: String::new(),
                    operator: "eq".to_owned(),
                    value: String::new(),
                    groups: req.groups.unwrap_or_default(),
                    rules: req.rules,
                };
                let created = normalize_condition(raw, conditions.len(), &uid_to_name)?;
                if !created.folder.is_empty() && !folders.contains(&created.folder) {
                    if folders.len() >= MAX_FOLDERS {
                        return Err(ApiError::Invalid("数据条件分组数量超出上限 (100)"));
                    }
                    folders.push(created.folder.clone());
                }
                conditions.push(created.clone());
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((created, conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok((
        StatusCode::CREATED,
        Json(ConditionMutationResponse {
            ok: true,
            message: "添加条件成功".to_owned(),
            project_id: canonical_id,
            draft_revision: next_rev,
            condition: Some(created),
            folder: None,
            data_condition_folders: folders,
            data_condition_groups: groups,
            data_conditions: conditions,
        }),
    ))
}

/// `PATCH /api/projects/{id}/data-conditions/{condition_id}`
pub(crate) async fn update_condition(
    State(state): State<AppState>,
    Path((project_id, condition_id)): Path<(String, String)>,
    Json(req): Json<UpdateConditionRequest>,
) -> Result<Json<ConditionMutationResponse>, ApiError> {
    let (canonical_id, next_rev, (updated, conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut conditions = read_conditions_from_home(home);
                let mut folders = read_folders_from_home(home, &conditions);
                let idx = conditions
                    .iter()
                    .position(|c| c.id == condition_id)
                    .ok_or(ApiError::NotFound)?;

                let mut target = conditions[idx].clone();
                if let Some(name) = req.name {
                    let trimmed =
                        validate_safe_text(&name, MAX_NAME_CHARS, "数据条件名称格式无效")?;
                    if trimmed.is_empty() {
                        return Err(ApiError::Invalid("条件名称不能为空"));
                    }
                    target.name = trimmed;
                }
                if let Some(folder) = req.folder {
                    target.folder =
                        validate_safe_text(&folder, MAX_NAME_CHARS, "条件分组名称格式无效")?;
                }
                if let Some(groups) = req.groups {
                    target.groups = groups;
                    target.rules = None;
                } else if let Some(rules) = req.rules {
                    target.groups.clear();
                    target.rules = Some(rules);
                }

                let empty_map = HashMap::new();
                let normalized = normalize_condition(target, idx, &empty_map)?;
                if !normalized.folder.is_empty() && !folders.contains(&normalized.folder) {
                    folders.push(normalized.folder.clone());
                }
                conditions[idx] = normalized.clone();
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((normalized, conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok(Json(ConditionMutationResponse {
        ok: true,
        message: "保存成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        condition: Some(updated),
        folder: None,
        data_condition_folders: folders,
        data_condition_groups: groups,
        data_conditions: conditions,
    }))
}

/// `DELETE /api/projects/{id}/data-conditions/{condition_id}`
pub(crate) async fn delete_condition(
    State(state): State<AppState>,
    Path((project_id, condition_id)): Path<(String, String)>,
    Query(query): Query<RevisionOnlyQuery>,
) -> Result<Json<ConditionMutationResponse>, ApiError> {
    let (canonical_id, next_rev, (conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            query.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut conditions = read_conditions_from_home(home);
                let folders = read_folders_from_home(home, &conditions);
                let before = conditions.len();
                conditions.retain(|c| c.id != condition_id);
                if conditions.len() == before {
                    return Err(ApiError::NotFound);
                }
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok(Json(ConditionMutationResponse {
        ok: true,
        message: "删除条件成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        condition: None,
        folder: None,
        data_condition_folders: folders,
        data_condition_groups: groups,
        data_conditions: conditions,
    }))
}

/// `POST /api/projects/{id}/data-conditions/{condition_id}/duplicate`
pub(crate) async fn duplicate_condition(
    State(state): State<AppState>,
    Path((project_id, condition_id)): Path<(String, String)>,
    Query(query): Query<RevisionOnlyQuery>,
) -> Result<(StatusCode, Json<ConditionMutationResponse>), ApiError> {
    let (canonical_id, next_rev, (duplicated, conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            query.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut conditions = read_conditions_from_home(home);
                if conditions.len() >= MAX_CONDITIONS {
                    return Err(ApiError::Invalid("项目数据条件数量超出上限 (200)"));
                }
                let folders = read_folders_from_home(home, &conditions);
                let source = conditions
                    .iter()
                    .find(|c| c.id == condition_id)
                    .cloned()
                    .ok_or(ApiError::NotFound)?;

                let used_names: HashSet<String> =
                    conditions.iter().map(|c| c.name.clone()).collect();
                let base_copy = format!("{}(副本)", source.name);
                let mut copy_name = base_copy;
                let mut suffix = 2_usize;
                while used_names.contains(&copy_name) {
                    copy_name = format!("{}(副本{suffix})", source.name);
                    suffix += 1;
                }

                let mut cloned = source;
                cloned.id = format!("cond_{}", Uuid::new_v4().simple());
                cloned.name = copy_name;
                for grp in &mut cloned.groups {
                    grp.id = format!("grp_{}", Uuid::new_v4().simple());
                    for rule in &mut grp.rules {
                        rule.id = format!("rule_{}", Uuid::new_v4().simple());
                    }
                }
                conditions.push(cloned.clone());
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((cloned, conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok((
        StatusCode::CREATED,
        Json(ConditionMutationResponse {
            ok: true,
            message: "复制条件成功".to_owned(),
            project_id: canonical_id,
            draft_revision: next_rev,
            condition: Some(duplicated),
            folder: None,
            data_condition_folders: folders,
            data_condition_groups: groups,
            data_conditions: conditions,
        }),
    ))
}

/// `POST /api/projects/{id}/data-condition-folders`
pub(crate) async fn create_folder(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<CreateFolderRequest>,
) -> Result<(StatusCode, Json<ConditionMutationResponse>), ApiError> {
    let (canonical_id, next_rev, (created_folder, conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let conditions = read_conditions_from_home(home);
                let mut folders = read_folders_from_home(home, &conditions);
                if folders.len() >= MAX_FOLDERS {
                    return Err(ApiError::Invalid("数据条件分组数量超出上限 (100)"));
                }
                let folder_name = match req.name.as_deref().map(str::trim).filter(|s| !s.is_empty())
                {
                    Some(n) => validate_safe_text(n, MAX_NAME_CHARS, "条件分组名称格式无效")?,
                    None => next_unique_prefixed_name(folders.iter().map(String::as_str), "分组"),
                };
                if folders.contains(&folder_name) {
                    return Err(ApiError::Conflict("该条件分组名称已存在"));
                }
                folders.push(folder_name.clone());
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((folder_name, conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok((
        StatusCode::CREATED,
        Json(ConditionMutationResponse {
            ok: true,
            message: "新建分组成功".to_owned(),
            project_id: canonical_id,
            draft_revision: next_rev,
            condition: None,
            folder: Some(created_folder),
            data_condition_folders: folders,
            data_condition_groups: groups,
            data_conditions: conditions,
        }),
    ))
}

/// `PATCH /api/projects/{id}/data-condition-folders/{folder_name}`
pub(crate) async fn rename_folder(
    State(state): State<AppState>,
    Path((project_id, folder_name)): Path<(String, String)>,
    Json(req): Json<RenameFolderRequest>,
) -> Result<Json<ConditionMutationResponse>, ApiError> {
    let next_name = validate_safe_text(&req.name, MAX_NAME_CHARS, "条件分组名称格式无效")?;
    if next_name.is_empty() {
        return Err(ApiError::Invalid("条件分组名称不能为空"));
    }

    let (canonical_id, next_rev, (conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            req.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut conditions = read_conditions_from_home(home);
                let mut folders = read_folders_from_home(home, &conditions);
                let Some(pos) = folders.iter().position(|f| f == &folder_name) else {
                    return Err(ApiError::NotFound);
                };
                if next_name != folder_name && folders.contains(&next_name) {
                    return Err(ApiError::Conflict("目标分组名称已存在"));
                }
                folders[pos] = next_name.clone();
                for cond in &mut conditions {
                    if cond.folder == folder_name {
                        cond.folder = next_name.clone();
                    }
                }
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok(Json(ConditionMutationResponse {
        ok: true,
        message: "重命名分组成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        condition: None,
        folder: Some(next_name),
        data_condition_folders: folders,
        data_condition_groups: groups,
        data_conditions: conditions,
    }))
}

/// `DELETE /api/projects/{id}/data-condition-folders/{folder_name}`
pub(crate) async fn delete_folder(
    State(state): State<AppState>,
    Path((project_id, folder_name)): Path<(String, String)>,
    Query(query): Query<RevisionOnlyQuery>,
) -> Result<Json<ConditionMutationResponse>, ApiError> {
    let (canonical_id, next_rev, (conditions, folders)) =
        projects::update_project_dtpj_runtime_atomic(
            &state,
            &project_id,
            query.expected_revision.as_deref(),
            |_boards, runtimes| {
                let home = ensure_home_scene_obj(runtimes);
                let mut conditions = read_conditions_from_home(home);
                let mut folders = read_folders_from_home(home, &conditions);
                let before = folders.len();
                folders.retain(|f| f != &folder_name);
                if folders.len() == before {
                    return Err(ApiError::NotFound);
                }
                // 1:1 ShanHaiBi behavior: deleting a folder ungroups its member conditions.
                for cond in &mut conditions {
                    if cond.folder == folder_name {
                        cond.folder.clear();
                    }
                }
                write_conditions_to_home(home, &conditions, &folders)?;
                Ok((conditions, folders))
            },
        )
        .await?;

    let groups = build_shanhaibi_condition_groups(&folders);
    Ok(Json(ConditionMutationResponse {
        ok: true,
        message: "删除分组成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        condition: None,
        folder: None,
        data_condition_folders: folders,
        data_condition_groups: groups,
        data_conditions: conditions,
    }))
}

/// `POST /api/projects/{id}/data-conditions/evaluate`
pub(crate) async fn evaluate_condition(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<EvaluateConditionRequest>,
) -> Result<Json<EvaluateConditionResponse>, ApiError> {
    let (_, dtpj_bytes, _) = projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);

    let saved_conditions = read_conditions_from_home(home);
    let target_condition = if let Some(ad_hoc) = req.condition {
        normalize_condition(ad_hoc, 0, &HashMap::new())?
    } else if let Some(cid) = req
        .condition_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        saved_conditions
            .into_iter()
            .find(|c| c.id == cid)
            .ok_or(ApiError::NotFound)?
    } else {
        return Err(ApiError::Invalid("请提供 conditionId 或 condition 定义"));
    };

    let (_, mut source_tables) = extract_project_data_sources(home);
    for (src_key, override_rows) in req.source_tables {
        source_tables.insert(src_key, override_rows);
    }

    let mut project_params: HashMap<String, Value> = read_params_from_home(home)
        .into_iter()
        .map(|p| (p.key, Value::String(p.value)))
        .collect();
    for (k, v) in req.param_overrides {
        project_params.insert(k, v);
    }

    let ctx = ConditionEvalContext {
        current_rows: &req.rows,
        current_source_id: req.current_source_id.as_deref(),
        source_tables: &source_tables,
        project_params: &project_params,
    };

    Ok(Json(evaluate_condition_dto(&target_condition, &ctx)))
}

/// `GET /api/projects/{id}/states`
pub(crate) async fn get_states(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(query): Query<GetStatesQuery>,
) -> Result<Json<GetStatesResponse>, ApiError> {
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (boards_meta, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);

    let board_states = read_board_states(home);
    let board_state_configs = read_state_configs_map(
        home.get("projectSettings")
            .and_then(|ps| ps.get("stateConfigs")),
    );
    let board_state_overrides = home
        .get("projectSettings")
        .and_then(|ps| ps.get("boardStateOverrides"))
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let shanhaibi_board_states = build_shanhaibi_states_view(&board_states, &board_state_configs);

    let mut component_states = Vec::new();
    for (idx, rt) in runtimes.iter().enumerate() {
        let Some(meta) = boards_meta.get(idx) else {
            continue;
        };
        if let Some(ref bid) = query.board_id
            && meta.id != *bid
        {
            continue;
        }
        let Some(cuboids) = rt.get("cuboids").and_then(Value::as_array) else {
            continue;
        };
        for layer in cuboids {
            let Some(layer_obj) = layer.as_object() else {
                continue;
            };
            if let Some(ref lid) = query.layer_id
                && layer_obj.get("id").and_then(Value::as_str) != Some(lid.as_str())
            {
                continue;
            }
            if let Some(summary) = read_layer_states_summary(&meta.id, layer_obj) {
                component_states.push(summary);
            }
        }
    }

    Ok(Json(GetStatesResponse {
        ok: true,
        project_id: canonical_id,
        draft_revision,
        board_states,
        board_state_configs,
        board_state_overrides,
        shanhaibi_board_states,
        component_states,
    }))
}

/// `PUT /api/projects/{id}/states`
pub(crate) async fn commit_states(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<CommitStatesRequest>,
) -> Result<Json<CommitStatesResponse>, ApiError> {
    let normalized_states = normalize_states_list(req.states)?;
    let valid_ids: HashSet<String> = normalized_states.iter().map(|s| s.id.clone()).collect();

    let pruned_configs: HashMap<String, StateConfigDto> = req
        .state_configs
        .into_iter()
        .filter(|(k, _)| valid_ids.contains(k))
        .collect();

    let active_state_id = req
        .active_state_id
        .as_deref()
        .filter(|id| valid_ids.contains(*id))
        .unwrap_or("default")
        .to_owned();

    let scope = req.scope;
    let states_clone = normalized_states.clone();
    let configs_clone = pruned_configs.clone();
    let active_clone = active_state_id.clone();

    let (canonical_id, next_rev, ()) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        move |boards_meta, runtimes| match scope {
            StateScope::Board => {
                let home = ensure_home_scene_obj(runtimes);
                let states_val = serde_json::to_value(&states_clone)?;
                let configs_val = serde_json::to_value(&configs_clone)?;

                home.insert("states".to_owned(), states_val.clone());
                let settings = ensure_project_settings_obj(home);
                settings.insert("states".to_owned(), states_val);
                settings.insert("stateConfigs".to_owned(), configs_val);

                let overrides_entry = settings
                    .entry("boardStateOverrides".to_owned())
                    .or_insert_with(|| Value::Object(Map::new()));
                if let Some(incoming_ov) = req.board_state_overrides {
                    *overrides_entry = Value::Object(incoming_ov);
                }
                if let Some(ov_map) = overrides_entry.as_object_mut() {
                    prune_and_clone_overrides(ov_map, &valid_ids, &req.copied_from_by_new_id);
                }
                Ok(())
            }
            StateScope::Component => {
                let target_layer_id = req
                    .layer_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or(ApiError::Invalid("组件状态更新缺少 layerId"))?;
                let layer_obj = find_layer_mut(
                    boards_meta,
                    runtimes,
                    req.board_id.as_deref(),
                    target_layer_id,
                )
                .ok_or(ApiError::NotFound)?;

                let states_val = serde_json::to_value(&states_clone)?;
                let configs_val = serde_json::to_value(&configs_clone)?;

                // Mirror `buildLayerComponentStatesCommitPatch` semantics:
                // chart layers store metadata in `chart.data`, non-chart layers in `widgetConfig`.
                let is_chart = layer_obj
                    .get("chart")
                    .and_then(|c| c.get("data"))
                    .is_some_and(Value::is_object);

                let target_bag = if is_chart {
                    layer_obj
                        .get_mut("chart")
                        .and_then(Value::as_object_mut)
                        .and_then(|c| c.get_mut("data"))
                        .and_then(Value::as_object_mut)
                        .expect("chart.data checked to be object")
                } else {
                    let entry = layer_obj
                        .entry("widgetConfig".to_owned())
                        .or_insert_with(|| Value::Object(Map::new()));
                    if !entry.is_object() {
                        *entry = Value::Object(Map::new());
                    }
                    entry
                        .as_object_mut()
                        .expect("widgetConfig ensured to be object")
                };

                target_bag.insert("componentStates".to_owned(), states_val);
                target_bag.insert(
                    "activeComponentStateId".to_owned(),
                    Value::String(active_clone),
                );
                target_bag.insert("stateConfigs".to_owned(), configs_val);

                if let Some(ov_map) = layer_obj
                    .get_mut("stateOverrides")
                    .and_then(Value::as_object_mut)
                {
                    prune_and_clone_overrides(ov_map, &valid_ids, &req.copied_from_by_new_id);
                }
                Ok(())
            }
        },
    )
    .await?;

    let shanhaibi_states = build_shanhaibi_states_view(&normalized_states, &pruned_configs);
    Ok(Json(CommitStatesResponse {
        ok: true,
        message: "保存成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        scope,
        active_state_id,
        states: normalized_states,
        state_configs: pruned_configs,
        shanhaibi_states,
    }))
}

/// `POST /api/projects/{id}/states/resolve`
pub(crate) async fn resolve_states(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<ResolveStatesRequest>,
) -> Result<Json<ResolveStatesResponse>, ApiError> {
    let (_, dtpj_bytes, _) = projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (boards_meta, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);

    let conditions = read_conditions_from_home(home);
    let board_states = read_board_states(home);
    let board_configs = read_state_configs_map(
        home.get("projectSettings")
            .and_then(|ps| ps.get("stateConfigs")),
    );
    let (_, mut source_tables) = extract_project_data_sources(home);
    for (src_key, override_rows) in req.source_tables {
        source_tables.insert(src_key, override_rows);
    }
    let mut project_params: HashMap<String, Value> = read_params_from_home(home)
        .into_iter()
        .map(|p| (p.key, Value::String(p.value)))
        .collect();
    for (k, v) in req.param_overrides {
        project_params.insert(k, v);
    }

    let ctx = ConditionEvalContext {
        current_rows: &req.rows,
        current_source_id: None,
        source_tables: &source_tables,
        project_params: &project_params,
    };

    // 1. Resolve board state
    let (resolved_board_state_id, board_matched_by, board_matched_cond) = if let Some(explicit) =
        req.board_state_id
            .as_deref()
            .filter(|id| !id.is_empty() && *id != "default")
    {
        (explicit.to_owned(), "manual", None)
    } else if let Some((st_id, by, cond_id)) =
        evaluate_state_auto_switch(&board_states, &board_configs, &conditions, &ctx)
    {
        (st_id, by, cond_id)
    } else {
        (
            req.board_state_id.unwrap_or_else(|| "default".to_owned()),
            "default",
            None,
        )
    };

    // If no layerId requested, return board-level resolution directly.
    let Some(target_layer_id) = req
        .layer_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(Json(ResolveStatesResponse {
            ok: true,
            board_state_id: resolved_board_state_id.clone(),
            effective_state_id: resolved_board_state_id,
            matched_by: board_matched_by.to_owned(),
            matched_condition_id: board_matched_cond,
        }));
    };

    // 2. Locate layer and apply full ShanHaiBi component state priority:
    //    manualLayerStateId > data-condition / data-field > followBoardStateId > active/default
    let mut found_summary: Option<LayerStatesSummaryDto> = None;
    for (idx, rt) in runtimes.iter().enumerate() {
        if let Some(ref bid) = req.board_id
            && boards_meta.get(idx).is_some_and(|m| m.id != *bid)
        {
            continue;
        }
        if let Some(cuboids) = rt.get("cuboids").and_then(Value::as_array) {
            for layer in cuboids {
                if let Some(layer_obj) = layer.as_object()
                    && layer_obj.get("id").and_then(Value::as_str) == Some(target_layer_id)
                {
                    let bid = boards_meta.get(idx).map(|m| m.id.as_str()).unwrap_or("");
                    found_summary = read_layer_states_summary(bid, layer_obj);
                    break;
                }
            }
        }
        if found_summary.is_some() {
            break;
        }
    }

    let summary = found_summary.ok_or(ApiError::NotFound)?;

    if let Some(manual) = req
        .manual_layer_state_id
        .as_deref()
        .filter(|id| summary.states.iter().any(|s| s.id == *id))
    {
        return Ok(Json(ResolveStatesResponse {
            ok: true,
            board_state_id: resolved_board_state_id,
            effective_state_id: manual.to_owned(),
            matched_by: "manual".to_owned(),
            matched_condition_id: None,
        }));
    }

    if let Some((st_id, by, cond_id)) =
        evaluate_state_auto_switch(&summary.states, &summary.state_configs, &conditions, &ctx)
    {
        return Ok(Json(ResolveStatesResponse {
            ok: true,
            board_state_id: resolved_board_state_id,
            effective_state_id: st_id,
            matched_by: by.to_owned(),
            matched_condition_id: cond_id,
        }));
    }

    if let Some(follow_state) = summary.states.iter().find(|s| {
        s.id != "default"
            && summary
                .state_configs
                .get(&s.id)
                .and_then(|c| c.follow_board_state_id.as_deref())
                == Some(resolved_board_state_id.as_str())
    }) {
        return Ok(Json(ResolveStatesResponse {
            ok: true,
            board_state_id: resolved_board_state_id,
            effective_state_id: follow_state.id.clone(),
            matched_by: "follow-board".to_owned(),
            matched_condition_id: None,
        }));
    }

    Ok(Json(ResolveStatesResponse {
        ok: true,
        board_state_id: resolved_board_state_id,
        effective_state_id: summary.active_state_id,
        matched_by: "initial".to_owned(),
        matched_condition_id: None,
    }))
}

// ---------------------------------------------------------------------------
// Project Parameters (`项目参数` — kkzp9pm4ifpwxyr2), Interactions (`交互设置`),
// and Behavior Script Files (`代码` — create-behavior-file / read-behavior-file)
// ---------------------------------------------------------------------------

const MAX_PARAMS: usize = 200;
const MAX_INTERACTIONS: usize = 200;
const MAX_BEHAVIOR_FILES: usize = 100;
const MAX_BEHAVIOR_CONTENT_BYTES: usize = 256 * 1024;
const DEFAULT_LUA_BEHAVIOR_TEMPLATE: &str = r#"-- @lang: lua54
-- 标准 Lua 5.4 跨端沙箱脚本（Web: Wasmoon Web Worker | Native: mlua Lua 5.4）
function on_init(ctx)
  twin.log("Lua 5.4 脚本已初始化: " .. tostring(ctx.script_id), "info")
end

function on_tick(snapshot, ctx)
  local target = ctx.target_node_id
  if not target then return end
  local temp = snapshot.telemetry[target]["temperature"]
  if type(temp) == "number" and temp > 80 then
    twin.switch_state(target, "alarm")
  end
end
"#;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectParamsResponse {
    pub(crate) ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) params: Vec<ProjectParamDto>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceParamsRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) params: Vec<ProjectParamDto>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GetInteractionsQuery {
    #[serde(default)]
    pub(crate) board_id: Option<String>,
    #[serde(default)]
    pub(crate) layer_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LayerInteractionsSummaryDto {
    pub(crate) board_id: String,
    pub(crate) layer_id: String,
    pub(crate) layer_name: String,
    pub(crate) interactions: Vec<Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectInteractionsResponse {
    pub(crate) ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) board_interactions: Vec<Value>,
    pub(crate) component_interactions: Vec<LayerInteractionsSummaryDto>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommitInteractionsRequest {
    pub(crate) scope: StateScope,
    #[serde(default)]
    pub(crate) board_id: Option<String>,
    #[serde(default)]
    pub(crate) layer_id: Option<String>,
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) interactions: Vec<Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommitInteractionsResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    pub(crate) scope: StateScope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) layer_id: Option<String>,
    pub(crate) interactions: Vec<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BehaviorFileDto {
    pub(crate) relative_path: String,
    pub(crate) content: String,
    #[serde(default)]
    pub(crate) updated_at_ms: u64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateBehaviorFileRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    #[serde(default)]
    pub(crate) relative_path: Option<String>,
    #[serde(default)]
    pub(crate) content: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpsertBehaviorFileRequest {
    #[serde(default)]
    pub(crate) expected_revision: Option<String>,
    pub(crate) content: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BehaviorFilesListResponse {
    pub(crate) ok: bool,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) files: Vec<BehaviorFileDto>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BehaviorFileResponse {
    pub(crate) ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    pub(crate) project_id: String,
    pub(crate) draft_revision: Option<String>,
    pub(crate) file: BehaviorFileDto,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeleteBehaviorFileResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) project_id: String,
    pub(crate) draft_revision: String,
    pub(crate) relative_path: String,
}

fn normalize_params_list(raw: Vec<ProjectParamDto>) -> Result<Vec<ProjectParamDto>, ApiError> {
    if raw.len() > MAX_PARAMS {
        return Err(ApiError::Invalid("项目参数数量超出上限 (200)"));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(raw.len());
    for param in raw {
        let key = validate_safe_field_name(&param.key)?;
        if key.is_empty() {
            return Err(ApiError::Invalid("项目参数名称不能为空"));
        }
        if !seen.insert(key.clone()) {
            return Err(ApiError::InvalidDetail(format!(
                "项目参数「{key}」重复，请修改"
            )));
        }
        if param.value.chars().count() > MAX_VALUE_CHARS * 4 {
            return Err(ApiError::Invalid("项目参数值超出长度上限"));
        }
        let param_type = param
            .param_type
            .as_deref()
            .map(str::trim)
            .filter(|s| matches!(*s, "string" | "number" | "boolean"))
            .map(str::to_owned);
        out.push(ProjectParamDto {
            key,
            value: param.value,
            param_type,
            locked: param.locked,
        });
    }
    Ok(out)
}

fn write_params_to_home(
    home: &mut Map<String, Value>,
    params: &[ProjectParamDto],
) -> Result<(), ApiError> {
    let settings = ensure_project_settings_obj(home);
    if params.is_empty() {
        settings.remove("params");
        settings.remove("projectParams");
    } else {
        settings.insert("params".to_owned(), serde_json::to_value(params)?);
        let flat_map: Map<String, Value> = params
            .iter()
            .map(|p| (p.key.clone(), Value::String(p.value.clone())))
            .collect();
        settings.insert("projectParams".to_owned(), Value::Object(flat_map));
    }
    Ok(())
}

fn normalize_behavior_path(raw: &str) -> Result<String, ApiError> {
    let cleaned = raw.trim().replace('\\', "/");
    let stripped = cleaned.trim_start_matches('/');
    if stripped.is_empty()
        || stripped.len() > 160
        || stripped.chars().any(char::is_control)
        || stripped.contains("..")
    {
        return Err(ApiError::Invalid("脚本路径格式无效"));
    }
    for segment in stripped.split('/') {
        let trimmed_seg = segment.trim();
        if trimmed_seg.is_empty()
            || segment != trimmed_seg
            || trimmed_seg == "."
            || trimmed_seg == ".."
            || matches!(trimmed_seg, "__proto__" | "constructor" | "prototype")
        {
            return Err(ApiError::Invalid("脚本路径包含非法目录段"));
        }
    }
    let lower = stripped.to_ascii_lowercase();
    let ext = ".lua";
    if !lower.ends_with(ext) {
        return Err(ApiError::Invalid("行为脚本仅支持 .lua 文件"));
    }
    let file_name = stripped.rsplit('/').next().unwrap_or(stripped);
    let stem = &file_name[..file_name.len().saturating_sub(ext.len())];
    if stem.trim().is_empty() {
        return Err(ApiError::Invalid("脚本路径格式无效"));
    }
    Ok(stripped.to_owned())
}

fn default_behavior_template_for_path(_relative_path: &str) -> &'static str {
    DEFAULT_LUA_BEHAVIOR_TEMPLATE
}

fn now_unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn read_behavior_files_from_home(home: &Map<String, Value>) -> Vec<BehaviorFileDto> {
    let Some(arr) = home
        .get("projectSettings")
        .and_then(|ps| ps.get("behaviorFiles"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|v| serde_json::from_value::<BehaviorFileDto>(v.clone()).ok())
        .collect()
}

fn write_behavior_files_to_home(
    home: &mut Map<String, Value>,
    files: &[BehaviorFileDto],
) -> Result<(), ApiError> {
    let settings = ensure_project_settings_obj(home);
    if files.is_empty() {
        settings.remove("behaviorFiles");
    } else {
        settings.insert("behaviorFiles".to_owned(), serde_json::to_value(files)?);
    }
    Ok(())
}

/// `GET /api/projects/{id}/params`
pub(crate) async fn get_params(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
) -> Result<Json<ProjectParamsResponse>, ApiError> {
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);
    let params = read_params_from_home(home);
    Ok(Json(ProjectParamsResponse {
        ok: true,
        message: None,
        project_id: canonical_id,
        draft_revision,
        params,
    }))
}

/// `PUT /api/projects/{id}/params`
pub(crate) async fn replace_params(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<ReplaceParamsRequest>,
) -> Result<Json<ProjectParamsResponse>, ApiError> {
    let normalized = normalize_params_list(req.params)?;
    let cloned = normalized.clone();
    let (canonical_id, next_rev, ()) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            write_params_to_home(home, &cloned)
        },
    )
    .await?;

    Ok(Json(ProjectParamsResponse {
        ok: true,
        message: Some("保存成功".to_owned()),
        project_id: canonical_id,
        draft_revision: Some(next_rev),
        params: normalized,
    }))
}

/// `GET /api/projects/{id}/interactions`
pub(crate) async fn get_interactions(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(query): Query<GetInteractionsQuery>,
) -> Result<Json<ProjectInteractionsResponse>, ApiError> {
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (boards_meta, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);

    let board_interactions = home
        .get("interactions")
        .or_else(|| {
            home.get("projectSettings")
                .and_then(|ps| ps.get("interactions"))
        })
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut component_interactions = Vec::new();
    for (idx, rt) in runtimes.iter().enumerate() {
        let Some(meta) = boards_meta.get(idx) else {
            continue;
        };
        if let Some(ref bid) = query.board_id
            && meta.id != *bid
        {
            continue;
        }
        let Some(cuboids) = rt.get("cuboids").and_then(Value::as_array) else {
            continue;
        };
        for layer in cuboids {
            let Some(layer_obj) = layer.as_object() else {
                continue;
            };
            let Some(lid) = layer_obj.get("id").and_then(Value::as_str) else {
                continue;
            };
            if let Some(ref target_lid) = query.layer_id
                && lid != target_lid
            {
                continue;
            }
            let lname = layer_obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(lid)
                .to_owned();
            let rules = layer_obj
                .get("interactions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            component_interactions.push(LayerInteractionsSummaryDto {
                board_id: meta.id.clone(),
                layer_id: lid.to_owned(),
                layer_name: lname,
                interactions: rules,
            });
        }
    }

    Ok(Json(ProjectInteractionsResponse {
        ok: true,
        message: None,
        project_id: canonical_id,
        draft_revision,
        board_interactions,
        component_interactions,
    }))
}

/// `PUT /api/projects/{id}/interactions`
pub(crate) async fn commit_interactions(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<CommitInteractionsRequest>,
) -> Result<Json<CommitInteractionsResponse>, ApiError> {
    if req.interactions.len() > MAX_INTERACTIONS {
        return Err(ApiError::Invalid("交互规则数量超出上限 (200)"));
    }
    if !req.interactions.iter().all(Value::is_object) {
        return Err(ApiError::Invalid("交互规则项必须是对象"));
    }

    let scope = req.scope;
    let layer_id_out = req.layer_id.clone();
    let rules_clone = req.interactions.clone();

    let (canonical_id, next_rev, ()) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        move |boards_meta, runtimes| match scope {
            StateScope::Board => {
                let home = ensure_home_scene_obj(runtimes);
                let val = Value::Array(rules_clone);
                if val.as_array().is_some_and(Vec::is_empty) {
                    home.remove("interactions");
                    ensure_project_settings_obj(home).remove("interactions");
                } else {
                    home.insert("interactions".to_owned(), val.clone());
                    ensure_project_settings_obj(home).insert("interactions".to_owned(), val);
                }
                Ok(())
            }
            StateScope::Component => {
                let target_layer_id = req
                    .layer_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or(ApiError::Invalid("组件交互更新缺少 layerId"))?;
                let layer_obj = find_layer_mut(
                    boards_meta,
                    runtimes,
                    req.board_id.as_deref(),
                    target_layer_id,
                )
                .ok_or(ApiError::NotFound)?;
                layer_obj.insert("interactions".to_owned(), Value::Array(rules_clone));
                Ok(())
            }
        },
    )
    .await?;

    Ok(Json(CommitInteractionsResponse {
        ok: true,
        message: "保存成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        scope,
        layer_id: layer_id_out,
        interactions: req.interactions,
    }))
}

/// `GET /api/projects/{id}/behavior-files`
pub(crate) async fn list_behavior_files(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
) -> Result<Json<BehaviorFilesListResponse>, ApiError> {
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);
    let files = read_behavior_files_from_home(home);
    Ok(Json(BehaviorFilesListResponse {
        ok: true,
        project_id: canonical_id,
        draft_revision,
        files,
    }))
}

/// `POST /api/projects/{id}/behavior-files`
pub(crate) async fn create_behavior_file(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Json(req): Json<CreateBehaviorFileRequest>,
) -> Result<(StatusCode, Json<BehaviorFileResponse>), ApiError> {
    if let Some(ref content) = req.content
        && content.len() > MAX_BEHAVIOR_CONTENT_BYTES
    {
        return Err(ApiError::Invalid("行为脚本内容超出大小上限 (256 KiB)"));
    }

    let req_content = req.content;
    let (canonical_id, next_rev, created) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            let mut files = read_behavior_files_from_home(home);
            if files.len() >= MAX_BEHAVIOR_FILES {
                return Err(ApiError::Invalid("项目行为脚本文件数量超出上限 (100)"));
            }
            let relative_path = match req
                .relative_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(p) => normalize_behavior_path(p)?,
                None => {
                    let used: HashSet<&str> =
                        files.iter().map(|f| f.relative_path.as_str()).collect();
                    let mut n = 1_usize;
                    let mut candidate = "code/sample.lua".to_owned();
                    while used.contains(candidate.as_str()) {
                        n += 1;
                        candidate = format!("code/sample{n}.lua");
                    }
                    candidate
                }
            };
            if files.iter().any(|f| f.relative_path == relative_path) {
                return Err(ApiError::Conflict("同名行为脚本文件已存在"));
            }
            let content = req_content
                .unwrap_or_else(|| default_behavior_template_for_path(&relative_path).to_owned());
            let file = BehaviorFileDto {
                relative_path,
                content,
                updated_at_ms: now_unix_millis(),
            };
            files.push(file.clone());
            write_behavior_files_to_home(home, &files)?;
            Ok(file)
        },
    )
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(BehaviorFileResponse {
            ok: true,
            message: Some("创建行为脚本成功".to_owned()),
            project_id: canonical_id,
            draft_revision: Some(next_rev),
            file: created,
        }),
    ))
}

/// `GET /api/projects/{id}/behavior-files/{*relative_path}`
pub(crate) async fn read_behavior_file(
    State(state): State<AppState>,
    Path((project_id, relative_path)): Path<(String, String)>,
) -> Result<Json<BehaviorFileResponse>, ApiError> {
    let normalized_path = normalize_behavior_path(&relative_path)?;
    let (canonical_id, dtpj_bytes, draft_revision) =
        projects::load_project_dtpj_snapshot(&state, &project_id).await?;
    let (_, mut runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes)?;
    let home = ensure_home_scene_obj(&mut runtimes);
    let file = read_behavior_files_from_home(home)
        .into_iter()
        .find(|f| f.relative_path == normalized_path)
        .ok_or(ApiError::NotFound)?;

    Ok(Json(BehaviorFileResponse {
        ok: true,
        message: None,
        project_id: canonical_id,
        draft_revision,
        file,
    }))
}

/// `PUT /api/projects/{id}/behavior-files/{*relative_path}`
pub(crate) async fn upsert_behavior_file(
    State(state): State<AppState>,
    Path((project_id, relative_path)): Path<(String, String)>,
    Json(req): Json<UpsertBehaviorFileRequest>,
) -> Result<Json<BehaviorFileResponse>, ApiError> {
    let normalized_path = normalize_behavior_path(&relative_path)?;
    if req.content.len() > MAX_BEHAVIOR_CONTENT_BYTES {
        return Err(ApiError::Invalid("行为脚本内容超出大小上限 (256 KiB)"));
    }

    let (canonical_id, next_rev, saved) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        req.expected_revision.as_deref(),
        |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            let mut files = read_behavior_files_from_home(home);
            let file = BehaviorFileDto {
                relative_path: normalized_path.clone(),
                content: req.content,
                updated_at_ms: now_unix_millis(),
            };
            if let Some(existing) = files
                .iter_mut()
                .find(|f| f.relative_path == normalized_path)
            {
                *existing = file.clone();
            } else {
                if files.len() >= MAX_BEHAVIOR_FILES {
                    return Err(ApiError::Invalid("项目行为脚本文件数量超出上限 (100)"));
                }
                files.push(file.clone());
            }
            write_behavior_files_to_home(home, &files)?;
            Ok(file)
        },
    )
    .await?;

    Ok(Json(BehaviorFileResponse {
        ok: true,
        message: Some("保存成功".to_owned()),
        project_id: canonical_id,
        draft_revision: Some(next_rev),
        file: saved,
    }))
}

/// `DELETE /api/projects/{id}/behavior-files/{*relative_path}`
pub(crate) async fn delete_behavior_file(
    State(state): State<AppState>,
    Path((project_id, relative_path)): Path<(String, String)>,
    Query(query): Query<RevisionOnlyQuery>,
) -> Result<Json<DeleteBehaviorFileResponse>, ApiError> {
    let normalized_path = normalize_behavior_path(&relative_path)?;
    let (canonical_id, next_rev, ()) = projects::update_project_dtpj_runtime_atomic(
        &state,
        &project_id,
        query.expected_revision.as_deref(),
        |_boards, runtimes| {
            let home = ensure_home_scene_obj(runtimes);
            let mut files = read_behavior_files_from_home(home);
            let before = files.len();
            files.retain(|f| f.relative_path != normalized_path);
            if files.len() == before {
                return Err(ApiError::NotFound);
            }
            write_behavior_files_to_home(home, &files)?;
            Ok(())
        },
    )
    .await?;

    Ok(Json(DeleteBehaviorFileResponse {
        ok: true,
        message: "删除脚本成功".to_owned(),
        project_id: canonical_id,
        draft_revision: next_rev,
        relative_path: normalized_path,
    }))
}

// ---------------------------------------------------------------------------
// Comprehensive Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::{Map, Value, json};

    use super::{
        ConditionEvalContext, DataConditionDto, DataConditionGroupDto, DataConditionRuleDto,
        ShanhaibiConditionGroupDto, StateConfigDto, StateItemDto, build_shanhaibi_condition_groups,
        build_shanhaibi_conditions_view, build_shanhaibi_states_view, evaluate_condition_dto,
        evaluate_state_auto_switch, match_operator, normalize_condition, normalize_folders_list,
        normalize_states_list, read_conditions_from_home, read_folders_from_home,
        write_conditions_to_home,
    };
    use crate::scene;

    fn row_map(val: Value) -> Map<String, Value> {
        val.as_object().expect("row object").clone()
    }

    #[test]
    fn match_operator_covers_all_10_shanhaibi_operators() {
        let num_100 = json!(100);
        let text_alarm = json!("WARN_FIRE");
        let empty_str = json!("");

        assert!(match_operator(Some(&num_100), "eq", "100"));
        assert!(match_operator(Some(&num_100), "=", "100"));
        assert!(match_operator(Some(&num_100), "neq", "99"));
        assert!(match_operator(Some(&num_100), "!=", "99"));
        assert!(match_operator(Some(&num_100), "gt", "80"));
        assert!(!match_operator(Some(&num_100), ">", "100"));
        assert!(match_operator(Some(&num_100), "gte", "100"));
        assert!(match_operator(Some(&num_100), "lt", "101"));
        assert!(match_operator(Some(&num_100), "lte", "100"));
        assert!(match_operator(Some(&text_alarm), "contains", "FIRE"));
        assert!(match_operator(Some(&text_alarm), "⊃", "WARN"));
        assert!(match_operator(Some(&text_alarm), "notContains", "OK"));
        assert!(match_operator(Some(&text_alarm), "!⊃", "OK"));
        assert!(match_operator(Some(&empty_str), "empty", ""));
        assert!(match_operator(None, "∅", ""));
        assert!(match_operator(Some(&text_alarm), "notEmpty", ""));
        assert!(!match_operator(Some(&empty_str), "!∅", ""));
        // Unselected blank operator must never falsely match.
        assert!(!match_operator(Some(&num_100), "", "100"));
    }

    #[test]
    fn evaluate_condition_supports_or_of_and_special_tokens_selectors_and_project_params() {
        let rows = vec![
            row_map(json!({ "temp": 45, "city": "Beijing" })),
            row_map(json!({ "temp": 92, "city": "Shanghai" })),
            row_map(json!({ "temp": 60, "city": "Shenzhen" })),
        ];
        let mut params = HashMap::new();
        params.insert("threshold".to_owned(), json!("80"));
        params.insert("env".to_owned(), json!("prod"));

        let mut source_tables = HashMap::new();
        source_tables.insert("ds1:t1".to_owned(), rows.clone());

        let ctx = ConditionEvalContext {
            current_rows: &rows,
            current_source_id: None,
            source_tables: &source_tables,
            project_params: &params,
        };

        // Group 1 (AND): row 2 temp > 90 AND <数据条数> == 3 -> TRUE
        // Group 2 (OR): project param env == "staging" -> FALSE
        let cond = DataConditionDto {
            id: "c1".to_owned(),
            name: "复合告警".to_owned(),
            folder: "分组1".to_owned(),
            group_id: None,
            field: "temp".to_owned(),
            operator: "gt".to_owned(),
            value: "90".to_owned(),
            groups: vec![
                DataConditionGroupDto {
                    id: "g1".to_owned(),
                    rules: vec![
                        DataConditionRuleDto {
                            id: "r1".to_owned(),
                            source_id: "ds1:t1".to_owned(),
                            selector: "index".to_owned(),
                            index: Some(2),
                            field: "temp".to_owned(),
                            operator: "gt".to_owned(),
                            value: "90".to_owned(),
                        },
                        DataConditionRuleDto {
                            id: "r2".to_owned(),
                            source_id: "$current".to_owned(),
                            selector: "any".to_owned(),
                            index: None,
                            field: "<数据条数>".to_owned(),
                            operator: "eq".to_owned(),
                            value: "3".to_owned(),
                        },
                    ],
                },
                DataConditionGroupDto {
                    id: "g2".to_owned(),
                    rules: vec![DataConditionRuleDto {
                        id: "r3".to_owned(),
                        source_id: "builtin:project-params".to_owned(),
                        selector: "any".to_owned(),
                        index: None,
                        field: "env".to_owned(),
                        operator: "eq".to_owned(),
                        value: "staging".to_owned(),
                    }],
                },
            ],
            rules: None,
        };

        let res = evaluate_condition_dto(&cond, &ctx);
        assert!(res.matched);
        assert_eq!(res.group_results.len(), 2);
        assert!(res.group_results[0].matched);
        assert!(!res.group_results[1].matched);

        // Test <行号> with `each` selector: matches only row index 1 (1-based row 2).
        let row_cond = DataConditionDto {
            id: "c-row".to_owned(),
            name: "第二行".to_owned(),
            groups: vec![DataConditionGroupDto {
                id: "g-row".to_owned(),
                rules: vec![DataConditionRuleDto {
                    id: "r-row".to_owned(),
                    source_id: "$current".to_owned(),
                    selector: "each".to_owned(),
                    index: None,
                    field: "<行号>".to_owned(),
                    operator: "eq".to_owned(),
                    value: "2".to_owned(),
                }],
            }],
            ..Default::default()
        };
        let row_res = evaluate_condition_dto(&row_cond, &ctx);
        assert!(row_res.matched);
        assert_eq!(row_res.matched_row_indices, vec![1]);

        // Blank/0-rule condition safely evaluates to false.
        let empty_cond = DataConditionDto {
            id: "c-empty".to_owned(),
            name: "空条件".to_owned(),
            groups: Vec::new(),
            ..Default::default()
        };
        assert!(!evaluate_condition_dto(&empty_cond, &ctx).matched);
    }

    #[test]
    fn normalizes_shanhaibi_2d_rules_and_rejects_prototype_pollution() {
        let mut uid_map = HashMap::new();
        uid_map.insert("w491iumzbc6v".to_owned(), "分组1".to_owned());

        let raw: DataConditionDto = serde_json::from_value(json!({
            "uid": "47iqgocsfdba",
            "name": "条件1",
            "groupId": "w491iumzbc6v",
            "rules": [
                [{ "field": "row", "func": ">", "args": "10" }],
                [{}]
            ]
        }))
        .expect("deserialize shanhaibi condition");

        let norm = normalize_condition(raw, 0, &uid_map).expect("normalize ok");
        assert_eq!(norm.id, "47iqgocsfdba");
        assert_eq!(norm.folder, "分组1");
        assert_eq!(norm.groups.len(), 2);
        assert_eq!(norm.groups[0].rules[0].field, "$row");
        assert_eq!(norm.groups[0].rules[0].operator, "gt");
        assert_eq!(norm.groups[0].rules[0].value, "10");

        let bad = DataConditionDto {
            name: "bad".to_owned(),
            groups: vec![DataConditionGroupDto {
                id: "g1".to_owned(),
                rules: vec![DataConditionRuleDto {
                    field: "a.__proto__.polluted".to_owned(),
                    operator: "eq".to_owned(),
                    value: "1".to_owned(),
                    ..Default::default()
                }],
            }],
            ..Default::default()
        };
        assert!(normalize_condition(bad, 0, &uid_map).is_err());
    }

    #[test]
    fn dtpj_runtime_roundtrip_preserves_conditions_folders_and_shanhaibi_views() {
        let base_dtpj = scene::build_default_dtpj("proj-1", "测试项目", "rev-1");
        let cond = DataConditionDto {
            id: "cond-1".to_owned(),
            name: "高温告警".to_owned(),
            folder: "分组1".to_owned(),
            groups: vec![DataConditionGroupDto {
                id: "g1".to_owned(),
                rules: vec![DataConditionRuleDto {
                    id: "r1".to_owned(),
                    source_id: "builtin:project-params".to_owned(),
                    selector: "any".to_owned(),
                    index: None,
                    field: "threshold".to_owned(),
                    operator: "gt".to_owned(),
                    value: "80".to_owned(),
                }],
            }],
            ..Default::default()
        };
        let folders = vec!["分组1".to_owned(), "空分组2".to_owned()];

        let (rewritten, ()) =
            scene::rewrite_dtpj_runtime_json(&base_dtpj, "rev-2", |_boards, rts| {
                let home = rts[0].as_object_mut().expect("home object");
                write_conditions_to_home(home, std::slice::from_ref(&cond), &folders)
            })
            .expect("rewrite dtpj runtime");

        let (boards, runtimes) = scene::extract_dtpj_runtime_json(&rewritten).expect("extract");
        assert_eq!(boards.len(), 1);
        let home = runtimes[0].as_object().expect("home object");
        let loaded_conds = read_conditions_from_home(home);
        let loaded_folders = read_folders_from_home(home, &loaded_conds);

        assert_eq!(loaded_conds.len(), 1);
        assert_eq!(loaded_conds[0].name, "高温告警");
        assert_eq!(loaded_folders, vec!["分组1", "空分组2"]);

        let groups = build_shanhaibi_condition_groups(&loaded_folders);
        let map: HashMap<String, String> = groups
            .iter()
            .map(|g| (g.name.clone(), g.uid.clone()))
            .collect();
        let shb_views = build_shanhaibi_conditions_view(&loaded_conds, &map);
        assert_eq!(shb_views[0].rules[0][0].func, ">");
        assert_eq!(
            shb_views[0].group_id.as_deref(),
            Some(groups[0].uid.as_str())
        );

        // Verify folder deduplication with ShanHaiBi groups input.
        let (merged_folders, _) = normalize_folders_list(
            Some(&["分组1".to_owned()]),
            Some(&[ShanhaibiConditionGroupDto {
                uid: "u1".to_owned(),
                name: "分组2".to_owned(),
            }]),
            &loaded_conds,
        )
        .expect("merge folders");
        assert_eq!(merged_folders, vec!["分组2", "分组1"]);
    }

    #[test]
    fn state_normalization_and_auto_switch_priority_match_shanhaibi() {
        let states = normalize_states_list(vec![
            StateItemDto {
                id: "s-alarm".to_owned(),
                name: "告警态".to_owned(),
                builtin: false,
            },
            StateItemDto {
                id: "s-field".to_owned(),
                name: "字段态".to_owned(),
                builtin: false,
            },
        ])
        .expect("prepends default state automatically");
        assert_eq!(states[0].id, "default");
        assert!(states[0].builtin);

        let mut configs = HashMap::new();
        configs.insert(
            "s-alarm".to_owned(),
            StateConfigDto {
                show_advanced: Some(true),
                condition_id: Some("c-high".to_owned()),
                auto_switch_mode: Some("data-condition".to_owned()),
                ..Default::default()
            },
        );
        configs.insert(
            "s-field".to_owned(),
            StateConfigDto {
                show_advanced: Some(true),
                use_current_condition_field: Some(true),
                auto_switch_mode: Some("data-field".to_owned()),
                field_name: Some("status".to_owned()),
                condition_operator: Some("contains".to_owned()),
                field_value: Some("ERR".to_owned()),
                ..Default::default()
            },
        );

        let shb_states = build_shanhaibi_states_view(&states, &configs);
        assert_eq!(shb_states[0].uid, "");
        assert_eq!(shb_states[1].follow_data_condition_states, vec!["c-high"]);
        assert!(shb_states[2].use_current_data_condition_field);
        assert_eq!(shb_states[2].data_condition_func, "⊃");

        let cond = DataConditionDto {
            id: "c-high".to_owned(),
            name: "高温".to_owned(),
            groups: vec![DataConditionGroupDto {
                id: "g1".to_owned(),
                rules: vec![DataConditionRuleDto {
                    id: "r1".to_owned(),
                    source_id: "$current".to_owned(),
                    selector: "any".to_owned(),
                    field: "temp".to_owned(),
                    operator: "gt".to_owned(),
                    value: "80".to_owned(),
                    index: None,
                }],
            }],
            ..Default::default()
        };

        let empty_tables = HashMap::new();
        let empty_params = HashMap::new();
        let rows_field_only = vec![row_map(json!({ "temp": 30, "status": "FATAL_ERR" }))];
        let ctx_field = ConditionEvalContext {
            current_rows: &rows_field_only,
            current_source_id: None,
            source_tables: &empty_tables,
            project_params: &empty_params,
        };
        let matched =
            evaluate_state_auto_switch(&states, &configs, std::slice::from_ref(&cond), &ctx_field);
        assert_eq!(matched, Some(("s-field".to_owned(), "data-field", None)));

        let rows_cond = vec![row_map(json!({ "temp": 95, "status": "OK" }))];
        let ctx_cond = ConditionEvalContext {
            current_rows: &rows_cond,
            current_source_id: None,
            source_tables: &empty_tables,
            project_params: &empty_params,
        };
        let matched_cond = evaluate_state_auto_switch(&states, &configs, &[cond], &ctx_cond);
        assert_eq!(
            matched_cond,
            Some((
                "s-alarm".to_owned(),
                "data-condition",
                Some("c-high".to_owned())
            ))
        );
    }

    #[test]
    fn normalizes_params_and_validates_behavior_script_paths() {
        let params = super::normalize_params_list(vec![
            super::ProjectParamDto {
                key: "alertLevel".to_owned(),
                value: "normal".to_owned(),
                param_type: Some("string".to_owned()),
                locked: Some(false),
            },
            super::ProjectParamDto {
                key: "threshold".to_owned(),
                value: "80".to_owned(),
                param_type: Some("number".to_owned()),
                locked: Some(true),
            },
        ])
        .expect("valid params");
        assert_eq!(params.len(), 2);

        // Reject duplicate keys and prototype pollution keys.
        assert!(
            super::normalize_params_list(vec![
                super::ProjectParamDto {
                    key: "dup".to_owned(),
                    value: "1".to_owned(),
                    param_type: None,
                    locked: None,
                },
                super::ProjectParamDto {
                    key: "dup".to_owned(),
                    value: "2".to_owned(),
                    param_type: None,
                    locked: None,
                },
            ])
            .is_err()
        );
        assert!(
            super::normalize_params_list(vec![super::ProjectParamDto {
                key: "__proto__".to_owned(),
                value: "x".to_owned(),
                param_type: None,
                locked: None,
            }])
            .is_err()
        );

        assert_eq!(
            super::normalize_behavior_path("/code/pump_monitor.lua").expect("valid lua path"),
            "code/pump_monitor.lua"
        );
        assert_eq!(
            super::normalize_behavior_path(r"\code\nested\Sensor.LUA")
                .expect("valid uppercase lua path with backslashes"),
            "code/nested/Sensor.LUA"
        );
        assert_eq!(
            super::normalize_behavior_path("alarm.lua").expect("valid root-level lua path"),
            "alarm.lua"
        );
        assert!(super::normalize_behavior_path("/code/sample.js").is_err());
        assert!(super::normalize_behavior_path("/code/sample.ts").is_err());
        assert!(super::normalize_behavior_path("code/sample.mjs").is_err());
        assert!(super::normalize_behavior_path(".lua").is_err());
        assert!(super::normalize_behavior_path("code/.lua").is_err());
        assert!(super::normalize_behavior_path("code/ .lua").is_err());
        assert!(super::normalize_behavior_path("code/  /pump.lua").is_err());
        assert!(super::normalize_behavior_path("code/pump.lua/").is_err());
        assert!(super::normalize_behavior_path("../etc/passwd.lua").is_err());
        assert!(super::normalize_behavior_path("code/__proto__/x.lua").is_err());
        assert!(super::normalize_behavior_path("code/dialect.luau").is_err());
        assert!(super::normalize_behavior_path("code/evil.sh").is_err());

        let lua_tpl = super::default_behavior_template_for_path("code/pump.lua");
        assert!(lua_tpl.contains("-- @lang: lua54"));
        assert!(lua_tpl.contains("type(temp) == \"number\""));
        assert!(
            super::default_behavior_template_for_path("code/PUMP.LUA").contains("function on_tick")
        );

        // Verify .lua behavior files roundtrip cleanly through canonical DTPJ FlatBuffers snapshots.
        let base_dtpj = scene::build_default_dtpj("proj-lua", "Lua测试项目", "rev-1");
        let lua_path = super::normalize_behavior_path("/code/pump_alarm.lua").expect("lua path");
        let lua_file = super::BehaviorFileDto {
            relative_path: lua_path.clone(),
            content: super::default_behavior_template_for_path(&lua_path).to_owned(),
            updated_at_ms: 1_700_000_000_000,
        };
        let (rewritten, ()) =
            scene::rewrite_dtpj_runtime_json(&base_dtpj, "rev-2", |_boards, rts| {
                let home = rts[0].as_object_mut().expect("home object");
                super::write_behavior_files_to_home(home, std::slice::from_ref(&lua_file))
            })
            .expect("rewrite dtpj with lua behavior file");
        let (_boards, runtimes) = scene::extract_dtpj_runtime_json(&rewritten).expect("extract");
        let home = runtimes[0].as_object().expect("home object");
        let loaded_files = super::read_behavior_files_from_home(home);
        assert_eq!(loaded_files, vec![lua_file]);
        assert_eq!(
            home.get("__dtcdRuntimeStub"),
            Some(&Value::Bool(true)),
            "rewriting runtime JSON on a runtime-less DTPJ must mark the synthesized stub so DTCD layers are preserved"
        );
    }

    #[test]
    fn def_data_19_out_of_bounds_index_zero_evaluates_false_instead_of_clamping_to_row_1() {
        let raw_rule = DataConditionRuleDto {
            id: "r-idx-0".to_owned(),
            source_id: "ds-1".to_owned(),
            selector: "index".to_owned(),
            index: Some(0),
            field: "val".to_owned(),
            operator: "eq".to_owned(),
            value: "123".to_owned(),
        };
        let norm_rule = super::normalize_rule(raw_rule, 0).expect("normalize index=0 rule");
        assert_eq!(norm_rule.index, Some(0), "index=0 must not be clamped to 1");

        let cond = DataConditionDto {
            id: "cond-idx-zero".to_owned(),
            name: "越界行号0".to_owned(),
            groups: vec![DataConditionGroupDto {
                id: "g1".to_owned(),
                rules: vec![norm_rule],
            }],
            ..Default::default()
        };
        let mut row1 = Map::new();
        row1.insert("val".to_owned(), Value::from(123));
        let mut source_tables = HashMap::new();
        source_tables.insert("ds-1".to_owned(), vec![row1]);
        let params = HashMap::new();
        let ctx = ConditionEvalContext {
            current_rows: &[],
            current_source_id: None,
            source_tables: &source_tables,
            project_params: &params,
        };
        let res = super::evaluate_condition_dto(&cond, &ctx);
        assert!(
            !res.matched,
            "index=0 must evaluate matched=false even when row 1 equals 123"
        );
    }
}
