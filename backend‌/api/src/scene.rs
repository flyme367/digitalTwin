//! Pure FlatBuffers (`DTCD` & `DTPJ`) validation, binary assembly, and HTTP wire helpers.

use std::collections::{BTreeMap, HashSet};

use axum::{
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use digitaltwin_protocol::{
    DecodedCanvasDocument, decode_canvas_document, encode_canvas_document,
    has_encoded_or_literal_traversal, is_safe_builtin_uri, is_safe_http_authority,
    is_safe_raster_data_image_uri, kit_generated as kit_wire, reencode_canvas_document,
    validate_dtcd_blobs, validate_twin_scene_doc,
};
use digitaltwin_scene::{
    ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, DisplayMode,
    RenderMode, SceneView, TwinNodeKind, TwinNodePayload, TwinPropValue, ZoomMode,
};
use flatbuffers::{FlatBufferBuilder, VerifierOptions, WIPOffset};
use url::Url;
use uuid::Uuid;

use crate::{
    error::ApiError,
    published_project_generated::{
        CloudRenderQuality, DeploymentAccessMode, DeploymentSettings, DeploymentSettingsArgs,
        DeploymentSyncMode, DeploymentValidityMode, PublishedAssetRef, PublishedAssetRefArgs,
        PublishedBoard, PublishedBoardArgs, PublishedProject, PublishedProjectArgs, RuntimeField,
        RuntimeFieldArgs, RuntimeKind, RuntimeValue, RuntimeValueArgs, TextureAsset,
        TextureAssetArgs, finish_published_project_buffer, published_project_buffer_has_identifier,
        root_as_published_project_with_opts,
    },
};

pub(crate) const FLATBUFFERS_CONTENT_TYPE: &str = "application/x-flatbuffers";
pub(crate) const MAX_DTCD_BYTES: usize = 32 * 1024 * 1024;
pub(crate) const MAX_DTPJ_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const MAX_DTDF_BYTES: usize = 16 * 1024 * 1024;
const MAX_BOARDS_PER_PROJECT: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DeploymentSettingsOwned {
    pub(crate) watermark_enabled: bool,
    pub(crate) watermark_text: Option<String>,
    pub(crate) expires_at_ms: u64,
    pub(crate) oem_title: Option<String>,
    pub(crate) oem_nav_icon: Option<String>,
    pub(crate) oem_loading_logo: Option<String>,
    pub(crate) oem_login_bg: Option<String>,
    pub(crate) show_toolbar: bool,
    pub(crate) sync_mode: u8,
    pub(crate) access_mode: u8,
    pub(crate) iframe_whitelist: Vec<String>,
    pub(crate) guest_mode: bool,
    pub(crate) guest_password_required: bool,
    pub(crate) guest_password: Option<String>,
    pub(crate) mobile_scale: bool,
    pub(crate) custom_slug: Option<String>,
    pub(crate) cloud_render_enabled: bool,
    pub(crate) cloud_max_concurrency: u32,
    pub(crate) cloud_overflow_url: Option<String>,
    pub(crate) stun_turn_urls: Vec<String>,
    pub(crate) edit_locked: bool,
    pub(crate) project_code: Option<String>,
    pub(crate) validity_mode: u8,
    pub(crate) cloud_quality: u8,
    pub(crate) cloud_resolution: Option<String>,
    pub(crate) cloud_aspect: Option<String>,
}

impl Default for DeploymentSettingsOwned {
    fn default() -> Self {
        Self {
            watermark_enabled: false,
            watermark_text: None,
            expires_at_ms: 0,
            oem_title: None,
            oem_nav_icon: None,
            oem_loading_logo: None,
            oem_login_bg: None,
            show_toolbar: true,
            sync_mode: 0,
            access_mode: 0,
            iframe_whitelist: Vec::new(),
            guest_mode: false,
            guest_password_required: false,
            guest_password: None,
            mobile_scale: true,
            custom_slug: None,
            cloud_render_enabled: false,
            cloud_max_concurrency: 4,
            cloud_overflow_url: None,
            stun_turn_urls: Vec::new(),
            edit_locked: false,
            project_code: None,
            validity_mode: 0,
            cloud_quality: 0,
            cloud_resolution: None,
            cloud_aspect: None,
        }
    }
}

pub(crate) fn fb_response(bytes: Vec<u8>) -> Response {
    (
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(FLATBUFFERS_CONTENT_TYPE),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        bytes,
    )
        .into_response()
}

pub(crate) fn dtpj_verifier_options() -> VerifierOptions {
    VerifierOptions {
        max_depth: 128,
        max_tables: 262_144,
        max_apparent_size: MAX_DTPJ_BYTES,
        ..Default::default()
    }
}

pub(crate) fn dtpc_verifier_options() -> VerifierOptions {
    VerifierOptions {
        max_depth: 128,
        max_tables: 262_144,
        max_apparent_size: MAX_DTPJ_BYTES,
        ..Default::default()
    }
}

pub(crate) fn is_dtpj_buffer(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && published_project_buffer_has_identifier(bytes)
}

pub(crate) fn is_dtpc_buffer(bytes: &[u8]) -> bool {
    bytes.len() >= 8
        && crate::project_catalog_generated::project_catalog_envelope_buffer_has_identifier(bytes)
}

pub(crate) fn dtdf_verifier_options() -> VerifierOptions {
    VerifierOptions {
        max_depth: 32,
        max_tables: 65_536,
        max_apparent_size: MAX_DTDF_BYTES,
        ..Default::default()
    }
}

const MAX_ASSET_URL_BYTES: usize = 2048;
#[cfg(test)]
const MAX_RASTER_DATA_URI_BYTES: usize = 4 * 1024 * 1024;

fn starts_with_ignore_ascii_case(haystack: &str, prefix: &str) -> bool {
    haystack
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

fn has_unsafe_uri_scheme(raw: &str) -> bool {
    let compact: String = raw
        .chars()
        .filter(|c| !c.is_ascii_control() && !c.is_ascii_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    compact.starts_with("javascript:")
        || compact.starts_with("vbscript:")
        || compact.starts_with("file:")
        || compact.starts_with("data:text/")
        || compact.starts_with("data:application/javascript")
        || compact.starts_with("data:image/svg")
}

pub(crate) fn is_safe_asset_url(raw: &str) -> bool {
    if raw.is_empty()
        || raw.chars().any(char::is_control)
        || raw != raw.trim()
        || raw.contains('\\')
        || has_unsafe_uri_scheme(raw)
    {
        return false;
    }
    let trimmed = raw;
    if starts_with_ignore_ascii_case(trimmed, "data:image/") {
        return is_safe_raster_data_image_uri(trimmed);
    }
    if trimmed.len() > MAX_ASSET_URL_BYTES {
        return false;
    }
    if starts_with_ignore_ascii_case(trimmed, "builtin://") {
        return is_safe_builtin_uri(trimmed);
    }
    if let Some(rest) = trimmed.strip_prefix('/') {
        return !trimmed.starts_with("//")
            && !rest.to_ascii_lowercase().starts_with("%2f")
            && !has_encoded_or_literal_traversal(rest);
    }
    if starts_with_ignore_ascii_case(trimmed, "https://")
        || starts_with_ignore_ascii_case(trimmed, "http://")
    {
        return is_safe_http_url(trimmed);
    }
    starts_with_ignore_ascii_case(trimmed, "blob:")
        || starts_with_ignore_ascii_case(trimmed, "dtmedia:")
}

fn is_safe_http_url(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > MAX_ASSET_URL_BYTES
        || raw != raw.trim()
        || raw.chars().any(char::is_control)
        || raw.contains('\\')
        || has_unsafe_uri_scheme(raw)
    {
        return false;
    }
    let scheme_len = if starts_with_ignore_ascii_case(raw, "https://") {
        8
    } else if starts_with_ignore_ascii_case(raw, "http://") {
        7
    } else {
        return false;
    };
    let after_scheme = &raw[scheme_len..];
    let before_qf = after_scheme
        .split(['?', '#'])
        .next()
        .unwrap_or(after_scheme);
    if before_qf.is_empty() {
        return false;
    }
    if let Some((authority, path)) = before_qf.split_once('/') {
        is_safe_http_authority(authority) && !has_encoded_or_literal_traversal(path)
    } else {
        is_safe_http_authority(before_qf)
    }
}

fn is_safe_csp_origin(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c.is_whitespace() || c == ';')
    {
        return false;
    }
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some()
}

pub(crate) fn is_safe_redirect_or_http_url(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > MAX_ASSET_URL_BYTES
        || raw != raw.trim()
        || raw.chars().any(char::is_control)
        || raw.contains('\\')
        || has_unsafe_uri_scheme(raw)
    {
        return false;
    }
    if let Some(rest) = raw.strip_prefix('/') {
        return !raw.starts_with("//")
            && !rest.to_ascii_lowercase().starts_with("%2f")
            && !has_encoded_or_literal_traversal(rest);
    }
    is_safe_http_url(raw)
}

const RESERVED_PUBLISH_SLUGS: &[&str] = &[
    "api",
    "pkg",
    "assets",
    "chart-assets",
    "chart-thumbs",
    "index.html",
    "main.js",
    "style.css",
    "charts.js",
    "favicon.ico",
    "fallback",
];

const MAX_RUNTIME_VALUE_DEPTH: usize = 128;
const MAX_RUNTIME_VALUE_NODES: usize = 250_000;

pub(crate) fn validate_custom_slug(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err(ApiError::Invalid("自定义访问后缀须为 1 到 80 个字符"));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::Invalid(
            "自定义访问后缀仅支持字母、数字、连字符和下划线",
        ));
    }
    if RESERVED_PUBLISH_SLUGS
        .iter()
        .any(|reserved| reserved.eq_ignore_ascii_case(trimmed))
    {
        return Err(ApiError::Invalid("该自定义访问后缀为系统保留路径"));
    }
    Ok(trimmed.to_owned())
}

fn is_safe_ice_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("stun:")
        || lower.starts_with("stuns:")
        || lower.starts_with("turn:")
        || lower.starts_with("turns:")
}

fn validate_board_stack_twin_docs(stack: &BoardLayerStack) -> Result<(), ApiError> {
    if let Some(ref twin) = stack.twin_scene_doc {
        validate_twin_scene_doc(twin)
            .map_err(|err| ApiError::InvalidDetail(format!("3D 场景配置无效: {err}")))?;
    }
    for layer in &stack.layers {
        if let Some(ref child) = layer.twin_scene {
            validate_board_stack_twin_docs(child)?;
        }
    }
    Ok(())
}

pub(crate) fn validate_dtcd(bytes: &[u8]) -> Result<DecodedCanvasDocument, ApiError> {
    if bytes.len() > MAX_DTCD_BYTES {
        return Err(ApiError::Invalid("DTCD 场景快照体积超出上限"));
    }
    let decoded = decode_canvas_document(bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTCD 场景快照无效: {err}")))?;
    validate_dtcd_blobs(
        &decoded.chart_blobs,
        &decoded.control_blobs,
        &decoded.media_blobs,
        &decoded.kit_blobs,
    )
    .map_err(|err| ApiError::InvalidDetail(format!("DTCD 组件快照无效: {err}")))?;
    validate_board_stack_twin_docs(&decoded.document.active_board)?;
    if let Some(ref fore) = decoded.document.foreboard {
        validate_board_stack_twin_docs(fore)?;
    }
    if let Some(ref back) = decoded.document.backboard {
        validate_board_stack_twin_docs(back)?;
    }
    Ok(decoded)
}

pub(crate) fn validate_deployment_settings(d: &DeploymentSettings<'_>) -> Result<(), ApiError> {
    if let Some(text) = d.watermark_text()
        && text.chars().count() > 240
    {
        return Err(ApiError::Invalid("水印文本长度不能超过 240 个字符"));
    }
    if let Some(title) = d.oem_title()
        && title.chars().count() > 120
    {
        return Err(ApiError::Invalid("OEM 标题长度不能超过 120 个字符"));
    }
    for url in [d.oem_nav_icon(), d.oem_loading_logo(), d.oem_login_bg()]
        .into_iter()
        .flatten()
        .filter(|u| !u.trim().is_empty())
    {
        if !is_safe_asset_url(url) {
            return Err(ApiError::Invalid("OEM 图标或背景图片地址不受信任"));
        }
    }
    if let Some(whitelist) = d.iframe_whitelist() {
        for origin in whitelist {
            if !origin.trim().is_empty() && !is_safe_csp_origin(origin) {
                return Err(ApiError::Invalid(
                    "iframe 白名单地址格式无效，须为合法 http/https 源且不含空格或分号",
                ));
            }
        }
    }
    if d.cloud_render_enabled()
        && (d.cloud_max_concurrency() == 0 || d.cloud_max_concurrency() > 64)
    {
        return Err(ApiError::Invalid("云渲染并发数须在 1 到 64 之间"));
    }
    if let Some(overflow) = d.cloud_overflow_url()
        && !overflow.trim().is_empty()
        && !is_safe_redirect_or_http_url(overflow)
    {
        return Err(ApiError::Invalid(
            "云渲染溢出跳转地址必须为 http/https 或同源相对路径",
        ));
    }
    if let Some(urls) = d.stun_turn_urls() {
        for uri in urls {
            if !uri.trim().is_empty() && !is_safe_ice_url(uri) {
                return Err(ApiError::Invalid("STUN/TURN 服务地址格式无效"));
            }
        }
    }
    if let Some(password) = d.guest_password()
        && password.chars().count() > 128
    {
        return Err(ApiError::Invalid("访客密码长度不能超过 128 个字符"));
    }
    if let Some(slug) = d.custom_slug()
        && !slug.trim().is_empty()
    {
        validate_custom_slug(slug)?;
    }
    if let Some(code) = d.project_code()
        && code.chars().count() > 80
    {
        return Err(ApiError::Invalid("项目编码长度不能超过 80 个字符"));
    }
    if let Some(res) = d.cloud_resolution()
        && res.chars().count() > 32
    {
        return Err(ApiError::Invalid("云渲染分辨率长度不能超过 32 个字符"));
    }
    if let Some(aspect) = d.cloud_aspect()
        && aspect.chars().count() > 32
    {
        return Err(ApiError::Invalid("云渲染画面比例长度不能超过 32 个字符"));
    }
    Ok(())
}

pub(crate) fn validate_dtpj(bytes: &[u8]) -> Result<PublishedProject<'_>, ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::Invalid("DTPJ 项目快照为空"));
    }
    if bytes.len() > MAX_DTPJ_BYTES {
        return Err(ApiError::Invalid("DTPJ 项目快照体积超出上限"));
    }
    if !is_dtpj_buffer(bytes) {
        return Err(ApiError::Invalid("项目快照缺少 DTPJ 文件头标识"));
    }
    let project = root_as_published_project_with_opts(&dtpj_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTPJ 项目快照结构无效: {err}")))?;

    let trimmed_name = project.name().trim();
    if trimmed_name.is_empty() || trimmed_name.chars().count() > 120 {
        return Err(ApiError::Invalid("项目名称须为 1 到 120 个字符"));
    }

    let boards = project.boards();
    if boards.is_empty() || boards.len() > MAX_BOARDS_PER_PROJECT {
        return Err(ApiError::Invalid("项目看板数量须在 1 到 64 之间"));
    }

    let mut seen_ids = HashSet::with_capacity(boards.len());
    for board in boards {
        let board_id = board.id().trim();
        if board_id.is_empty() {
            return Err(ApiError::Invalid("看板标识不能为空"));
        }
        if !seen_ids.insert(board_id.to_owned()) {
            return Err(ApiError::Invalid("项目中的看板标识不能重复"));
        }
        let board_name = board.name().trim();
        if board_name.is_empty() || board_name.chars().count() > 120 {
            return Err(ApiError::Invalid("看板名称须为 1 到 120 个字符"));
        }
        validate_dtcd(board.canvas_snapshot().bytes())?;
        if let Some(textures) = board.textures() {
            for tex in textures {
                if !is_safe_asset_url(tex.url()) {
                    return Err(ApiError::Invalid("看板贴图资源地址无效"));
                }
            }
        }
    }

    if let Some(deployment) = project.deployment() {
        validate_deployment_settings(&deployment)?;
    }

    if let Some(assets) = project.assets() {
        for asset in assets {
            if asset.key().trim().is_empty() || !is_safe_asset_url(asset.url()) {
                return Err(ApiError::Invalid("项目附件资源引用无效"));
            }
        }
    }

    if let Some(runtime) = project.runtime() {
        let mut node_budget = 0_usize;
        for rv in runtime {
            validate_runtime_value_budget(rv, 2, &mut node_budget)?;
        }
    }

    Ok(project)
}

pub(crate) const TEST_IMAGERY_URL_KEYS: &[&str] = &[
    "urlTemplate",
    "url_template",
    "url",
    "tileUrl",
    "imageAddress",
    "image-address",
    "baseMapUrl",
];

fn normalize_domain_entry(raw_entry: &str) -> Option<String> {
    let mut item = raw_entry.trim().to_ascii_lowercase();
    if item.is_empty() {
        return None;
    }
    if item.contains("://") {
        if let Ok(parsed) = Url::parse(&item) {
            item = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        } else {
            let after_scheme = item.split_once("://").map_or("", |(_, rest)| rest);
            let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
            item = authority.split(':').next().unwrap_or("").to_owned();
        }
    } else {
        while let Some(stripped) = item.strip_prefix("*.") {
            item = stripped.to_owned();
        }
        item = item.trim_start_matches('.').to_owned();
        if let Some(pos) = item.find(['/', '?', '#']) {
            item.truncate(pos);
        }
        if let Some(pos) = item.find(':') {
            item.truncate(pos);
        }
    }
    let cleaned = item.trim_matches('.').to_owned();
    if cleaned.is_empty()
        || cleaned
            .chars()
            .any(|c| c.is_whitespace() || c == '/' || c == '\\')
    {
        return None;
    }
    Some(cleaned)
}

pub(crate) fn parse_blocked_test_imagery_domains(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for token in raw.split(|c: char| c.is_whitespace() || c == ',' || c == ';') {
        if let Some(domain) = normalize_domain_entry(token)
            && seen.insert(domain.clone())
        {
            out.push(domain);
        }
    }
    out
}

pub(crate) fn configured_test_imagery_blocked_domains() -> Vec<String> {
    let raw = std::env::var("TEST_IMAGERY_BLOCKED_DOMAINS").unwrap_or_default();
    parse_blocked_test_imagery_domains(&raw)
}

fn extract_http_hostname(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower_prefix = trimmed.get(..8).unwrap_or(trimmed).to_ascii_lowercase();
    if !lower_prefix.starts_with("http://") && !lower_prefix.starts_with("https://") {
        return None;
    }
    if let Ok(parsed) = Url::parse(trimmed) {
        return parsed.host_str().map(str::to_ascii_lowercase);
    }
    let after_scheme = trimmed.split_once("://")?.1;
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host = authority.split(':').next()?.trim().to_ascii_lowercase();
    if host.is_empty() { None } else { Some(host) }
}

pub(crate) fn is_blocked_test_imagery_url(raw: &str, blocked_domains: &[String]) -> bool {
    if blocked_domains.is_empty() {
        return false;
    }
    let Some(host) = extract_http_hostname(raw) else {
        return false;
    };
    blocked_domains
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

fn is_truthy_test_flag(value: &TwinPropValue) -> bool {
    match value {
        TwinPropValue::Bool(true) | TwinPropValue::Int(1) => true,
        TwinPropValue::Str(s) => {
            let trimmed = s.trim();
            trimmed.eq_ignore_ascii_case("true") || trimmed == "1"
        }
        _ => false,
    }
}

fn has_test_imagery_prop(extra_props: &BTreeMap<String, TwinPropValue>) -> bool {
    ["isTestImagery", "is-test-imagery"]
        .iter()
        .any(|key| extra_props.get(*key).is_some_and(is_truthy_test_flag))
}

fn has_blocked_test_imagery_url_prop(
    extra_props: &BTreeMap<String, TwinPropValue>,
    blocked_domains: &[String],
) -> bool {
    if blocked_domains.is_empty() {
        return false;
    }
    TEST_IMAGERY_URL_KEYS.iter().any(|key| {
        matches!(
            extra_props.get(*key),
            Some(TwinPropValue::Str(val)) if is_blocked_test_imagery_url(val, blocked_domains)
        )
    })
}

fn check_gis_imagery_for_production(
    node_name: &str,
    kind: Option<TwinNodeKind>,
    payload: Option<&TwinNodePayload>,
    extra_props: &BTreeMap<String, TwinPropValue>,
    blocked_domains: &[String],
) -> Result<(), ApiError> {
    let is_gis_imagery = kind == Some(TwinNodeKind::GisImagery)
        || matches!(payload, Some(TwinNodePayload::GisImagery { .. }));
    if !is_gis_imagery {
        return Ok(());
    }
    let payload_flagged = match payload {
        Some(TwinNodePayload::GisImagery {
            is_test_imagery,
            url_template,
            ..
        }) => {
            *is_test_imagery
                || url_template
                    .as_deref()
                    .is_some_and(|u| is_blocked_test_imagery_url(u, blocked_domains))
        }
        _ => false,
    };
    if payload_flagged
        || has_test_imagery_prop(extra_props)
        || has_blocked_test_imagery_url_prop(extra_props, blocked_domains)
    {
        let label = if node_name.trim().is_empty() {
            "GIS影像"
        } else {
            node_name.trim()
        };
        return Err(ApiError::InvalidDetail(format!(
            "B7: 测试影像禁止用于生产发布或部署导出（节点「{label}」）"
        )));
    }
    Ok(())
}

fn check_board_stack_for_production(
    stack: &BoardLayerStack,
    blocked_domains: &[String],
) -> Result<(), ApiError> {
    if let Some(ref twin) = stack.twin_scene_doc {
        for node in &twin.nodes {
            check_gis_imagery_for_production(
                &node.name,
                Some(node.kind),
                node.payload.as_ref(),
                &node.extra_props,
                blocked_domains,
            )?;
        }
    }
    for layer in &stack.layers {
        if let Some(ref ext) = layer.node_ext {
            check_gis_imagery_for_production(
                &layer.name,
                ext.node_kind,
                ext.payload.as_ref(),
                &ext.extra_props,
                blocked_domains,
            )?;
        }
        if let Some(ref child_stack) = layer.twin_scene {
            check_board_stack_for_production(child_stack, blocked_domains)?;
        }
    }
    Ok(())
}

/// Validates a `DTPJ` snapshot for production publishing and deployment export (`B7`).
///
/// Unlike [`validate_dtpj`] and [`validate_dtcd`], which remain permissive for drafts,
/// previews, duplicates, and templates, this rejects any GIS imagery node backed by
/// built-in test imagery (`is_test_imagery == true`, `"isTestImagery"` / `"is-test-imagery"`,
/// or a URL matching `TEST_IMAGERY_BLOCKED_DOMAINS`). Non-GIS nodes (such as video streams)
/// are not flagged.
pub(crate) fn validate_dtpj_for_production(bytes: &[u8]) -> Result<PublishedProject<'_>, ApiError> {
    let blocked_domains = configured_test_imagery_blocked_domains();
    validate_dtpj_for_production_with_domains(bytes, &blocked_domains)
}

const MAX_KIT_BLOB_BYTES: usize = 8 * 1024 * 1024;
const MAX_KIT_SCAN_DEPTH: usize = 48;

pub(crate) fn is_gis_imagery_piece_type(piece_type: &str) -> bool {
    matches!(
        piece_type,
        "gis-imagery" | "gisImagery" | "map" | "bottomImaLayer"
    )
}

fn kit_opt_is_truthy_test_flag(
    kind: kit_wire::KitOptValue,
    table: Option<flatbuffers::Table<'_>>,
) -> bool {
    let Some(table) = table else {
        return false;
    };
    match kind {
        kit_wire::KitOptValue::KitOptBool => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptBool::init_from_table(table) }.val()
        }
        kit_wire::KitOptValue::KitOptInt => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptInt::init_from_table(table) }.val() == 1
        }
        kit_wire::KitOptValue::KitOptStr => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let s = unsafe { kit_wire::KitOptStr::init_from_table(table) }
                .val()
                .unwrap_or("")
                .trim();
            s.eq_ignore_ascii_case("true") || s == "1"
        }
        _ => false,
    }
}

fn kit_opt_matches_blocked_domain(
    kind: kit_wire::KitOptValue,
    table: Option<flatbuffers::Table<'_>>,
    blocked_domains: &[String],
    depth: usize,
) -> bool {
    if blocked_domains.is_empty() || depth > MAX_KIT_SCAN_DEPTH {
        return false;
    }
    let Some(table) = table else {
        return false;
    };
    match kind {
        kit_wire::KitOptValue::KitOptStr => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptStr::init_from_table(table) }
                .val()
                .is_some_and(|v| is_blocked_test_imagery_url(v, blocked_domains))
        }
        kit_wire::KitOptValue::KitOptFile => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let f = unsafe { kit_wire::KitOptFile::init_from_table(table) };
            f.relative_path()
                .is_some_and(|p| is_blocked_test_imagery_url(p, blocked_domains))
        }
        kit_wire::KitOptValue::KitOptMap => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let m = unsafe { kit_wire::KitOptMap::init_from_table(table) };
            m.entries().is_some_and(|entries| {
                entries.iter().any(|entry| {
                    matches!(entry.key(), "relativePath" | "url" | "path")
                        && kit_opt_matches_blocked_domain(
                            entry.val_type(),
                            entry.val(),
                            blocked_domains,
                            depth + 1,
                        )
                })
            })
        }
        kit_wire::KitOptValue::KitOptVec => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { kit_wire::KitOptVec::init_from_table(table) };
            v.items().is_some_and(|items| {
                items.iter().any(|item| {
                    kit_opt_matches_blocked_domain(
                        item.val_type(),
                        item.val(),
                        blocked_domains,
                        depth + 1,
                    )
                })
            })
        }
        _ => false,
    }
}

fn kit_options_flag_test_imagery(
    entries: Option<
        flatbuffers::Vector<'_, flatbuffers::ForwardsUOffset<kit_wire::KitOptionEntry<'_>>>,
    >,
    blocked_domains: &[String],
) -> bool {
    let Some(entries) = entries else {
        return false;
    };
    for entry in entries.iter() {
        let key = entry.key();
        if matches!(key, "isTestImagery" | "is-test-imagery")
            && kit_opt_is_truthy_test_flag(entry.val_type(), entry.val())
        {
            return true;
        }
        if !blocked_domains.is_empty()
            && (TEST_IMAGERY_URL_KEYS.contains(&key)
                || entry.val_type() == kit_wire::KitOptValue::KitOptFile)
            && kit_opt_matches_blocked_domain(entry.val_type(), entry.val(), blocked_domains, 0)
        {
            return true;
        }
    }
    false
}

fn check_kit_piece_for_production(
    piece: kit_wire::KitPiece3d<'_>,
    fallback_label: &str,
    blocked_domains: &[String],
    depth: usize,
) -> Result<(), ApiError> {
    if depth > MAX_KIT_SCAN_DEPTH {
        return Err(ApiError::Invalid("DTKT 3D 套件层级深度超出安全上限"));
    }
    if is_gis_imagery_piece_type(piece.piece_type()) {
        let flagged = kit_options_flag_test_imagery(piece.options(), blocked_domains)
            || piece.states_options().is_some_and(|states| {
                states
                    .iter()
                    .any(|st| kit_options_flag_test_imagery(st.options(), blocked_domains))
            });
        if flagged {
            let label = piece
                .name()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let trimmed = fallback_label.trim();
                    (!trimmed.is_empty()).then_some(trimmed)
                })
                .unwrap_or("GIS影像");
            return Err(ApiError::InvalidDetail(format!(
                "B7: 测试影像禁止用于生产发布或部署导出（节点「{label}」）"
            )));
        }
    }
    if let Some(children) = piece.pieces() {
        for child in children.iter() {
            check_kit_piece_for_production(child, fallback_label, blocked_domains, depth + 1)?;
        }
    }
    Ok(())
}

fn check_kit_blobs_for_production(
    kit_blobs: &[(String, Vec<u8>)],
    blocked_domains: &[String],
) -> Result<(), ApiError> {
    let opts = VerifierOptions {
        max_depth: 64,
        max_tables: 16_384,
        max_apparent_size: MAX_KIT_BLOB_BYTES,
        ..VerifierOptions::default()
    };
    for (layer_id, bytes) in kit_blobs {
        if bytes.len() < 8 || !kit_wire::kit_snapshot_buffer_has_identifier(bytes) {
            return Err(ApiError::InvalidDetail(format!(
                "DTKT 组件快照无效（图层「{layer_id}」）"
            )));
        }
        let snapshot = kit_wire::root_as_kit_snapshot_with_opts(&opts, bytes)
            .map_err(|err| ApiError::InvalidDetail(format!("DTKT 组件快照无效: {err}")))?;
        if snapshot.kind() == kit_wire::KitKind::Scene3D
            && let Some(scene3d) = snapshot.scene3d()
            && let Some(pieces) = scene3d.pieces()
        {
            for piece in pieces.iter() {
                check_kit_piece_for_production(piece, layer_id, blocked_domains, 0)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_dtpj_for_production_with_domains<'a>(
    bytes: &'a [u8],
    blocked_domains: &[String],
) -> Result<PublishedProject<'a>, ApiError> {
    let project = validate_dtpj(bytes)?;
    for board in project.boards() {
        let decoded = decode_canvas_document(board.canvas_snapshot().bytes())
            .map_err(|err| ApiError::InvalidDetail(format!("DTCD 场景快照无效: {err}")))?;
        check_board_stack_for_production(&decoded.document.active_board, blocked_domains)?;
        if let Some(ref fore) = decoded.document.foreboard {
            check_board_stack_for_production(fore, blocked_domains)?;
        }
        if let Some(ref back) = decoded.document.backboard {
            check_board_stack_for_production(back, blocked_domains)?;
        }
        check_kit_blobs_for_production(&decoded.kit_blobs, blocked_domains)?;
    }
    Ok(project)
}

pub(crate) fn empty_canvas_document(
    board_id: &str,
    board_name: &str,
    view: SceneView,
) -> CanvasDocument {
    CanvasDocument {
        mode: RenderMode::Editor,
        active_role: ActiveRole::Board,
        active_board: BoardLayerStack {
            id: board_id.to_owned(),
            name: board_name.to_owned(),
            view,
            camera: CameraPose::default(),
            settings: BoardSettings {
                display_mode: DisplayMode::Stretch,
                ..BoardSettings::default()
            },
            layers: Vec::new(),
            twin_scene_doc: None,
        },
        foreboard: None,
        backboard: None,
        transition: None,
        selected_ids: Vec::new(),
        show_grid: true,
        show_rulers: true,
        zoom: ZoomMode::Fit,
        pan_offset: [0.0, 0.0],
    }
}

pub(crate) fn build_dtpj_from_board_docs(
    project_name: &str,
    boards: &[(&str, &str, &CanvasDocument)],
    project_id: Option<&str>,
    draft_revision: Option<&str>,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let mut board_offsets = Vec::with_capacity(boards.len());

    for (board_id, board_name, doc) in boards {
        let dtcd = encode_canvas_document(doc, &[], &[], &[], &[]);
        let id = fbb.create_string(board_id);
        let name = fbb.create_string(board_name);
        let snapshot = fbb.create_vector(&dtcd);
        board_offsets.push(PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(id),
                name: Some(name),
                canvas_snapshot: Some(snapshot),
                textures: None,
            },
        ));
    }

    let name_off = fbb.create_string(project_name);
    let boards_off = fbb.create_vector(&board_offsets);
    let project_id_off = project_id.map(|s| fbb.create_string(s));
    let draft_rev_off = draft_revision.map(|s| fbb.create_string(s));

    let root = PublishedProject::create(
        &mut fbb,
        &PublishedProjectArgs {
            name: Some(name_off),
            boards: Some(boards_off),
            draft_revision: draft_rev_off,
            runtime: None,
            project_id: project_id_off,
            published_slug: None,
            published_revision: None,
            exported_at_ms: 0,
            deployment: None,
            assets: None,
        },
    );
    finish_published_project_buffer(&mut fbb, root);
    fbb.finished_data().to_vec()
}

pub(crate) fn build_default_dtpj(
    project_id: &str,
    project_name: &str,
    draft_revision: &str,
) -> Vec<u8> {
    let board_id = Uuid::new_v4().to_string();
    let doc = empty_canvas_document(&board_id, "看板 1", SceneView::Board);
    build_dtpj_from_board_docs(
        project_name,
        &[(&board_id, "看板 1", &doc)],
        Some(project_id),
        Some(draft_revision),
    )
}

pub(crate) fn build_dtpj_summary(dtpj_bytes: &[u8]) -> Result<Vec<u8>, ApiError> {
    let src = validate_dtpj(dtpj_bytes)?;
    let board0 = src.boards().get(0);
    let mut summary_doc = decode_canvas_document(board0.canvas_snapshot().bytes())
        .map_err(|err| ApiError::InvalidDetail(format!("DTCD 场景快照无效: {err}")))?
        .document;
    summary_doc.foreboard = None;
    summary_doc.backboard = None;
    Ok(build_dtpj_from_board_docs(
        src.name(),
        &[(board0.id(), board0.name(), &summary_doc)],
        src.project_id(),
        src.draft_revision(),
    ))
}

fn remap_board_stack_nav_targets(
    stack: &mut BoardLayerStack,
    board_id_map: &BTreeMap<String, String>,
) {
    if let Some(twin) = stack.twin_scene_doc.as_mut() {
        for rule in &mut twin.interactions {
            if rule.action == "navigate-board"
                && let Some(next_id) = board_id_map.get(&rule.target)
            {
                rule.target.clone_from(next_id);
            }
        }
    }
    for layer in &mut stack.layers {
        if let Some(sub) = layer.twin_scene.as_deref_mut() {
            remap_board_stack_nav_targets(sub, board_id_map);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn rewrite_dtpj(
    src_bytes: &[u8],
    name_override: Option<&str>,
    project_id_override: Option<&str>,
    draft_revision_override: Option<&str>,
    published_slug_override: Option<&str>,
    published_revision_override: Option<&str>,
    exported_at_ms: u64,
    mode_override: Option<RenderMode>,
    regenerate_board_ids: bool,
    deployment_override: Option<&DeploymentSettingsOwned>,
) -> Result<Vec<u8>, ApiError> {
    let src = validate_dtpj(src_bytes)?;
    let mut fbb = FlatBufferBuilder::new();

    let mut board_id_map: BTreeMap<String, String> = BTreeMap::new();
    let mut next_board_ids: Vec<String> = Vec::with_capacity(src.boards().len());
    for board in src.boards() {
        if regenerate_board_ids {
            let next_id = Uuid::new_v4().to_string();
            board_id_map.insert(board.id().to_owned(), next_id.clone());
            next_board_ids.push(next_id);
        } else {
            next_board_ids.push(board.id().to_owned());
        }
    }
    let remap_ref = (!board_id_map.is_empty()).then_some(&board_id_map);

    let mut board_offsets = Vec::with_capacity(src.boards().len());
    for (board, board_id_str) in src.boards().iter().zip(next_board_ids.iter()) {
        let dtcd = board.canvas_snapshot().bytes();
        let mut decoded = validate_dtcd(dtcd)?;
        let replacement =
            if mode_override.is_some() || regenerate_board_ids || decoded.migrated_twin_scene {
                if let Some(mode) = mode_override {
                    decoded.document.mode = mode;
                }
                if mode_override.is_some() || regenerate_board_ids {
                    decoded.document.active_board.id.clone_from(board_id_str);
                }
                if let Some(map) = remap_ref {
                    remap_board_stack_nav_targets(&mut decoded.document.active_board, map);
                    if let Some(fore) = decoded.document.foreboard.as_mut() {
                        remap_board_stack_nav_targets(fore, map);
                    }
                    if let Some(back) = decoded.document.backboard.as_mut() {
                        remap_board_stack_nav_targets(back, map);
                    }
                }
                Some(
                    reencode_canvas_document(&decoded.document, dtcd).map_err(|err| {
                        ApiError::InvalidDetail(format!("DTCD 场景快照无效: {err}"))
                    })?,
                )
            } else {
                None
            };

        let tex_off = board.textures().map(|textures| {
            let items: Vec<_> = textures
                .iter()
                .map(|tex| {
                    let k = fbb.create_string(tex.key());
                    let u = fbb.create_string(tex.url());
                    TextureAsset::create(
                        &mut fbb,
                        &TextureAssetArgs {
                            key: Some(k),
                            url: Some(u),
                        },
                    )
                })
                .collect();
            fbb.create_vector(&items)
        });

        let id_off = fbb.create_string(board_id_str);
        let name_off = fbb.create_string(board.name());
        let snap_off = fbb.create_vector(replacement.as_deref().unwrap_or(dtcd));
        board_offsets.push(PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(id_off),
                name: Some(name_off),
                canvas_snapshot: Some(snap_off),
                textures: tex_off,
            },
        ));
    }

    let runtime_off = match src.runtime() {
        Some(items) => {
            let mut node_budget = 0_usize;
            let mut copied = Vec::with_capacity(items.len());
            for rv in items {
                copied.push(copy_runtime_value_remapped(
                    &mut fbb,
                    rv,
                    2,
                    &mut node_budget,
                    RuntimeLocation::Scene,
                    remap_ref,
                )?);
            }
            Some(fbb.create_vector(&copied))
        }
        None => None,
    };

    let deployment_off = if let Some(dep) = deployment_override {
        Some(encode_owned_deployment(&mut fbb, dep))
    } else {
        src.deployment().map(|dep| copy_deployment(&mut fbb, &dep))
    };

    let assets_off = src.assets().map(|assets| {
        let copied: Vec<_> = assets
            .iter()
            .map(|asset| {
                let key = fbb.create_string(asset.key());
                let url = fbb.create_string(asset.url());
                let mime_type = asset.mime_type().map(|m| fbb.create_string(m));
                let sha256 = asset.sha256().map(|s| fbb.create_string(s));
                PublishedAssetRef::create(
                    &mut fbb,
                    &PublishedAssetRefArgs {
                        key: Some(key),
                        url: Some(url),
                        mime_type,
                        byte_len: asset.byte_len(),
                        sha256,
                    },
                )
            })
            .collect();
        fbb.create_vector(&copied)
    });

    let name_str = name_override.unwrap_or_else(|| src.name());
    let name_off = fbb.create_string(name_str);
    let boards_off = fbb.create_vector(&board_offsets);
    let project_id_off = project_id_override
        .or_else(|| src.project_id())
        .map(|s| fbb.create_string(s));
    let draft_rev_off = draft_revision_override
        .or_else(|| src.draft_revision())
        .map(|s| fbb.create_string(s));
    let pub_slug_off = published_slug_override
        .or_else(|| {
            (!regenerate_board_ids)
                .then(|| src.published_slug())
                .flatten()
        })
        .map(|s| fbb.create_string(s));
    let pub_rev_off = published_revision_override
        .or_else(|| {
            (!regenerate_board_ids)
                .then(|| src.published_revision())
                .flatten()
        })
        .map(|s| fbb.create_string(s));

    let root = PublishedProject::create(
        &mut fbb,
        &PublishedProjectArgs {
            name: Some(name_off),
            boards: Some(boards_off),
            draft_revision: draft_rev_off,
            runtime: runtime_off,
            project_id: project_id_off,
            published_slug: pub_slug_off,
            published_revision: pub_rev_off,
            exported_at_ms: if exported_at_ms > 0 {
                exported_at_ms
            } else if regenerate_board_ids {
                0
            } else {
                src.exported_at_ms()
            },
            deployment: deployment_off,
            assets: assets_off,
        },
    );
    finish_published_project_buffer(&mut fbb, root);
    Ok(fbb.finished_data().to_vec())
}

/// Upgrades an existing project's Twin scenes without changing its metadata or untouched boards.
pub(crate) fn migrate_dtpj_twin_scenes(bytes: &[u8]) -> Result<Option<Vec<u8>>, ApiError> {
    let source = validate_dtpj(bytes)?;
    let mut replacements = Vec::with_capacity(source.boards().len());
    for board in source.boards() {
        let dtcd = board.canvas_snapshot().bytes();
        let decoded = validate_dtcd(dtcd)?;
        let upgraded = if decoded.migrated_twin_scene {
            Some(
                reencode_canvas_document(&decoded.document, dtcd)
                    .map_err(|err| ApiError::InvalidDetail(format!("DTCD 场景快照无效: {err}")))?,
            )
        } else {
            None
        };
        replacements.push(upgraded);
    }
    if replacements.iter().all(Option::is_none)
        && !source.runtime().is_some_and(|scenes| {
            scenes
                .iter()
                .any(|value| runtime_needs_twin_upgrade(value, RuntimeLocation::Scene))
        })
    {
        return Ok(None);
    }
    let rewritten = rewrite_dtpj_board_snapshots(bytes, &replacements)?;
    validate_dtpj(&rewritten)?;
    Ok(Some(rewritten))
}

/// Re-encodes a `DTPJ` snapshot while substituting one or more board `DTCD` buffers,
/// preserving all metadata, textures, runtime values, deployment settings, and asset refs.
pub(crate) fn rewrite_dtpj_board_snapshots(
    src_bytes: &[u8],
    board_dtcds: &[Option<Vec<u8>>],
) -> Result<Vec<u8>, ApiError> {
    let src = validate_dtpj(src_bytes)?;
    let mut fbb = FlatBufferBuilder::new();

    let mut board_offsets = Vec::with_capacity(src.boards().len());
    for (idx, board) in src.boards().iter().enumerate() {
        let dtcd_bytes: &[u8] = board_dtcds
            .get(idx)
            .and_then(|opt| opt.as_deref())
            .unwrap_or_else(|| board.canvas_snapshot().bytes());
        let tex_off = board.textures().map(|textures| {
            let items: Vec<_> = textures
                .iter()
                .map(|tex| {
                    let k = fbb.create_string(tex.key());
                    let u = fbb.create_string(tex.url());
                    TextureAsset::create(
                        &mut fbb,
                        &TextureAssetArgs {
                            key: Some(k),
                            url: Some(u),
                        },
                    )
                })
                .collect();
            fbb.create_vector(&items)
        });

        let id_off = fbb.create_string(board.id());
        let name_off = fbb.create_string(board.name());
        let snap_off = fbb.create_vector(dtcd_bytes);
        board_offsets.push(PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(id_off),
                name: Some(name_off),
                canvas_snapshot: Some(snap_off),
                textures: tex_off,
            },
        ));
    }

    let runtime_off = match src.runtime() {
        Some(items) => {
            let mut node_budget = 0_usize;
            let mut copied = Vec::with_capacity(items.len());
            for rv in items {
                copied.push(copy_runtime_value(
                    &mut fbb,
                    rv,
                    2,
                    &mut node_budget,
                    RuntimeLocation::Scene,
                )?);
            }
            Some(fbb.create_vector(&copied))
        }
        None => None,
    };

    let deployment_off = src.deployment().map(|dep| copy_deployment(&mut fbb, &dep));

    let assets_off = src.assets().map(|assets| {
        let copied: Vec<_> = assets
            .iter()
            .map(|asset| {
                let key = fbb.create_string(asset.key());
                let url = fbb.create_string(asset.url());
                let mime_type = asset.mime_type().map(|m| fbb.create_string(m));
                let sha256 = asset.sha256().map(|s| fbb.create_string(s));
                PublishedAssetRef::create(
                    &mut fbb,
                    &PublishedAssetRefArgs {
                        key: Some(key),
                        url: Some(url),
                        mime_type,
                        byte_len: asset.byte_len(),
                        sha256,
                    },
                )
            })
            .collect();
        fbb.create_vector(&copied)
    });

    let name_off = fbb.create_string(src.name());
    let boards_off = fbb.create_vector(&board_offsets);
    let project_id_off = src.project_id().map(|s| fbb.create_string(s));
    let draft_rev_off = src.draft_revision().map(|s| fbb.create_string(s));
    let pub_slug_off = src.published_slug().map(|s| fbb.create_string(s));
    let pub_rev_off = src.published_revision().map(|s| fbb.create_string(s));

    let root = PublishedProject::create(
        &mut fbb,
        &PublishedProjectArgs {
            name: Some(name_off),
            boards: Some(boards_off),
            draft_revision: draft_rev_off,
            runtime: runtime_off,
            project_id: project_id_off,
            published_slug: pub_slug_off,
            published_revision: pub_rev_off,
            exported_at_ms: src.exported_at_ms(),
            deployment: deployment_off,
            assets: assets_off,
        },
    );
    finish_published_project_buffer(&mut fbb, root);
    Ok(fbb.finished_data().to_vec())
}

fn validate_runtime_value_budget(
    rv: RuntimeValue<'_>,
    depth: usize,
    node_budget: &mut usize,
) -> Result<(), ApiError> {
    if depth > MAX_RUNTIME_VALUE_DEPTH {
        return Err(ApiError::Invalid("DTPJ 运行时数据嵌套深度超出安全上限"));
    }
    *node_budget = node_budget.saturating_add(1);
    if *node_budget > MAX_RUNTIME_VALUE_NODES {
        return Err(ApiError::Invalid("DTPJ 运行时数据节点数量超出安全上限"));
    }
    if !rv.number().is_finite() {
        return Err(ApiError::Invalid("DTPJ 运行时数值包含非有限数"));
    }
    if let Some(list) = rv.items() {
        for item in list {
            validate_runtime_value_budget(item, depth + 1, node_budget)?;
        }
    }
    if let Some(map) = rv.fields() {
        for entry in map {
            validate_runtime_value_budget(entry.value(), depth + 1, node_budget)?;
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum RuntimeLocation {
    Scene,
    EmbeddedScene,
    Layers,
    Layer,
    Other,
}

impl RuntimeLocation {
    fn field(self, key: &str) -> Self {
        match (self, key) {
            (Self::Scene | Self::EmbeddedScene, "foreboard" | "backboard") => Self::Scene,
            (Self::Scene | Self::EmbeddedScene, "cuboids") => Self::Layers,
            (Self::Layer, "twinScene") => Self::EmbeddedScene,
            _ => Self::Other,
        }
    }

    fn item(self) -> Self {
        match self {
            Self::Layers => Self::Layer,
            _ => Self::Other,
        }
    }

    fn upgrade_version(self, value: RuntimeValue<'_>) -> bool {
        if !matches!(self, Self::Scene | Self::EmbeddedScene) || value.kind() != RuntimeKind::Fields
        {
            return false;
        }
        let Some(fields) = value.fields() else {
            return false;
        };
        let mut is_twin = matches!(self, Self::EmbeddedScene);
        for field in fields {
            let value = field.value();
            match field.name() {
                "schemaVersion" => {
                    return value.kind() == RuntimeKind::Number && value.number() == 1.0;
                }
                "view" if value.text() == Some("scene") => is_twin = true,
                _ => {}
            }
        }
        is_twin
    }
}

fn runtime_needs_twin_upgrade(value: RuntimeValue<'_>, location: RuntimeLocation) -> bool {
    if matches!(location, RuntimeLocation::Other) {
        return false;
    }
    location.upgrade_version(value)
        || value.fields().is_some_and(|fields| {
            fields.iter().any(|field| {
                runtime_needs_twin_upgrade(field.value(), location.field(field.name()))
            })
        })
        || value.items().is_some_and(|items| {
            items
                .iter()
                .any(|item| runtime_needs_twin_upgrade(item, location.item()))
        })
}

fn copy_runtime_value<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    rv: RuntimeValue<'_>,
    depth: usize,
    node_budget: &mut usize,
    location: RuntimeLocation,
) -> Result<WIPOffset<RuntimeValue<'a>>, ApiError> {
    copy_runtime_value_remapped(fbb, rv, depth, node_budget, location, None)
}

fn copy_runtime_value_remapped<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    rv: RuntimeValue<'_>,
    depth: usize,
    node_budget: &mut usize,
    location: RuntimeLocation,
    board_id_map: Option<&BTreeMap<String, String>>,
) -> Result<WIPOffset<RuntimeValue<'a>>, ApiError> {
    if depth > MAX_RUNTIME_VALUE_DEPTH {
        return Err(ApiError::Invalid("DTPJ 运行时数据嵌套深度超出安全上限"));
    }
    *node_budget = node_budget.saturating_add(1);
    if *node_budget > MAX_RUNTIME_VALUE_NODES {
        return Err(ApiError::Invalid("DTPJ 运行时数据节点数量超出安全上限"));
    }
    if !rv.number().is_finite() {
        return Err(ApiError::Invalid("DTPJ 运行时数值包含非有限数"));
    }
    let text = rv.text().map(|s| fbb.create_string(s));
    let items = match rv.items() {
        Some(list) => {
            let mut copied = Vec::with_capacity(list.len());
            for item in list {
                copied.push(copy_runtime_value_remapped(
                    fbb,
                    item,
                    depth + 1,
                    node_budget,
                    location.item(),
                    board_id_map,
                )?);
            }
            Some(fbb.create_vector(&copied))
        }
        None => None,
    };
    let fields = match rv.fields() {
        Some(map) => {
            let mut copied = Vec::with_capacity(map.len());
            let upgrade_version = location.upgrade_version(rv);
            let is_nav_rule = board_id_map.is_some()
                && map.iter().any(|entry| {
                    entry.name() == "action"
                        && entry.value().kind() == RuntimeKind::Text
                        && entry.value().text() == Some("navigate-board")
                });
            for entry in map {
                if upgrade_version && entry.name() == "schemaVersion" {
                    continue;
                }
                let k = fbb.create_string(entry.name());
                let v = if is_nav_rule
                    && entry.name() == "target"
                    && entry.value().kind() == RuntimeKind::Text
                    && let Some(old_target) = entry.value().text()
                    && let Some(new_target) = board_id_map.and_then(|m| m.get(old_target))
                {
                    let remapped_text = fbb.create_string(new_target);
                    RuntimeValue::create(
                        fbb,
                        &RuntimeValueArgs {
                            kind: RuntimeKind::Text,
                            text: Some(remapped_text),
                            ..RuntimeValueArgs::default()
                        },
                    )
                } else {
                    copy_runtime_value_remapped(
                        fbb,
                        entry.value(),
                        depth + 1,
                        node_budget,
                        location.field(entry.name()),
                        board_id_map,
                    )?
                };
                copied.push(RuntimeField::create(
                    fbb,
                    &RuntimeFieldArgs {
                        name: Some(k),
                        value: Some(v),
                    },
                ));
            }
            if upgrade_version {
                let key = fbb.create_string("schemaVersion");
                let value = RuntimeValue::create(
                    fbb,
                    &RuntimeValueArgs {
                        kind: RuntimeKind::Number,
                        number: 2.0,
                        ..RuntimeValueArgs::default()
                    },
                );
                copied.push(RuntimeField::create(
                    fbb,
                    &RuntimeFieldArgs {
                        name: Some(key),
                        value: Some(value),
                    },
                ));
            }
            Some(fbb.create_vector(&copied))
        }
        None => None,
    };
    Ok(RuntimeValue::create(
        fbb,
        &RuntimeValueArgs {
            kind: match rv.kind() {
                RuntimeKind::Boolean => RuntimeKind::Boolean,
                RuntimeKind::Number => RuntimeKind::Number,
                RuntimeKind::Text => RuntimeKind::Text,
                RuntimeKind::List => RuntimeKind::List,
                RuntimeKind::Fields => RuntimeKind::Fields,
                _ => RuntimeKind::Null,
            },
            boolean: rv.boolean(),
            number: rv.number(),
            text,
            items,
            fields,
        },
    ))
}

pub(crate) fn deployment_to_owned(dep: &DeploymentSettings<'_>) -> DeploymentSettingsOwned {
    DeploymentSettingsOwned {
        watermark_enabled: dep.watermark_enabled(),
        watermark_text: dep.watermark_text().map(str::to_owned),
        expires_at_ms: dep.expires_at_ms(),
        oem_title: dep.oem_title().map(str::to_owned),
        oem_nav_icon: dep.oem_nav_icon().map(str::to_owned),
        oem_loading_logo: dep.oem_loading_logo().map(str::to_owned),
        oem_login_bg: dep.oem_login_bg().map(str::to_owned),
        show_toolbar: dep.show_toolbar(),
        sync_mode: dep.sync_mode().0,
        access_mode: dep.access_mode().0,
        iframe_whitelist: dep
            .iframe_whitelist()
            .map(|v| v.iter().map(str::to_owned).collect())
            .unwrap_or_default(),
        guest_mode: dep.guest_mode(),
        guest_password_required: dep.guest_password_required(),
        guest_password: dep.guest_password().map(str::to_owned),
        mobile_scale: dep.mobile_scale(),
        custom_slug: dep.custom_slug().map(str::to_owned),
        cloud_render_enabled: dep.cloud_render_enabled(),
        cloud_max_concurrency: dep.cloud_max_concurrency(),
        cloud_overflow_url: dep.cloud_overflow_url().map(str::to_owned),
        stun_turn_urls: dep
            .stun_turn_urls()
            .map(|v| v.iter().map(str::to_owned).collect())
            .unwrap_or_default(),
        edit_locked: dep.edit_locked(),
        project_code: dep.project_code().map(str::to_owned),
        validity_mode: dep.validity_mode().0,
        cloud_quality: dep.cloud_quality().0,
        cloud_resolution: dep.cloud_resolution().map(str::to_owned),
        cloud_aspect: dep.cloud_aspect().map(str::to_owned),
    }
}

fn copy_deployment<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    dep: &DeploymentSettings<'_>,
) -> WIPOffset<DeploymentSettings<'a>> {
    let owned = deployment_to_owned(dep);
    encode_owned_deployment(fbb, &owned)
}

fn encode_owned_deployment<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    dep: &DeploymentSettingsOwned,
) -> WIPOffset<DeploymentSettings<'a>> {
    let watermark_text = dep.watermark_text.as_deref().map(|s| fbb.create_string(s));
    let oem_title = dep.oem_title.as_deref().map(|s| fbb.create_string(s));
    let oem_nav_icon = dep.oem_nav_icon.as_deref().map(|s| fbb.create_string(s));
    let oem_loading_logo = dep
        .oem_loading_logo
        .as_deref()
        .map(|s| fbb.create_string(s));
    let oem_login_bg = dep.oem_login_bg.as_deref().map(|s| fbb.create_string(s));
    let guest_password = dep.guest_password.as_deref().map(|s| fbb.create_string(s));
    let custom_slug = dep.custom_slug.as_deref().map(|s| fbb.create_string(s));
    let cloud_overflow_url = dep
        .cloud_overflow_url
        .as_deref()
        .map(|s| fbb.create_string(s));
    let project_code = dep.project_code.as_deref().map(|s| fbb.create_string(s));
    let cloud_resolution = dep
        .cloud_resolution
        .as_deref()
        .map(|s| fbb.create_string(s));
    let cloud_aspect = dep.cloud_aspect.as_deref().map(|s| fbb.create_string(s));
    let iframe_whitelist = if dep.iframe_whitelist.is_empty() {
        None
    } else {
        let items: Vec<_> = dep
            .iframe_whitelist
            .iter()
            .map(|s| fbb.create_string(s))
            .collect();
        Some(fbb.create_vector(&items))
    };
    let stun_turn_urls = if dep.stun_turn_urls.is_empty() {
        None
    } else {
        let items: Vec<_> = dep
            .stun_turn_urls
            .iter()
            .map(|s| fbb.create_string(s))
            .collect();
        Some(fbb.create_vector(&items))
    };

    DeploymentSettings::create(
        fbb,
        &DeploymentSettingsArgs {
            watermark_enabled: dep.watermark_enabled,
            watermark_text,
            expires_at_ms: dep.expires_at_ms,
            oem_title,
            oem_nav_icon,
            oem_loading_logo,
            oem_login_bg,
            show_toolbar: dep.show_toolbar,
            sync_mode: DeploymentSyncMode(dep.sync_mode),
            access_mode: DeploymentAccessMode(dep.access_mode),
            iframe_whitelist,
            guest_mode: dep.guest_mode,
            guest_password_required: dep.guest_password_required,
            guest_password,
            mobile_scale: dep.mobile_scale,
            custom_slug,
            cloud_render_enabled: dep.cloud_render_enabled,
            cloud_max_concurrency: dep.cloud_max_concurrency,
            cloud_overflow_url,
            stun_turn_urls,
            edit_locked: dep.edit_locked,
            project_code,
            validity_mode: DeploymentValidityMode(dep.validity_mode),
            cloud_quality: CloudRenderQuality(dep.cloud_quality),
            cloud_resolution,
            cloud_aspect,
        },
    )
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DtpjBoardMeta {
    pub(crate) id: String,
    pub(crate) name: String,
}

fn runtime_value_to_json(
    rv: RuntimeValue<'_>,
    depth: usize,
    node_budget: &mut usize,
) -> Result<serde_json::Value, ApiError> {
    if depth > MAX_RUNTIME_VALUE_DEPTH {
        return Err(ApiError::Invalid("DTPJ 运行时数据嵌套深度超出安全上限"));
    }
    *node_budget = node_budget.saturating_add(1);
    if *node_budget > MAX_RUNTIME_VALUE_NODES {
        return Err(ApiError::Invalid("DTPJ 运行时数据节点数量超出安全上限"));
    }
    match rv.kind() {
        RuntimeKind::Boolean => Ok(serde_json::Value::Bool(rv.boolean())),
        RuntimeKind::Number => {
            let num = rv.number();
            if !num.is_finite() {
                return Err(ApiError::Invalid("DTPJ 运行时数值包含非有限数"));
            }
            if num.fract() == 0.0
                && num >= (i64::MIN as f64)
                && num <= (i64::MAX as f64)
                && (num as i64 as f64) == num
            {
                Ok(serde_json::Value::Number(serde_json::Number::from(
                    num as i64,
                )))
            } else {
                serde_json::Number::from_f64(num)
                    .map(serde_json::Value::Number)
                    .ok_or(ApiError::Invalid("DTPJ 运行时数值包含非有限数"))
            }
        }
        RuntimeKind::Text => Ok(serde_json::Value::String(
            rv.text().unwrap_or_default().to_owned(),
        )),
        RuntimeKind::List => {
            let mut out = Vec::new();
            if let Some(items) = rv.items() {
                out.reserve(items.len());
                for item in items {
                    out.push(runtime_value_to_json(item, depth + 1, node_budget)?);
                }
            }
            Ok(serde_json::Value::Array(out))
        }
        RuntimeKind::Fields => {
            let mut map = serde_json::Map::new();
            if let Some(fields) = rv.fields() {
                for entry in fields {
                    let val = runtime_value_to_json(entry.value(), depth + 1, node_budget)?;
                    map.insert(entry.name().to_owned(), val);
                }
            }
            Ok(serde_json::Value::Object(map))
        }
        _ => Ok(serde_json::Value::Null),
    }
}

fn json_to_runtime_value<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    value: &serde_json::Value,
    depth: usize,
    node_budget: &mut usize,
) -> Result<WIPOffset<RuntimeValue<'a>>, ApiError> {
    if depth > MAX_RUNTIME_VALUE_DEPTH {
        return Err(ApiError::Invalid("DTPJ 运行时数据嵌套深度超出安全上限"));
    }
    *node_budget = node_budget.saturating_add(1);
    if *node_budget > MAX_RUNTIME_VALUE_NODES {
        return Err(ApiError::Invalid("DTPJ 运行时数据节点数量超出安全上限"));
    }
    match value {
        serde_json::Value::Null => Ok(RuntimeValue::create(
            fbb,
            &RuntimeValueArgs {
                kind: RuntimeKind::Null,
                ..RuntimeValueArgs::default()
            },
        )),
        serde_json::Value::Bool(b) => Ok(RuntimeValue::create(
            fbb,
            &RuntimeValueArgs {
                kind: RuntimeKind::Boolean,
                boolean: *b,
                ..RuntimeValueArgs::default()
            },
        )),
        serde_json::Value::Number(n) => {
            let num = n
                .as_f64()
                .filter(|v| v.is_finite())
                .ok_or(ApiError::Invalid("DTPJ 运行时数值包含非有限数"))?;
            Ok(RuntimeValue::create(
                fbb,
                &RuntimeValueArgs {
                    kind: RuntimeKind::Number,
                    number: num,
                    ..RuntimeValueArgs::default()
                },
            ))
        }
        serde_json::Value::String(s) => {
            let text = fbb.create_string(s);
            Ok(RuntimeValue::create(
                fbb,
                &RuntimeValueArgs {
                    kind: RuntimeKind::Text,
                    text: Some(text),
                    ..RuntimeValueArgs::default()
                },
            ))
        }
        serde_json::Value::Array(items) => {
            let mut offsets = Vec::with_capacity(items.len());
            for item in items {
                offsets.push(json_to_runtime_value(fbb, item, depth + 1, node_budget)?);
            }
            let vec_off = fbb.create_vector(&offsets);
            Ok(RuntimeValue::create(
                fbb,
                &RuntimeValueArgs {
                    kind: RuntimeKind::List,
                    items: Some(vec_off),
                    ..RuntimeValueArgs::default()
                },
            ))
        }
        serde_json::Value::Object(map) => {
            let mut field_offsets = Vec::with_capacity(map.len());
            for (key, val) in map {
                let name_off = fbb.create_string(key);
                let val_off = json_to_runtime_value(fbb, val, depth + 1, node_budget)?;
                field_offsets.push(RuntimeField::create(
                    fbb,
                    &RuntimeFieldArgs {
                        name: Some(name_off),
                        value: Some(val_off),
                    },
                ));
            }
            let fields_off = fbb.create_vector(&field_offsets);
            Ok(RuntimeValue::create(
                fbb,
                &RuntimeValueArgs {
                    kind: RuntimeKind::Fields,
                    fields: Some(fields_off),
                    ..RuntimeValueArgs::default()
                },
            ))
        }
    }
}

/// Marker written onto server-synthesized `DTPJ` `runtime` stubs created when a board only had a
/// binary `DTCD` `canvas_snapshot` (e.g. a freshly instantiated template project before its first
/// editor save). Frontend `decodePublishedProject` merges stub overlays onto the decoded `DTCD`
/// scene and strips this flag instead of discarding `DTCD` layers.
const RUNTIME_DTCD_STUB_KEY: &str = "__dtcdRuntimeStub";

fn default_runtime_scene_for_board(dtcd_bytes: &[u8]) -> serde_json::Value {
    let view = decode_canvas_document(dtcd_bytes)
        .ok()
        .map(|decoded| match decoded.document.active_board.view {
            SceneView::Scene => "3d",
            SceneView::Board => "board",
        })
        .unwrap_or("board");
    let mut obj = serde_json::Map::new();
    obj.insert(
        "view".to_owned(),
        serde_json::Value::String(view.to_owned()),
    );
    obj.insert("cuboids".to_owned(), serde_json::Value::Array(Vec::new()));
    obj.insert(
        RUNTIME_DTCD_STUB_KEY.to_owned(),
        serde_json::Value::Bool(true),
    );
    serde_json::Value::Object(obj)
}

/// Extracts board metadata and per-board JSON runtime scenes from a `DTPJ` snapshot.
pub(crate) fn extract_dtpj_runtime_json(
    src_bytes: &[u8],
) -> Result<(Vec<DtpjBoardMeta>, Vec<serde_json::Value>), ApiError> {
    let src = validate_dtpj(src_bytes)?;
    let boards_meta: Vec<DtpjBoardMeta> = src
        .boards()
        .iter()
        .map(|board| DtpjBoardMeta {
            id: board.id().to_owned(),
            name: board.name().to_owned(),
        })
        .collect();

    let mut runtimes = Vec::with_capacity(src.boards().len());
    let mut node_budget = 0_usize;
    if let Some(items) = src.runtime() {
        for rv in items {
            runtimes.push(runtime_value_to_json(rv, 2, &mut node_budget)?);
        }
    }
    while runtimes.len() < src.boards().len() {
        let board = src.boards().get(runtimes.len());
        runtimes.push(default_runtime_scene_for_board(
            board.canvas_snapshot().bytes(),
        ));
    }
    Ok((boards_meta, runtimes))
}

/// Atomically mutates the `runtime` JSON scenes inside a `DTPJ` snapshot while preserving
/// every board's `DTCD` binary snapshot, textures, deployment settings, and asset refs.
pub(crate) fn rewrite_dtpj_runtime_json<T, F>(
    src_bytes: &[u8],
    draft_revision_override: &str,
    mutate: F,
) -> Result<(Vec<u8>, T), ApiError>
where
    F: FnOnce(&[DtpjBoardMeta], &mut Vec<serde_json::Value>) -> Result<T, ApiError>,
{
    rewrite_dtpj_runtime_json_inner(src_bytes, draft_revision_override, false, mutate)
}

fn rewrite_dtpj_runtime_json_inner<T, F>(
    src_bytes: &[u8],
    draft_revision_override: &str,
    strip_guest_password: bool,
    mutate: F,
) -> Result<(Vec<u8>, T), ApiError>
where
    F: FnOnce(&[DtpjBoardMeta], &mut Vec<serde_json::Value>) -> Result<T, ApiError>,
{
    let src = validate_dtpj(src_bytes)?;
    let (boards_meta, mut runtimes) = extract_dtpj_runtime_json(src_bytes)?;
    let outcome = mutate(&boards_meta, &mut runtimes)?;

    let mut fbb = FlatBufferBuilder::new();
    let mut board_offsets = Vec::with_capacity(src.boards().len());
    for board in src.boards() {
        let tex_off = board.textures().map(|textures| {
            let items: Vec<_> = textures
                .iter()
                .map(|tex| {
                    let k = fbb.create_string(tex.key());
                    let u = fbb.create_string(tex.url());
                    TextureAsset::create(
                        &mut fbb,
                        &TextureAssetArgs {
                            key: Some(k),
                            url: Some(u),
                        },
                    )
                })
                .collect();
            fbb.create_vector(&items)
        });
        let id_off = fbb.create_string(board.id());
        let name_off = fbb.create_string(board.name());
        let snap_off = fbb.create_vector(board.canvas_snapshot().bytes());
        board_offsets.push(PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(id_off),
                name: Some(name_off),
                canvas_snapshot: Some(snap_off),
                textures: tex_off,
            },
        ));
    }

    let mut encode_budget = 0_usize;
    let mut runtime_offsets = Vec::with_capacity(runtimes.len());
    for scene_val in &runtimes {
        runtime_offsets.push(json_to_runtime_value(
            &mut fbb,
            scene_val,
            2,
            &mut encode_budget,
        )?);
    }
    let runtime_off = Some(fbb.create_vector(&runtime_offsets));

    let deployment_off = src.deployment().map(|dep| {
        if strip_guest_password {
            let mut owned = deployment_to_owned(&dep);
            owned.guest_password = None;
            encode_owned_deployment(&mut fbb, &owned)
        } else {
            copy_deployment(&mut fbb, &dep)
        }
    });
    let assets_off = src.assets().map(|assets| {
        let copied: Vec<_> = assets
            .iter()
            .map(|asset| {
                let key = fbb.create_string(asset.key());
                let url = fbb.create_string(asset.url());
                let mime_type = asset.mime_type().map(|m| fbb.create_string(m));
                let sha256 = asset.sha256().map(|s| fbb.create_string(s));
                PublishedAssetRef::create(
                    &mut fbb,
                    &PublishedAssetRefArgs {
                        key: Some(key),
                        url: Some(url),
                        mime_type,
                        byte_len: asset.byte_len(),
                        sha256,
                    },
                )
            })
            .collect();
        fbb.create_vector(&copied)
    });

    let name_off = fbb.create_string(src.name());
    let boards_off = fbb.create_vector(&board_offsets);
    let project_id_off = src.project_id().map(|s| fbb.create_string(s));
    let draft_rev_off = Some(fbb.create_string(draft_revision_override));
    let pub_slug_off = src.published_slug().map(|s| fbb.create_string(s));
    let pub_rev_off = src.published_revision().map(|s| fbb.create_string(s));

    let root = PublishedProject::create(
        &mut fbb,
        &PublishedProjectArgs {
            name: Some(name_off),
            boards: Some(boards_off),
            draft_revision: draft_rev_off,
            runtime: runtime_off,
            project_id: project_id_off,
            published_slug: pub_slug_off,
            published_revision: pub_rev_off,
            exported_at_ms: src.exported_at_ms(),
            deployment: deployment_off,
            assets: assets_off,
        },
    );
    finish_published_project_buffer(&mut fbb, root);
    let out = fbb.finished_data().to_vec();
    let _ = validate_dtpj(&out)?;
    Ok((out, outcome))
}

const PUBLIC_SECRET_KEYS_CANONICAL: &[&str] = &[
    "password",
    "passwd",
    "pass",
    "pwd",
    "dbpassword",
    "token",
    "accesstoken",
    "refreshtoken",
    "bearertoken",
    "idtoken",
    "authtoken",
    "tokensecret",
    "orgtoken",
    "secret",
    "secretkey",
    "sharedsecret",
    "hmacsecret",
    "jwtsecret",
    "oauthtoken",
    "oauthtokensecret",
    "clientsecret",
    "webhooksecret",
    "appsecret",
    "accesskey",
    "appkey",
    "privatekey",
    "privatekeypem",
    "clientkey",
    "tlskey",
    "sshkey",
    "cacert",
    "cert",
    "pem",
    "signingkey",
    "apikey",
    "xapikey",
    "consumerkey",
    "consumersecret",
    "authorization",
    "proxyauthorization",
    "cookie",
    "setcookie",
    "headervalue",
    "auth",
    "authheader",
    "authconfig",
    "basicauth",
    "credentials",
    "credential",
    "headers",
    "headerlist",
    "requestheaders",
    "extraheaders",
    "customheaders",
    "variables",
    "prescript",
    "postscript",
    "sqlitebytes",
    "sqlitebase64",
    "connectionstring",
    "connstr",
    "dsn",
    "jdbcurl",
    "mongouri",
    "redisurl",
    "dburl",
    "baseurl",
    "apiurl",
    "webhookurl",
    "writebackurl",
    "wsurl",
    "sourceurl",
    "serverurl",
    "bridgeurl",
    "urltemplate",
    "host",
    "hostname",
    "dbhost",
    "addr",
    "address",
    "ip",
    "server",
    "port",
    "dbport",
    "username",
    "user",
    "dbuser",
    "sql",
    "rawsql",
    "sqlquery",
    "flux",
    "fluxquery",
    "query",
    "querytext",
    "statement",
    "endpoint",
    "uri",
    "url",
];

fn canonical_key(key: &str) -> String {
    key.trim()
        .bytes()
        .filter(|b| !matches!(b, b'_' | b'-' | b' ' | b'.'))
        .map(|b| b.to_ascii_lowercase() as char)
        .collect()
}

fn is_sensitive_public_key(key: &str) -> bool {
    let norm = canonical_key(key);
    PUBLIC_SECRET_KEYS_CANONICAL.iter().any(|k| *k == norm)
}

fn is_sensitive_header_name(name: &str) -> bool {
    let norm = canonical_key(name);
    norm.contains("auth")
        || norm.contains("cookie")
        || norm.contains("token")
        || norm.contains("secret")
        || norm.contains("apikey")
        || norm.contains("signature")
        || norm.contains("key")
}

fn sanitize_public_json_map(map: &mut serde_json::Map<String, serde_json::Value>) {
    // Redact `{ key/name: "Authorization", value: "Bearer ..." }` style header-pair objects.
    let pair_name = map
        .get("key")
        .or_else(|| map.get("name"))
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    if let Some(name) = pair_name
        && map.contains_key("value")
        && is_sensitive_header_name(&name)
    {
        map.remove("value");
    }

    let keys_to_remove: Vec<String> = map
        .keys()
        .filter(|k| is_sensitive_public_key(k))
        .cloned()
        .collect();
    for key in keys_to_remove {
        map.remove(&key);
    }
    for value in map.values_mut() {
        sanitize_public_json_value(value);
    }
}

fn sanitize_public_json_value(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => sanitize_public_json_map(map),
        serde_json::Value::Array(items) => {
            for item in items {
                sanitize_public_json_value(item);
            }
        }
        _ => {}
    }
}

fn sanitize_public_data_source(source: &mut serde_json::Value) {
    let Some(obj) = source.as_object_mut() else {
        return;
    };
    let source_type = obj
        .get("connectorType")
        .or_else(|| obj.get("type"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();

    let preserved_endpoint =
        if source_type == "postmessage" || source_type == "static" || source_type == "json" {
            obj.get("endpoint")
                .and_then(serde_json::Value::as_str)
                .filter(|ep| !ep.contains('?') && !ep.contains('@'))
                .map(str::to_owned)
        } else {
            None
        };

    // Recursively strip sensitive keys from EVERY field of the data source (including sibling
    // objects like `options`, `credentials`, `db`, `http`, `extra`, `config`, `body`, `tables`).
    sanitize_public_json_map(obj);

    obj.insert(
        "endpoint".to_owned(),
        serde_json::Value::String(preserved_endpoint.unwrap_or_default()),
    );
    obj.insert(
        "_sanitizedForPublic".to_owned(),
        serde_json::Value::Bool(true),
    );
}

fn sanitize_writeback_interactions(interactions: &mut [serde_json::Value]) {
    for item in interactions {
        let is_wb = item
            .as_object()
            .and_then(|o| o.get("action").or_else(|| o.get("type")))
            .and_then(serde_json::Value::as_str)
            .is_some_and(|a| a.trim().eq_ignore_ascii_case("writeback"));
        if is_wb {
            sanitize_public_json_value(item);
        }
    }
}

/// Strips database credentials, API tokens, signing keys, auth headers, SQLite bytes, internal
/// host/port settings, raw SQL/Flux queries, and plaintext visitor/guest passwords from public
/// `DTPJ` snapshots while preserving board snapshots, assets, `guest_password_required`, and safe
/// table schema / refresh metadata.
pub(crate) fn sanitize_dtpj_for_public_viewer(src_bytes: &[u8]) -> Result<Vec<u8>, ApiError> {
    let src = validate_dtpj(src_bytes)?;
    let draft_rev = src.draft_revision().unwrap_or("").to_owned();
    let (sanitized, ()) =
        rewrite_dtpj_runtime_json_inner(src_bytes, &draft_rev, true, |_meta, runtimes| {
            for scene_val in runtimes.iter_mut() {
                let Some(scene_obj) = scene_val.as_object_mut() else {
                    continue;
                };
                if let Some(sources) = scene_obj
                    .get_mut("dataSources")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for source in sources {
                        sanitize_public_data_source(source);
                    }
                }
                if let Some(writebacks) = scene_obj
                    .get_mut("writebackEndpoints")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for ep in writebacks {
                        sanitize_public_json_value(ep);
                    }
                }
                if let Some(interactions) = scene_obj
                    .get_mut("interactions")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    sanitize_writeback_interactions(interactions);
                }
                if let Some(cuboids) = scene_obj
                    .get_mut("cuboids")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for cuboid in cuboids {
                        if let Some(interactions) = cuboid
                            .as_object_mut()
                            .and_then(|c| c.get_mut("interactions"))
                            .and_then(serde_json::Value::as_array_mut)
                        {
                            sanitize_writeback_interactions(interactions);
                        }
                    }
                }
                if let Some(ps) = scene_obj
                    .get_mut("projectSettings")
                    .and_then(serde_json::Value::as_object_mut)
                {
                    if let Some(sources) = ps
                        .get_mut("dataSources")
                        .and_then(serde_json::Value::as_array_mut)
                    {
                        for source in sources {
                            sanitize_public_data_source(source);
                        }
                    }
                    // Never expose saved DB/API connection history to public viewers (DEF-DATA-01).
                    ps.remove("connectionHistory");
                    if let Some(writebacks) = ps
                        .get_mut("writebackEndpoints")
                        .and_then(serde_json::Value::as_array_mut)
                    {
                        for ep in writebacks {
                            sanitize_public_json_value(ep);
                        }
                    }
                    if let Some(visitor_cfg) = ps
                        .get_mut("visitorConfig")
                        .and_then(serde_json::Value::as_object_mut)
                    {
                        let strip_keys: Vec<String> = visitor_cfg
                            .keys()
                            .filter(|k| {
                                matches!(
                                    canonical_key(k).as_str(),
                                    "password" | "passwd" | "pass" | "pwd" | "guestpassword"
                                )
                            })
                            .cloned()
                            .collect();
                        for key in strip_keys {
                            visitor_cfg.remove(&key);
                        }
                    }
                }
            }
            Ok(())
        })?;
    Ok(sanitized)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::{
        DeploymentSettingsOwned, MAX_ASSET_URL_BYTES, MAX_RASTER_DATA_URI_BYTES,
        build_default_dtpj, build_dtpj_from_board_docs, build_dtpj_summary, empty_canvas_document,
        is_blocked_test_imagery_url, is_safe_asset_url, parse_blocked_test_imagery_domains,
        rewrite_dtpj, validate_dtcd, validate_dtpj, validate_dtpj_for_production,
        validate_dtpj_for_production_with_domains,
    };
    use crate::{
        error::ApiError,
        published_project_generated::{
            PublishedBoard, PublishedBoardArgs, PublishedProject, PublishedProjectArgs,
            RuntimeField, RuntimeFieldArgs, RuntimeKind, RuntimeValue, RuntimeValueArgs,
            TextureAsset, TextureAssetArgs, finish_published_project_buffer,
        },
    };
    use digitaltwin_protocol::{encode_canvas_document, kit_generated as kit_wire};
    use digitaltwin_scene::{
        LayerNode, RenderMode, SceneView, TwinGisImageryProvider, TwinGisProjection, TwinNodeExt,
        TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
        TwinVideoFusionKind, WidgetCategory, WidgetConfig, WidgetStyle,
    };
    use flatbuffers::FlatBufferBuilder;

    #[test]
    fn validates_default_dtpj_and_preserves_boards_when_rewriting_render_mode() {
        let bytes = build_default_dtpj("proj-1", "测试项目", "rev-1");
        let parsed = validate_dtpj(&bytes).expect("valid DTPJ");
        assert_eq!(parsed.name(), "测试项目");
        assert_eq!(parsed.boards().len(), 1);
        let board = parsed.boards().get(0);
        let decoded = validate_dtcd(board.canvas_snapshot().bytes()).expect("valid DTCD");
        assert_eq!(decoded.document.mode, RenderMode::Editor);

        let deployment = DeploymentSettingsOwned {
            watermark_enabled: true,
            watermark_text: Some("内部演示".to_owned()),
            cloud_render_enabled: true,
            cloud_max_concurrency: 8,
            ..Default::default()
        };
        let published = rewrite_dtpj(
            &bytes,
            None,
            None,
            None,
            Some("slug-1"),
            Some("pub-1"),
            1_700_000_000_000,
            Some(RenderMode::Published),
            false,
            Some(&deployment),
        )
        .expect("rewrite DTPJ");
        let parsed_pub = validate_dtpj(&published).expect("valid rewritten DTPJ");
        assert_eq!(parsed_pub.published_slug(), Some("slug-1"));
        assert_eq!(parsed_pub.exported_at_ms(), 1_700_000_000_000);
        assert!(
            parsed_pub
                .deployment()
                .is_some_and(|d| d.watermark_enabled())
        );
        let pub_cd = validate_dtcd(parsed_pub.boards().get(0).canvas_snapshot().bytes())
            .expect("valid published DTCD");
        assert_eq!(pub_cd.document.mode, RenderMode::Published);
    }

    #[test]
    fn rejects_unsafe_urls_and_corrupt_buffers() {
        assert!(!is_safe_asset_url("javascript:alert(1)"));
        assert!(!is_safe_asset_url("data:image/svg+xml,<svg/>"));
        assert!(!is_safe_asset_url("file:///etc/passwd"));
        assert!(is_safe_asset_url("/api/project-assets/abc/image/png"));
        assert!(is_safe_asset_url("https://cdn.example.com/model.glb"));

        let empty_doc = super::empty_canvas_document("b1", "B1", SceneView::Board);
        let dtcd = encode_canvas_document(&empty_doc, &[], &[], &[], &[]);
        assert!(validate_dtcd(&dtcd).is_ok());
        assert!(validate_dtpj(b"not-dtpj").is_err());
    }

    #[test]
    fn allows_safe_raster_data_uris_up_to_4mib_and_keeps_2048_cap_for_other_urls() {
        assert!(!is_safe_asset_url(""));
        assert!(!is_safe_asset_url("   "));

        let large_png = format!("data:image/png;base64,{}", "A".repeat(4096));
        let large_webp = format!("data:image/webp;base64,{}", "B".repeat(8192));
        let large_jpeg_ci = format!("DATA:IMAGE/JPEG;base64,{}", "C".repeat(4096));
        assert!(large_png.len() > MAX_ASSET_URL_BYTES);
        assert!(is_safe_asset_url(&large_png));
        assert!(is_safe_asset_url(&large_webp));
        assert!(is_safe_asset_url(&large_jpeg_ci));
        assert!(is_safe_asset_url("data:image/jpg;base64,AAAA"));
        assert!(is_safe_asset_url("data:image/gif;base64,AAAA"));
        assert!(is_safe_asset_url("data:image/avif;base64,AAAA"));
        assert!(is_safe_asset_url("data:image/bmp;base64,AAAA"));

        let png_prefix = "data:image/png;base64,";
        let at_limit_png = format!(
            "{png_prefix}{}",
            "A".repeat(MAX_RASTER_DATA_URI_BYTES - png_prefix.len() - 2)
        );
        assert_eq!(at_limit_png.len(), MAX_RASTER_DATA_URI_BYTES - 2);
        assert!(is_safe_asset_url(&at_limit_png));

        let over_limit_png = format!(
            "{png_prefix}{}",
            "A".repeat(MAX_RASTER_DATA_URI_BYTES - png_prefix.len() + 2)
        );
        assert_eq!(over_limit_png.len(), MAX_RASTER_DATA_URI_BYTES + 2);
        assert!(!is_safe_asset_url(&over_limit_png));

        for bad_b64 in [
            "data:image/png;charset=utf-8,<script>alert(1)</script>",
            "data:image/png;charset=utf-8;base64,AAAA",
            "data:image/png;base64,",
            "data:image/png;base64,AAA",
            "data:image/png;base64,AA=A",
            "data:image/png;base64,iVBORw0KGgo=/",
        ] {
            assert!(
                !is_safe_asset_url(bad_b64),
                "expected invalid raster data URI to be rejected: {bad_b64:?}"
            );
        }

        assert!(!is_safe_asset_url("data:image/svg+xml;base64,PHN2Zz4="));
        assert!(!is_safe_asset_url(&format!(
            "DATA:IMAGE/SVG+XML;base64,{}",
            "A".repeat(4096)
        )));
        assert!(!is_safe_asset_url(
            "data:text/html,<script>alert(1)</script>"
        ));
        assert!(!is_safe_asset_url(&format!(
            "data:text/plain;base64,{}",
            "A".repeat(4096)
        )));

        let https_prefix = "https://cdn.example.com/";
        let at_limit_https = format!(
            "{https_prefix}{}",
            "a".repeat(MAX_ASSET_URL_BYTES - https_prefix.len())
        );
        let over_limit_https = format!(
            "{https_prefix}{}",
            "a".repeat(MAX_ASSET_URL_BYTES - https_prefix.len() + 1)
        );
        assert!(is_safe_asset_url(&at_limit_https));
        assert!(!is_safe_asset_url(&over_limit_https));

        let rel_prefix = "/api/project-assets/";
        let over_limit_rel = format!(
            "{rel_prefix}{}",
            "a".repeat(MAX_ASSET_URL_BYTES - rel_prefix.len() + 1)
        );
        assert!(!is_safe_asset_url(&over_limit_rel));
    }

    #[test]
    fn validate_dtpj_accepts_large_cover_data_url_texture_and_negative_wrapper_rotation() {
        let mut doc = empty_canvas_document("b-cover", "封面看板", SceneView::Board);
        let style = WidgetStyle {
            opacity: 0.7,
            border_width: 4.0,
            rotate_x_deg: 12.0,
            rotate_y_deg: -8.0,
            ..Default::default()
        };
        let widget_config = WidgetConfig {
            mouse_through: true,
            ..Default::default()
        };
        doc.active_board.layers.push(LayerNode {
            id: "wt-cover".to_owned(),
            name: "鲸孪生".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-whaletwin".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [8.0, 1.0, 5.0],
            color: [0.2, 0.5, 0.8],
            hidden: false,
            locked: false,
            style,
            widget_config,
            has_chart: false,
            twin_scene: Some(Box::new(
                empty_canvas_document("wt-scene", "3D", SceneView::Scene).active_board,
            )),
            node_ext: None,
        });
        let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[]);

        let build_with_texture = |tex_url: &str| {
            let mut fbb = FlatBufferBuilder::new();
            let k = fbb.create_string(tex_url);
            let u = fbb.create_string(tex_url);
            let tex = TextureAsset::create(
                &mut fbb,
                &TextureAssetArgs {
                    key: Some(k),
                    url: Some(u),
                },
            );
            let tex_vec = fbb.create_vector(&[tex]);
            let bid = fbb.create_string("b-cover");
            let bname = fbb.create_string("封面看板");
            let bsnap = fbb.create_vector(&dtcd);
            let board = PublishedBoard::create(
                &mut fbb,
                &PublishedBoardArgs {
                    id: Some(bid),
                    name: Some(bname),
                    canvas_snapshot: Some(bsnap),
                    textures: Some(tex_vec),
                },
            );
            let boards = fbb.create_vector(&[board]);
            let pname = fbb.create_string("封面测试项目");
            let root = PublishedProject::create(
                &mut fbb,
                &PublishedProjectArgs {
                    name: Some(pname),
                    boards: Some(boards),
                    draft_revision: None,
                    runtime: None,
                    project_id: None,
                    published_slug: None,
                    published_revision: None,
                    exported_at_ms: 0,
                    deployment: None,
                    assets: None,
                },
            );
            finish_published_project_buffer(&mut fbb, root);
            fbb.finished_data().to_vec()
        };

        let large_png = format!("data:image/png;base64,{}", "A".repeat(4096));
        let valid_dtpj = build_with_texture(&large_png);
        let parsed = validate_dtpj(&valid_dtpj).expect("large PNG data URI cover must be valid");
        let parsed_tex = parsed
            .boards()
            .get(0)
            .textures()
            .expect("textures vector present")
            .get(0);
        assert_eq!(parsed_tex.url(), large_png);

        let svg_dtpj = build_with_texture("data:image/svg+xml;base64,PHN2Zz4=");
        assert!(matches!(
            validate_dtpj(&svg_dtpj),
            Err(ApiError::Invalid("看板贴图资源地址无效"))
        ));

        let oversized_png = format!(
            "data:image/png;base64,{}",
            "A".repeat(MAX_RASTER_DATA_URI_BYTES)
        );
        let oversized_dtpj = build_with_texture(&oversized_png);
        assert!(matches!(
            validate_dtpj(&oversized_dtpj),
            Err(ApiError::Invalid("看板贴图资源地址无效"))
        ));
    }

    #[test]
    fn build_dtpj_summary_keeps_board0_and_strips_heavy_fields() {
        let mut doc0 = empty_canvas_document("b0", "主看板", SceneView::Board);
        doc0.active_board.settings.width_px = 2560.0;
        doc0.active_board.layers.push(LayerNode {
            id: "layer-1".to_owned(),
            name: "图表".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Chart,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 1.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: true,
            twin_scene: None,
            node_ext: None,
        });
        doc0.active_board.twin_scene_doc = Some(TwinSceneDocument::default());
        doc0.foreboard = Some(empty_canvas_document("fore", "前景", SceneView::Board).active_board);
        doc0.backboard = Some(empty_canvas_document("back", "背景", SceneView::Board).active_board);
        let mut chart_fbb = FlatBufferBuilder::new();
        let chart_style = digitaltwin_protocol::chart_generated::ChartStyle::create(
            &mut chart_fbb,
            &digitaltwin_protocol::chart_generated::ChartStyleArgs::default(),
        );
        let chart_root = digitaltwin_protocol::chart_generated::ChartSnapshot::create(
            &mut chart_fbb,
            &digitaltwin_protocol::chart_generated::ChartSnapshotArgs {
                layout: digitaltwin_protocol::chart_generated::ChartLayout::Columns,
                style: Some(chart_style),
                ..Default::default()
            },
        );
        digitaltwin_protocol::chart_generated::finish_chart_snapshot_buffer(
            &mut chart_fbb,
            chart_root,
        );

        let mut kit_fbb = FlatBufferBuilder::new();
        let kit_root = kit_wire::KitSnapshot::create(
            &mut kit_fbb,
            &kit_wire::KitSnapshotArgs {
                kind: kit_wire::KitKind::Panel,
                ..Default::default()
            },
        );
        kit_wire::finish_kit_snapshot_buffer(&mut kit_fbb, kit_root);

        let dtcd0 = encode_canvas_document(
            &doc0,
            &[("layer-1", chart_fbb.finished_data())],
            &[],
            &[],
            &[("layer-1", kit_fbb.finished_data())],
        );

        let doc1 = empty_canvas_document("b1", "副看板", SceneView::Scene);
        let dtcd1 = encode_canvas_document(&doc1, &[], &[], &[], &[]);

        let mut fbb = FlatBufferBuilder::new();
        let b0_id = fbb.create_string("b0");
        let b0_name = fbb.create_string("主看板");
        let b0_snap = fbb.create_vector(&dtcd0);
        let b0 = PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(b0_id),
                name: Some(b0_name),
                canvas_snapshot: Some(b0_snap),
                textures: None,
            },
        );
        let b1_id = fbb.create_string("b1");
        let b1_name = fbb.create_string("副看板");
        let b1_snap = fbb.create_vector(&dtcd1);
        let b1 = PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(b1_id),
                name: Some(b1_name),
                canvas_snapshot: Some(b1_snap),
                textures: None,
            },
        );
        let boards = fbb.create_vector(&[b0, b1]);
        let rv = RuntimeValue::create(
            &mut fbb,
            &RuntimeValueArgs {
                kind: RuntimeKind::Null,
                ..Default::default()
            },
        );
        let runtime = fbb.create_vector(&[rv]);
        let pname = fbb.create_string("多看板项目");
        let pid = fbb.create_string("proj-multi");
        let rev = fbb.create_string("rev-multi");
        let root = PublishedProject::create(
            &mut fbb,
            &PublishedProjectArgs {
                name: Some(pname),
                boards: Some(boards),
                draft_revision: Some(rev),
                runtime: Some(runtime),
                project_id: Some(pid),
                published_slug: None,
                published_revision: None,
                exported_at_ms: 0,
                deployment: None,
                assets: None,
            },
        );
        finish_published_project_buffer(&mut fbb, root);

        let summary_bytes = build_dtpj_summary(fbb.finished_data()).expect("summary DTPJ");
        let summary = validate_dtpj(&summary_bytes).expect("valid summary DTPJ");
        assert_eq!(summary.boards().len(), 1);
        assert!(summary.runtime().is_none());
        assert!(summary.assets().is_none());
        assert!(summary.deployment().is_none());
        assert_eq!(summary.project_id(), Some("proj-multi"));
        assert_eq!(summary.draft_revision(), Some("rev-multi"));

        let decoded0 = validate_dtcd(summary.boards().get(0).canvas_snapshot().bytes())
            .expect("valid summary DTCD");
        assert!(decoded0.document.foreboard.is_none());
        assert!(decoded0.document.backboard.is_none());
        assert!(decoded0.chart_blobs.is_empty());
        assert!(decoded0.kit_blobs.is_empty());
        assert_eq!(decoded0.document.active_board.settings.width_px, 2560.0);
        assert_eq!(decoded0.document.active_board.layers.len(), 1);
        assert!(decoded0.document.active_board.twin_scene_doc.is_some());
    }

    #[test]
    fn validates_custom_slug_redirect_url_and_extended_deployment_fields() {
        assert_eq!(
            super::validate_custom_slug("park-3d_demo").expect("valid slug"),
            "park-3d_demo"
        );
        assert!(super::validate_custom_slug("").is_err());
        assert!(super::validate_custom_slug("bad/slug").is_err());
        assert!(super::validate_custom_slug("pkg").is_err());
        assert!(super::validate_custom_slug("main.js").is_err());
        assert!(super::validate_custom_slug(&"a".repeat(81)).is_err());

        assert!(super::is_safe_redirect_or_http_url("/fallback"));
        assert!(super::is_safe_redirect_or_http_url(
            "https://example.com/overflow"
        ));
        assert!(!super::is_safe_redirect_or_http_url("//evil.com"));
        assert!(!super::is_safe_redirect_or_http_url("javascript:alert(1)"));

        let draft = build_default_dtpj("proj-ext", "扩展部署测试", "rev-ext");
        let deployment = DeploymentSettingsOwned {
            validity_mode: 1,
            expires_at_ms: 1_900_000_000_000,
            custom_slug: Some("custom-twin-01".to_owned()),
            cloud_render_enabled: true,
            cloud_max_concurrency: 12,
            cloud_overflow_url: Some("/fallback".to_owned()),
            cloud_quality: 2,
            cloud_resolution: Some("1920x1080".to_owned()),
            cloud_aspect: Some("16:9".to_owned()),
            ..Default::default()
        };
        let encoded = rewrite_dtpj(
            &draft,
            None,
            None,
            None,
            Some("custom-twin-01"),
            Some("pub-ext"),
            1_700_000_000_000,
            Some(RenderMode::Published),
            false,
            Some(&deployment),
        )
        .expect("rewrite with extended deployment");

        let parsed = validate_dtpj(&encoded).expect("valid DTPJ with extended deployment");
        let dep = parsed.deployment().expect("deployment present");
        assert_eq!(dep.validity_mode().0, 1);
        assert_eq!(dep.cloud_quality().0, 2);
        assert_eq!(dep.cloud_resolution(), Some("1920x1080"));
        assert_eq!(dep.cloud_aspect(), Some("16:9"));
        assert_eq!(dep.cloud_overflow_url(), Some("/fallback"));
        assert_eq!(dep.custom_slug(), Some("custom-twin-01"));

        let bad_csp_dep = DeploymentSettingsOwned {
            access_mode: 2,
            iframe_whitelist: vec!["https://a.com; script-src *".to_owned()],
            ..Default::default()
        };
        let bad_csp_bytes = rewrite_dtpj(
            &draft,
            None,
            None,
            None,
            Some("bad-csp"),
            None,
            1_700_000_000_000,
            Some(RenderMode::Published),
            false,
            Some(&bad_csp_dep),
        )
        .expect("encode bad csp DTPJ");
        assert!(
            validate_dtpj(&bad_csp_bytes).is_err(),
            "iframe_whitelist with whitespace or ';' must fail fast in validate_deployment_settings"
        );
        assert!(!super::is_safe_csp_origin("https://a.com; script-src *"));
        assert!(!super::is_safe_csp_origin("https://a.com https://b.com"));
        assert!(!super::is_safe_csp_origin("https://"));
        assert!(!super::is_safe_csp_origin("javascript:alert(1)"));
        assert!(super::is_safe_csp_origin("https://trusted.local:8443"));
    }

    fn make_gis_imagery_payload(
        is_test_imagery: bool,
        url_template: Option<&str>,
    ) -> TwinNodePayload {
        TwinNodePayload::GisImagery {
            provider: TwinGisImageryProvider::UrlTemplate,
            preset_id: None,
            url_template: url_template.map(str::to_owned),
            wmts_layer: None,
            wmts_style: None,
            wmts_tile_matrix_set: None,
            asset_id: None,
            projection: TwinGisProjection::WebMercator,
            max_lod: 18,
            level0_tiles_x: 1,
            level0_tiles_y: 1,
            west_deg: -180.0,
            south_deg: -85.0,
            east_deg: 180.0,
            north_deg: 85.0,
            opacity: 1.0,
            brightness: 1.0,
            contrast: 1.0,
            hue: 0.0,
            saturation: 1.0,
            is_test_imagery,
        }
    }

    #[test]
    fn b7_allows_drafts_but_blocks_test_imagery_for_production() {
        // 1. Root TwinSceneDocument node with is_test_imagery == true:
        //    draft validation (validate_dtcd / validate_dtpj) passes; production validation rejects.
        let mut root_flag_doc = empty_canvas_document("b-flag", "测试底图看板", SceneView::Scene);
        let mut twin_flag = TwinSceneDocument::default();
        twin_flag.nodes.push(TwinSceneNode {
            id: "gis-test-flag".to_owned(),
            name: "测试影像底图".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(make_gis_imagery_payload(true, None)),
            ..TwinSceneNode::default()
        });
        root_flag_doc.active_board.twin_scene_doc = Some(twin_flag);
        let root_flag_dtcd = encode_canvas_document(&root_flag_doc, &[], &[], &[], &[]);
        assert!(validate_dtcd(&root_flag_dtcd).is_ok());

        let root_flag_dtpj = build_dtpj_from_board_docs(
            "B7测试项目",
            &[("b-flag", "测试底图看板", &root_flag_doc)],
            Some("proj-b7-1"),
            Some("rev-1"),
        );
        assert!(validate_dtpj(&root_flag_dtpj).is_ok());
        let err = validate_dtpj_for_production(&root_flag_dtpj)
            .expect_err("production must reject is_test_imagery == true");
        assert!(
            matches!(err, ApiError::InvalidDetail(ref msg) if msg.contains("B7") && msg.contains("测试影像禁止用于生产发布或部署导出")),
            "unexpected error: {err}"
        );

        // 2. Root GIS imagery node with extra_props["isTestImagery"] == Bool(true)
        let mut camel_doc = empty_canvas_document("b-camel", "测试Flag看板", SceneView::Scene);
        let mut camel_props = BTreeMap::new();
        camel_props.insert("isTestImagery".to_owned(), TwinPropValue::Bool(true));
        let mut twin_camel = TwinSceneDocument::default();
        twin_camel.nodes.push(TwinSceneNode {
            id: "gis-test-camel".to_owned(),
            name: "测试标志底图".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(make_gis_imagery_payload(
                false,
                Some("https://tiles.example.com/{z}/{x}/{y}.png"),
            )),
            extra_props: camel_props,
            ..TwinSceneNode::default()
        });
        camel_doc.active_board.twin_scene_doc = Some(twin_camel);
        let camel_dtpj = build_dtpj_from_board_docs(
            "B7标志测试",
            &[("b-camel", "测试Flag看板", &camel_doc)],
            Some("proj-b7-2"),
            Some("rev-1"),
        );
        assert!(validate_dtpj(&camel_dtpj).is_ok());
        assert!(validate_dtpj_for_production(&camel_dtpj).is_err());

        // 3. Nested layer.twin_scene -> layer.node_ext with extra_props["is-test-imagery"] == Bool(true)
        let mut nested_doc = empty_canvas_document("b-nested", "嵌套看板", SceneView::Board);
        let mut inner_stack =
            empty_canvas_document("twin-1", "鲸孪生", SceneView::Scene).active_board;
        let mut extra_props = BTreeMap::new();
        extra_props.insert("is-test-imagery".to_owned(), TwinPropValue::Bool(true));
        inner_stack.layers.push(LayerNode {
            id: "layer-gis-ext".to_owned(),
            name: "嵌套测试影像".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 1.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: Some(Box::new(TwinNodeExt {
                node_kind: Some(TwinNodeKind::GisImagery),
                material_id: None,
                payload: Some(make_gis_imagery_payload(false, None)),
                extra_props,
            })),
        });
        nested_doc.active_board.layers.push(LayerNode {
            id: "wt-wrapper".to_owned(),
            name: "鲸孪生".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-whaletwin".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [8.0, 1.0, 5.0],
            color: [0.2, 0.5, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: Some(Box::new(inner_stack)),
            node_ext: None,
        });
        let nested_dtpj = build_dtpj_from_board_docs(
            "B7嵌套测试",
            &[("b-nested", "嵌套看板", &nested_doc)],
            Some("proj-b7-3"),
            Some("rev-1"),
        );
        assert!(validate_dtpj(&nested_dtpj).is_ok());
        assert!(validate_dtpj_for_production(&nested_dtpj).is_err());

        // 4. Clean production GIS imagery + non-GIS VideoFusion with test flag must be allowed
        let mut clean_doc = empty_canvas_document("b-clean", "正式看板", SceneView::Scene);
        let mut twin_clean = TwinSceneDocument::default();
        twin_clean.nodes.push(TwinSceneNode {
            id: "gis-prod".to_owned(),
            name: "正式影像".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(make_gis_imagery_payload(
                false,
                Some("https://tiles.example.com/sat/{z}/{x}/{y}.png"),
            )),
            ..TwinSceneNode::default()
        });
        let mut video_props = BTreeMap::new();
        video_props.insert("isTestImagery".to_owned(), TwinPropValue::Bool(true));
        twin_clean.nodes.push(TwinSceneNode {
            id: "video-node".to_owned(),
            name: "视频融合".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: Vec::new(),
                fov: 45.0,
                size: [4.0, 3.0],
                near: 0.5,
                far: 100.0,
                depth_bias: 0.001,
                video_url: "https://media.example.com/video/sample.m3u8".to_owned(),
                alpha: 1.0,
                alpha_map_url: None,
                camera_pose: None,
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            extra_props: video_props,
            ..TwinSceneNode::default()
        });
        clean_doc.active_board.twin_scene_doc = Some(twin_clean);
        let clean_dtpj = build_dtpj_from_board_docs(
            "正式项目",
            &[("b-clean", "正式看板", &clean_doc)],
            Some("proj-b7-4"),
            Some("rev-1"),
        );
        assert!(validate_dtpj_for_production(&clean_dtpj).is_ok());

        // 5. Foreboard & backboard with test imagery must also be rejected in production
        let mut fore_doc = empty_canvas_document("b-main", "主看板", SceneView::Board);
        let mut fore_stack = empty_canvas_document("b-fore", "前景", SceneView::Scene).active_board;
        let mut fore_twin = TwinSceneDocument::default();
        fore_twin.nodes.push(TwinSceneNode {
            id: "fore-gis".to_owned(),
            name: "前景测试底图".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(make_gis_imagery_payload(true, None)),
            ..TwinSceneNode::default()
        });
        fore_stack.twin_scene_doc = Some(fore_twin);
        fore_doc.foreboard = Some(fore_stack);
        let fore_dtpj = build_dtpj_from_board_docs(
            "前景B7测试",
            &[("b-main", "主看板", &fore_doc)],
            Some("proj-b7-5"),
            Some("rev-1"),
        );
        assert!(validate_dtpj(&fore_dtpj).is_ok());
        assert!(validate_dtpj_for_production(&fore_dtpj).is_err());

        // 6. Backboard on second board with test imagery must also be rejected
        let clean_b0 = empty_canvas_document("b-clean-0", "看板1", SceneView::Board);
        let mut back_doc = empty_canvas_document("b-back-host", "看板2", SceneView::Board);
        let mut back_stack = empty_canvas_document("b-back", "背景", SceneView::Scene).active_board;
        let mut back_twin = TwinSceneDocument::default();
        back_twin.nodes.push(TwinSceneNode {
            id: "back-gis".to_owned(),
            name: "背景测试底图".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(make_gis_imagery_payload(true, None)),
            ..TwinSceneNode::default()
        });
        back_stack.twin_scene_doc = Some(back_twin);
        back_doc.backboard = Some(back_stack);
        let back_dtpj = build_dtpj_from_board_docs(
            "背景B7测试",
            &[
                ("b-clean-0", "看板1", &clean_b0),
                ("b-back-host", "看板2", &back_doc),
            ],
            Some("proj-b7-6"),
            Some("rev-1"),
        );
        assert!(validate_dtpj(&back_dtpj).is_ok());
        assert!(validate_dtpj_for_production(&back_dtpj).is_err());

        // 7. String/integer truthy flags ("true", "1", Int(1)) are caught; false/0 are allowed.

        for (flag_key, flag_val, should_block) in [
            ("isTestImagery", TwinPropValue::Str("true".to_owned()), true),
            (
                "is-test-imagery",
                TwinPropValue::Str("TRUE".to_owned()),
                true,
            ),
            ("isTestImagery", TwinPropValue::Str("1".to_owned()), true),
            ("is-test-imagery", TwinPropValue::Int(1), true),
            (
                "isTestImagery",
                TwinPropValue::Str("false".to_owned()),
                false,
            ),
            ("is-test-imagery", TwinPropValue::Int(0), false),
        ] {
            let mut flag_doc = empty_canvas_document("b-flag-alias", "标志别名", SceneView::Scene);
            let mut flag_props = BTreeMap::new();
            flag_props.insert(flag_key.to_owned(), flag_val);
            let mut flag_twin = TwinSceneDocument::default();
            flag_twin.nodes.push(TwinSceneNode {
                id: "gis-flag-alias".to_owned(),
                name: "标志别名底图".to_owned(),
                kind: TwinNodeKind::GisImagery,
                payload: Some(make_gis_imagery_payload(
                    false,
                    Some("https://tiles.example.com/{z}/{x}/{y}.png"),
                )),
                extra_props: flag_props,
                ..TwinSceneNode::default()
            });
            flag_doc.active_board.twin_scene_doc = Some(flag_twin);
            let flag_dtpj = build_dtpj_from_board_docs(
                "B7标志测试",
                &[("b-flag-alias", "标志别名", &flag_doc)],
                Some("proj-b7-8"),
                Some("rev-1"),
            );
            assert!(validate_dtpj(&flag_dtpj).is_ok());
            assert_eq!(
                validate_dtpj_for_production(&flag_dtpj).is_err(),
                should_block,
                "unexpected B7 result for {flag_key}"
            );
        }
    }

    #[test]
    fn b7_blocks_configured_test_imagery_domains_without_flagging_non_gis_nodes() {
        let domains = parse_blocked_test_imagery_domains(
            "https://Test-Tiles.Example.Test:8443/path, *.staging-gis.internal; test-tiles.example.test",
        );
        assert_eq!(
            domains,
            vec![
                "test-tiles.example.test".to_owned(),
                "staging-gis.internal".to_owned(),
            ]
        );
        assert!(is_blocked_test_imagery_url(
            "https://sub.test-tiles.example.test/tiles/{z}/{x}/{y}.png",
            &domains
        ));
        assert!(!is_blocked_test_imagery_url(
            "https://not-test-tiles.example.test/tiles/{z}/{x}/{y}.png",
            &domains
        ));
        assert!(!is_blocked_test_imagery_url(
            "resources/local_tile.png",
            &domains
        ));

        // 1. GIS imagery with url_template matching blocked domain is rejected when configured,
        //    and allowed when the blocklist is empty.
        let mut gis_doc = empty_canvas_document("b-dom", "黑名单域测试", SceneView::Scene);
        let mut gis_twin = TwinSceneDocument::default();
        gis_twin.nodes.push(TwinSceneNode {
            id: "gis-blocked-domain".to_owned(),
            name: "测试域底图".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(make_gis_imagery_payload(
                false,
                Some("https://CDN.STAGING-GIS.INTERNAL/tiles/{z}/{x}/{y}.png"),
            )),
            ..TwinSceneNode::default()
        });
        gis_doc.active_board.twin_scene_doc = Some(gis_twin);
        let gis_dtpj = build_dtpj_from_board_docs(
            "域名黑名单测试",
            &[("b-dom", "黑名单域测试", &gis_doc)],
            Some("proj-b7-dom"),
            Some("rev-1"),
        );
        assert!(validate_dtpj_for_production_with_domains(&gis_dtpj, &[]).is_ok());
        assert!(validate_dtpj_for_production_with_domains(&gis_dtpj, &domains).is_err());

        // 2. Non-GIS VideoFusion referencing the same blocked domain must still be allowed.
        let mut vf_doc = empty_canvas_document("b-vf-dom", "视频放行", SceneView::Scene);
        let mut vf_twin = TwinSceneDocument::default();
        vf_twin.nodes.push(TwinSceneNode {
            id: "vf-allowed".to_owned(),
            name: "监控融合".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: Vec::new(),
                fov: 45.0,
                size: [4.0, 3.0],
                near: 0.5,
                far: 100.0,
                depth_bias: 0.001,
                video_url: "https://test-tiles.example.test/hls/live.m3u8".to_owned(),
                alpha: 1.0,
                alpha_map_url: None,
                camera_pose: None,
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            ..TwinSceneNode::default()
        });
        vf_doc.active_board.twin_scene_doc = Some(vf_twin);
        let vf_dtpj = build_dtpj_from_board_docs(
            "视频放行项目",
            &[("b-vf-dom", "视频放行", &vf_doc)],
            Some("proj-b7-vf"),
            Some("rev-1"),
        );
        assert!(validate_dtpj_for_production_with_domains(&vf_dtpj, &domains).is_ok());
    }

    fn make_runtime_text<'a>(
        fbb: &mut FlatBufferBuilder<'a>,
        value: &str,
    ) -> flatbuffers::WIPOffset<RuntimeValue<'a>> {
        let text = fbb.create_string(value);
        RuntimeValue::create(
            fbb,
            &RuntimeValueArgs {
                kind: RuntimeKind::Text,
                text: Some(text),
                ..Default::default()
            },
        )
    }

    fn make_runtime_fields<'a>(
        fbb: &mut FlatBufferBuilder<'a>,
        entries: &[(&str, flatbuffers::WIPOffset<RuntimeValue<'a>>)],
    ) -> flatbuffers::WIPOffset<RuntimeValue<'a>> {
        let field_offsets: Vec<_> = entries
            .iter()
            .map(|(k, v)| {
                let name = fbb.create_string(k);
                RuntimeField::create(
                    fbb,
                    &RuntimeFieldArgs {
                        name: Some(name),
                        value: Some(*v),
                    },
                )
            })
            .collect();
        let fields = fbb.create_vector(&field_offsets);
        RuntimeValue::create(
            fbb,
            &RuntimeValueArgs {
                kind: RuntimeKind::Fields,
                fields: Some(fields),
                ..Default::default()
            },
        )
    }

    fn make_runtime_list<'a>(
        fbb: &mut FlatBufferBuilder<'a>,
        items: &[flatbuffers::WIPOffset<RuntimeValue<'a>>],
    ) -> flatbuffers::WIPOffset<RuntimeValue<'a>> {
        let vec = fbb.create_vector(items);
        RuntimeValue::create(
            fbb,
            &RuntimeValueArgs {
                kind: RuntimeKind::List,
                items: Some(vec),
                ..Default::default()
            },
        )
    }

    fn build_dtpj_with_runtime<'a, F>(build_runtime: F) -> Vec<u8>
    where
        F: FnOnce(&mut FlatBufferBuilder<'a>) -> flatbuffers::WIPOffset<RuntimeValue<'a>>,
    {
        let doc = empty_canvas_document("b-rt", "3D Kit", SceneView::Board);
        let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[]);
        let mut fbb = FlatBufferBuilder::new();
        let bid = fbb.create_string("b-rt");
        let bname = fbb.create_string("3D Kit");
        let bsnap = fbb.create_vector(&dtcd);
        let board = PublishedBoard::create(
            &mut fbb,
            &PublishedBoardArgs {
                id: Some(bid),
                name: Some(bname),
                canvas_snapshot: Some(bsnap),
                textures: None,
            },
        );
        let boards = fbb.create_vector(&[board]);
        let rv = build_runtime(&mut fbb);
        let runtime = fbb.create_vector(&[rv]);
        let pname = fbb.create_string("Deep Runtime Test");
        let pid = fbb.create_string("proj-deep-rt");
        let rev = fbb.create_string("rev-deep-rt");
        let root = PublishedProject::create(
            &mut fbb,
            &PublishedProjectArgs {
                name: Some(pname),
                boards: Some(boards),
                draft_revision: Some(rev),
                runtime: Some(runtime),
                project_id: Some(pid),
                published_slug: None,
                published_revision: None,
                exported_at_ms: 0,
                deployment: None,
                assets: None,
            },
        );
        finish_published_project_buffer(&mut fbb, root);
        fbb.finished_data().to_vec()
    }

    #[test]
    fn validate_dtpj_accepts_deep_kit_pieces_runtime_hierarchy() {
        // Simulates a nested kit `pieces` hierarchy (`cuboids[0].kit.pieces[0].children...`)
        // reaching FlatBuffers table depth 51 (>= 46, matching deep official kit templates).
        let bytes = build_dtpj_with_runtime(|fbb| {
            let leaf_id = make_runtime_text(fbb, "piece-leaf");
            let mut piece = make_runtime_fields(fbb, &[("id", leaf_id)]);
            for level in 0..13 {
                let children = make_runtime_list(fbb, &[piece]);
                let label = make_runtime_text(fbb, &format!("piece-{level}"));
                piece = make_runtime_fields(fbb, &[("id", label), ("children", children)]);
            }
            let pieces = make_runtime_list(fbb, &[piece]);
            let widget_type = make_runtime_text(fbb, "widget.3d.city-builder");
            let kit = make_runtime_fields(fbb, &[("widgetType", widget_type), ("pieces", pieces)]);
            let cuboid = make_runtime_fields(fbb, &[("kit", kit)]);
            let cuboids = make_runtime_list(fbb, &[cuboid]);
            make_runtime_fields(fbb, &[("cuboids", cuboids)])
        });

        let parsed =
            validate_dtpj(&bytes).expect("deep kit RuntimeValue (>= 46) must pass validate_dtpj");
        let runtime = parsed.runtime().expect("runtime present");
        assert_eq!(runtime.len(), 1);
        let root_val = runtime.get(0);
        assert_eq!(root_val.kind(), RuntimeKind::Fields);

        let rewritten = rewrite_dtpj(
            &bytes,
            None,
            None,
            None,
            Some("deep-kit-slug"),
            Some("pub-deep-1"),
            1_700_000_000_000,
            None,
            false,
            None,
        )
        .expect("rewrite_dtpj preserves deep kit RuntimeValue");
        assert!(validate_dtpj(&rewritten).is_ok());
    }

    #[test]
    fn validate_dtpj_enforces_128_depth_limit_and_aligns_dtpc_verifier_options() {
        let dtpj_opts = super::dtpj_verifier_options();
        assert_eq!(dtpj_opts.max_depth, 128);
        assert_eq!(dtpj_opts.max_tables, 262_144);
        let dtpc_opts = super::dtpc_verifier_options();
        assert_eq!(dtpc_opts.max_depth, 128);
        assert_eq!(dtpc_opts.max_tables, 262_144);

        let build_nested_lists = |extra_levels: usize| {
            build_dtpj_with_runtime(|fbb| {
                let mut rv = RuntimeValue::create(
                    fbb,
                    &RuntimeValueArgs {
                        kind: RuntimeKind::Null,
                        ..Default::default()
                    },
                );
                for _ in 0..extra_levels {
                    rv = make_runtime_list(fbb, &[rv]);
                }
                rv
            })
        };

        // Table depth = 1 (PublishedProject) + 1 (runtime[0]) + 126 (nested lists) = 128.
        let at_limit = build_nested_lists(126);
        assert!(
            validate_dtpj(&at_limit).is_ok(),
            "RuntimeValue nesting at table depth 128 must pass validate_dtpj"
        );

        // Table depth = 129 (> 128) must be rejected cleanly with DepthLimitReached.
        let over_limit = build_nested_lists(127);
        let err = validate_dtpj(&over_limit)
            .expect_err("RuntimeValue nesting exceeding depth 128 must be rejected");
        let depth_err = flatbuffers::InvalidFlatbuffer::DepthLimitReached.to_string();
        assert!(
            matches!(err, ApiError::InvalidDetail(ref msg) if msg.contains("DTPJ 项目快照结构无效") && msg.contains(&depth_err)),
            "unexpected error for depth > 128: {err}"
        );
    }

    #[test]
    fn is_safe_asset_url_rejects_protocol_relative_urls() {
        assert!(!super::is_safe_asset_url("//evil.example/payload.glb"));
        assert!(!super::is_safe_asset_url(" //evil.example/a.png"));
        assert!(!super::is_safe_asset_url("/\\evil.example/a.glb"));
        assert!(!super::is_safe_asset_url("javascript:alert(1)"));
        assert!(super::is_safe_asset_url(
            "/api/projects/123/files/model.glb"
        ));
        assert!(super::is_safe_asset_url("https://cdn.example.com/a.glb"));
        assert!(super::is_safe_asset_url("builtin://terrain-grass"));
        assert!(super::is_safe_asset_url("builtin://terrain-land"));
        assert!(super::is_safe_asset_url("builtin://terrain-land-normal"));
        assert!(super::is_safe_asset_url("builtin://shanhaibi-ground-grid"));
        assert!(!super::is_safe_asset_url("builtin://"));
        assert!(!super::is_safe_asset_url("builtin://../etc/passwd"));
        assert!(!super::is_safe_asset_url("builtin://..\\"));
        assert!(!super::is_safe_asset_url("builtin://a/../b"));
        assert!(!super::is_safe_asset_url("builtin://terrain-grass\nX"));
        assert!(!super::is_safe_asset_url("builtin://terrain-grass\r\n"));
        assert!(!super::is_safe_asset_url(" builtin://terrain-grass "));
        assert!(!super::is_safe_asset_url("builtin:/terrain-grass"));
        assert!(!super::is_safe_asset_url(" https://cdn.example.com/a.glb"));
        assert!(!super::is_safe_asset_url("https://cdn.example.com/a.glb "));
        assert!(!super::is_safe_asset_url("builtin://javascript:alert(1)"));
        assert!(!super::is_safe_asset_url("builtin://http://evil.com/x.glb"));
        assert!(!super::is_safe_asset_url("builtin://a?b#c"));
        assert!(!super::is_safe_asset_url("builtin://foo bar"));
        assert!(!super::is_safe_asset_url("https://cdn.example.com/a\\b"));
        assert!(!super::is_safe_asset_url(
            "https://cdn.example.com/a\nX-Injected: 1"
        ));
        // Wave 8 URI / traversal / SVG parity cases
        assert!(!super::is_safe_asset_url("resources/%2e%2e/etc/passwd"));
        assert!(!super::is_safe_asset_url(
            "2e402660/city-builder/static/%2e%2e/%2e%2e/etc/passwd"
        ));
        assert!(!super::is_safe_asset_url("/api/%2e%2e/etc/passwd"));
        assert!(!super::is_safe_asset_url(
            "https://example.com/%2e%2e/secret.png"
        ));
        assert!(!super::is_safe_asset_url(
            "https://example.com/%2E%2E/secret.png"
        ));
        assert!(!super::is_safe_asset_url(
            "https://example.com/a%2f%2e%2e%2fsecret.png"
        ));
        assert!(!super::is_safe_asset_url(
            "https://example.com/a%5csecret.png"
        ));
        assert!(!super::is_safe_asset_url("data:image/svg;base64,PHN2Zz4="));
        assert!(!super::is_safe_asset_url("data: image/svg;base64,PHN2Zz4="));
        assert!(super::is_safe_asset_url(
            "https://example.com/assets/model.glb?v=1#top"
        ));
        assert!(super::is_safe_asset_url(
            "/api/project-assets/2e402660/a.png"
        ));

        // Relative engine resource paths without leading slash are allowed inside TwinSceneDocument
        // via validate_dtcd/validate_twin_scene_doc, while encoded traversal is rejected.
        let mut ok_doc = empty_canvas_document("b-rel", "Rel", SceneView::Scene);
        let mut ok_twin = digitaltwin_scene::TwinSceneDocument::default();
        ok_twin.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "rel-model".to_owned(),
            kind: TwinNodeKind::GltfModel,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "Resources/Group 2.p_13.di".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec![],
                active_clip: None,
            }),
            ..digitaltwin_scene::TwinSceneNode::default()
        });
        ok_doc.active_board.twin_scene_doc = Some(ok_twin);
        let ok_dtcd = encode_canvas_document(&ok_doc, &[], &[], &[], &[]);
        assert!(validate_dtcd(&ok_dtcd).is_ok());
    }

    #[test]
    fn validate_dtpj_rejects_dag_runtime_value_amplification_and_oversized_depth() {
        use crate::published_project_generated::root_as_published_project_with_opts;
        // 1. 129-level nested RuntimeValue DTPJ (exceeding MAX_DEPTH=128)
        let over_depth = build_dtpj_with_runtime(|fbb| {
            let mut rv = RuntimeValue::create(
                fbb,
                &RuntimeValueArgs {
                    kind: RuntimeKind::Null,
                    ..Default::default()
                },
            );
            for _ in 0..129 {
                rv = make_runtime_list(fbb, &[rv]);
            }
            rv
        });
        assert!(validate_dtpj(&over_depth).is_err());

        // 2. DAG-aliased RuntimeValue amplification (< 262_144 FlatBuffers max_tables, > 250_000 node budget)
        let dag_bytes = build_dtpj_with_runtime(|fbb| {
            let mut leaf = RuntimeValue::create(
                fbb,
                &RuntimeValueArgs {
                    kind: RuntimeKind::Null,
                    ..Default::default()
                },
            );
            let mut levels = Vec::with_capacity(16);
            for _ in 0..16 {
                leaf = make_runtime_list(fbb, &[leaf, leaf]);
                levels.push(leaf);
            }
            // 3 * (2^16 - 1) + (2^15 - 1) + (2^14 - 1) + (2^13 - 1) = 253_946 > 250_000
            make_runtime_list(
                fbb,
                &[
                    levels[14], levels[14], levels[14], levels[13], levels[12], levels[11],
                ],
            )
        });
        assert!(
            root_as_published_project_with_opts(&super::dtpj_verifier_options(), &dag_bytes)
                .is_ok(),
            "DAG stays under FlatBuffers max_tables=262_144"
        );
        let err = validate_dtpj(&dag_bytes)
            .expect_err("validate_dtpj must reject >250_000 expanded DAG RuntimeValue nodes");
        assert!(matches!(err, ApiError::Invalid(_)));

        let rewrite_err = rewrite_dtpj(
            &dag_bytes, None, None, None, None, None, 0, None, false, None,
        )
        .expect_err("rewrite_dtpj must reject >250_000 expanded DAG RuntimeValue nodes");
        assert!(matches!(rewrite_err, ApiError::Invalid(_)));
    }

    #[test]
    fn is_safe_redirect_or_http_url_rejects_traversal_whitespace_and_unsafe_schemes() {
        for rejected in [
            "",
            "   ",
            "https://%2e%2e/a",
            "https://example.com%2f%2e%2e",
            "https:///a",
            "https://example.com/%2e%2e/admin",
            "https://example.com/%2E%2E/admin",
            "https://example.com/a%5cb",
            "/api/%2e%2e/admin",
            "/%2e/admin",
            "//evil.com/x",
            "https://example.com/x\r\n",
            "https://example.com/x ",
            " https://example.com/x",
            "https://example.com/a\nX-Injected: 1",
            "data:image/svg+xml,<svg/>",
            "javascript:alert(1)",
            "jav\tascript:alert(1)",
            "http://example.com/a\\b",
            "/a\\b",
            "https://",
            "https://?q=1",
        ] {
            assert!(
                !super::is_safe_redirect_or_http_url(rejected),
                "expected redirect url to be rejected: {rejected:?}"
            );
        }

        let https_prefix = "https://example.com/";
        let at_limit = format!(
            "{https_prefix}{}",
            "a".repeat(MAX_ASSET_URL_BYTES - https_prefix.len())
        );
        let over_limit = format!("{at_limit}a");
        assert!(super::is_safe_redirect_or_http_url(&at_limit));
        assert!(!super::is_safe_redirect_or_http_url(&over_limit));

        for accepted in [
            "https://example.com/dashboard?tab=1#top",
            "/view/board-1?mode=full",
            "https://example.com",
            "http://127.0.0.1:8080/health",
            "/",
        ] {
            assert!(
                super::is_safe_redirect_or_http_url(accepted),
                "expected redirect url to be accepted: {accepted:?}"
            );
        }

        let base_dtpj = build_default_dtpj("proj-redir", "Redirect Validation", "rev-1");
        for bad_overflow in [
            "https://%2e%2e/a",
            "/api/%2e%2e/admin",
            "https://example.com/x ",
        ] {
            let deployment = DeploymentSettingsOwned {
                cloud_render_enabled: true,
                cloud_max_concurrency: 2,
                cloud_overflow_url: Some(bad_overflow.to_owned()),
                ..Default::default()
            };
            let encoded = rewrite_dtpj(
                &base_dtpj,
                None,
                None,
                None,
                None,
                None,
                0,
                None,
                false,
                Some(&deployment),
            )
            .expect("encode test DTPJ with bad overflow URL");
            let err = validate_dtpj(&encoded)
                .expect_err("validate_dtpj must reject unsafe cloud_overflow_url");
            assert!(matches!(err, ApiError::Invalid(_)));
        }
    }

    #[test]
    fn url_validators_reject_authority_port_userinfo_encoded_slash_and_bad_data_image() {
        for bad_url in [
            "https://%2e%2e:8080/a.png",
            "https://user@%2e%2e/a.png",
            "https://%2f/a.png",
            "/%2f/evil.com",
            "/%2Fevil.com",
        ] {
            assert!(
                !super::is_safe_asset_url(bad_url),
                "expected is_safe_asset_url to reject {bad_url:?}"
            );
            assert!(
                !super::is_safe_http_url(bad_url),
                "expected is_safe_http_url to reject {bad_url:?}"
            );
            assert!(
                !super::is_safe_redirect_or_http_url(bad_url),
                "expected is_safe_redirect_or_http_url to reject {bad_url:?}"
            );
        }

        for bad_data_uri in ["data:image/x-icon;base64,AA==", "data:image/png,hello"] {
            assert!(
                !super::is_safe_asset_url(bad_data_uri),
                "expected is_safe_asset_url to reject {bad_data_uri:?}"
            );
            assert!(
                !super::is_safe_redirect_or_http_url(bad_data_uri),
                "expected is_safe_redirect_or_http_url to reject {bad_data_uri:?}"
            );
        }

        // Verify DTCD decode rejects unsafe background_media_key / panel_background_media_key via validate_dtcd
        let mut bad_doc = empty_canvas_document("b-bg-bad", "BadBg", SceneView::Board);
        bad_doc.active_board.settings.background_media_key =
            Some("https://%2e%2e:8080/a.png".to_owned());
        let bad_bytes = encode_canvas_document(&bad_doc, &[], &[], &[], &[]);
        assert!(validate_dtcd(&bad_bytes).is_err());

        assert!(super::is_safe_asset_url(
            "https://cdn.example.com:8443/assets/model.glb"
        ));
        assert!(super::is_safe_redirect_or_http_url(
            "https://[::1]:8080/dashboard"
        ));
    }

    #[test]
    fn b7_blocks_test_imagery_and_blocked_domains_inside_kit_blobs() {
        use digitaltwin_protocol::{
            chart_generated as cw, control_generated as ctw, media_generated as mw,
        };

        let make_scene3d_kit_dtkt = |piece_type: &str,
                                     opt_key: &str,
                                     opt_val: &str,
                                     in_states: bool,
                                     as_file: bool,
                                     flag_test: Option<bool>|
         -> Vec<u8> {
            let mut fbb = FlatBufferBuilder::new();
            fn build_entries<'a>(
                fbb: &mut FlatBufferBuilder<'a>,
                opt_key: &str,
                opt_val: &str,
                as_file: bool,
                flag_test: Option<bool>,
            ) -> Vec<flatbuffers::WIPOffset<kit_wire::KitOptionEntry<'a>>> {
                let mut entries = Vec::new();
                let k = fbb.create_string(opt_key);
                if as_file {
                    let ot = fbb.create_string("file");
                    let rp = fbb.create_string(opt_val);
                    let f = kit_wire::KitOptFile::create(
                        fbb,
                        &kit_wire::KitOptFileArgs {
                            opt_type: Some(ot),
                            relative_path: Some(rp),
                            element_path: None,
                            relative_dir: None,
                        },
                    );
                    entries.push(kit_wire::KitOptionEntry::create(
                        fbb,
                        &kit_wire::KitOptionEntryArgs {
                            key: Some(k),
                            val_type: kit_wire::KitOptValue::KitOptFile,
                            val: Some(f.as_union_value()),
                        },
                    ));
                } else {
                    let v = fbb.create_string(opt_val);
                    let s =
                        kit_wire::KitOptStr::create(fbb, &kit_wire::KitOptStrArgs { val: Some(v) });
                    entries.push(kit_wire::KitOptionEntry::create(
                        fbb,
                        &kit_wire::KitOptionEntryArgs {
                            key: Some(k),
                            val_type: kit_wire::KitOptValue::KitOptStr,
                            val: Some(s.as_union_value()),
                        },
                    ));
                }
                if let Some(flagged) = flag_test {
                    let fk = fbb.create_string("isTestImagery");
                    let fb = kit_wire::KitOptBool::create(
                        fbb,
                        &kit_wire::KitOptBoolArgs { val: flagged },
                    );
                    entries.push(kit_wire::KitOptionEntry::create(
                        fbb,
                        &kit_wire::KitOptionEntryArgs {
                            key: Some(fk),
                            val_type: kit_wire::KitOptValue::KitOptBool,
                            val: Some(fb.as_union_value()),
                        },
                    ));
                }
                entries
            }

            let (opts_vec, states_vec) = if in_states {
                let entries = build_entries(&mut fbb, opt_key, opt_val, as_file, flag_test);
                let ev = fbb.create_vector(&entries);
                let sk = fbb.create_string("default");
                let st = kit_wire::KitStateOptionsEntry::create(
                    &mut fbb,
                    &kit_wire::KitStateOptionsEntryArgs {
                        state_key: Some(sk),
                        options: Some(ev),
                    },
                );
                (None, Some(fbb.create_vector(&[st])))
            } else {
                let entries = build_entries(&mut fbb, opt_key, opt_val, as_file, flag_test);
                (Some(fbb.create_vector(&entries)), None)
            };

            let puid = fbb.create_string("kit-gis-1");
            let pname = fbb.create_string("套件底图");
            let ptype = fbb.create_string(piece_type);
            let piece = kit_wire::KitPiece3d::create(
                &mut fbb,
                &kit_wire::KitPiece3dArgs {
                    uid: Some(puid),
                    name: Some(pname),
                    piece_type: Some(ptype),
                    options: opts_vec,
                    states_options: states_vec,
                    pieces: None,
                },
            );
            let pieces = fbb.create_vector(&[piece]);
            let wtype = fbb.create_string("widget.3d.city-builder");
            let base = fbb.create_string("/kits/assets/");
            let s3d = kit_wire::KitScene3d::create(
                &mut fbb,
                &kit_wire::KitScene3dArgs {
                    widget_type: Some(wtype),
                    base_assets_url: Some(base),
                    options: None,
                    pieces: Some(pieces),
                },
            );
            let snap = kit_wire::KitSnapshot::create(
                &mut fbb,
                &kit_wire::KitSnapshotArgs {
                    kind: kit_wire::KitKind::Scene3D,
                    scene3d: Some(s3d),
                    ..Default::default()
                },
            );
            kit_wire::finish_kit_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };

        let wrap_dtpj_with_kit = |kit_bytes: &[u8]| -> Vec<u8> {
            let mut doc = empty_canvas_document("b-kit-b7", "套件B7看板", SceneView::Board);
            doc.active_board.layers.push(LayerNode {
                id: "city-kit".to_owned(),
                name: "3D城市".to_owned(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::Suite,
                preset_id: Some("widget.3d.city-builder".to_owned()),
                center: [0.0, 0.0, 0.0],
                size: [8.0, 1.0, 5.0],
                color: [1.0, 1.0, 1.0],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            });
            let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[("city-kit", kit_bytes)]);
            let mut fbb = FlatBufferBuilder::new();
            let bid = fbb.create_string("b-kit-b7");
            let bname = fbb.create_string("套件B7看板");
            let bsnap = fbb.create_vector(&dtcd);
            let board = PublishedBoard::create(
                &mut fbb,
                &PublishedBoardArgs {
                    id: Some(bid),
                    name: Some(bname),
                    canvas_snapshot: Some(bsnap),
                    textures: None,
                },
            );
            let boards = fbb.create_vector(&[board]);
            let pname = fbb.create_string("套件B7测试项目");
            let root = PublishedProject::create(
                &mut fbb,
                &PublishedProjectArgs {
                    name: Some(pname),
                    boards: Some(boards),
                    ..Default::default()
                },
            );
            finish_published_project_buffer(&mut fbb, root);
            fbb.finished_data().to_vec()
        };

        let domains = parse_blocked_test_imagery_domains("staging.gis.test");

        // 1. All 4 GisImagery piece_types with isTestImagery=true (options & states_options) must pass draft validate_dtpj
        //    yet be rejected by validate_dtpj_for_production_with_domains even when layer.twin_scene is None.
        for (ptype, in_states) in [
            ("gis-imagery", false),
            ("gisImagery", true),
            ("map", false),
            ("bottomImaLayer", true),
        ] {
            let kt = make_scene3d_kit_dtkt(
                ptype,
                "urlTemplate",
                "https://tiles.example.com/{z}/{x}/{y}.png",
                in_states,
                false,
                Some(true),
            );
            let dtpj = wrap_dtpj_with_kit(&kt);
            assert!(validate_dtpj(&dtpj).is_ok());
            assert!(
                validate_dtpj_for_production_with_domains(&dtpj, &[]).is_err(),
                "expected B7 rejection for DTKT {ptype} (in_states={in_states})"
            );
        }

        // 2. Blocked domain inside DTKT GisImagery options, states_options, and KitOptFile.relative_path.
        for (in_states, as_file) in [(false, false), (true, false), (false, true)] {
            let kt = make_scene3d_kit_dtkt(
                "gis-imagery",
                "url",
                "https://sub.staging.gis.test/tiles/{z}/{x}/{y}.png",
                in_states,
                as_file,
                None,
            );
            let dtpj = wrap_dtpj_with_kit(&kt);
            assert!(validate_dtpj_for_production_with_domains(&dtpj, &[]).is_ok());
            assert!(
                validate_dtpj_for_production_with_domains(&dtpj, &domains).is_err(),
                "expected B7 domain rejection for DTKT (in_states={in_states}, as_file={as_file})"
            );
        }

        // 3. Clean DTKT GisImagery and non-GIS piece referencing blocked domain must pass production B7.
        let clean_kt = make_scene3d_kit_dtkt(
            "gis-imagery",
            "urlTemplate",
            "https://tiles.example.com/{z}/{x}/{y}.png",
            false,
            false,
            Some(false),
        );
        assert!(
            validate_dtpj_for_production_with_domains(&wrap_dtpj_with_kit(&clean_kt), &domains)
                .is_ok()
        );
        let non_gis_kt = make_scene3d_kit_dtkt(
            "video-fusion",
            "url",
            "https://sub.staging.gis.test/stream.m3u8",
            false,
            false,
            Some(true),
        );
        assert!(
            validate_dtpj_for_production_with_domains(&wrap_dtpj_with_kit(&non_gis_kt), &domains)
                .is_ok()
        );

        // 4. validate_dtpj rejects non-finite RuntimeValue::number().
        for bad_num in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let bad_rt = build_dtpj_with_runtime(|fbb| {
                RuntimeValue::create(
                    fbb,
                    &RuntimeValueArgs {
                        kind: RuntimeKind::Number,
                        number: bad_num,
                        ..Default::default()
                    },
                )
            });
            assert!(
                validate_dtpj(&bad_rt).is_err(),
                "expected validate_dtpj to reject non-finite RuntimeValue number {bad_num:?}"
            );
        }

        // 5. validate_dtcd rejects invalid/unsafe blobs and invalid foreboard/backboard twin_scene_doc,
        //    while allowing data-wind:<slug>, reference_values NaN, builtin://, and rtsp:// / rtmp://.
        let mut chart_fbb = FlatBufferBuilder::new();
        let bw_key = chart_fbb.create_string("data-wind:blue-pulse");
        let refs = chart_fbb.create_vector(&[f64::NAN, 10.0]);
        let cs = cw::ChartStyle::create(
            &mut chart_fbb,
            &cw::ChartStyleArgs {
                bar_texture_key: Some(bw_key),
                reference_values: Some(refs),
                ..Default::default()
            },
        );
        let croot = cw::ChartSnapshot::create(
            &mut chart_fbb,
            &cw::ChartSnapshotArgs {
                layout: cw::ChartLayout::Columns,
                style: Some(cs),
                ..Default::default()
            },
        );
        cw::finish_chart_snapshot_buffer(&mut chart_fbb, croot);

        let mut ct_fbb = FlatBufferBuilder::new();
        let ct_root = ctw::ControlSnapshot::create(
            &mut ct_fbb,
            &ctw::ControlSnapshotArgs {
                kind: ctw::ControlKind::Button,
                ..Default::default()
            },
        );
        ctw::finish_control_snapshot_buffer(&mut ct_fbb, ct_root);

        let mut md_fbb = FlatBufferBuilder::new();
        let rtmp = md_fbb.create_string("rtmp://live.example.com/app/cam1");
        let urls = md_fbb.create_vector(&[rtmp]);
        let md_root = mw::MediaSnapshot::create(
            &mut md_fbb,
            &mw::MediaSnapshotArgs {
                kind: mw::MediaKind::Monitor,
                src_urls: Some(urls),
                ..Default::default()
            },
        );
        mw::finish_media_snapshot_buffer(&mut md_fbb, md_root);

        let ok_kt = make_scene3d_kit_dtkt(
            "gltf",
            "model",
            "builtin://terrain-grass",
            false,
            false,
            None,
        );
        let mut ok_doc = empty_canvas_document("b-blobs-ok", "Blobs", SceneView::Board);
        ok_doc.active_board.layers.push(LayerNode {
            id: "l1".to_owned(),
            name: "Layer1".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Suite,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 1.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });
        let ok_dtcd = encode_canvas_document(
            &ok_doc,
            &[("l1", chart_fbb.finished_data())],
            &[("l1", ct_fbb.finished_data())],
            &[("l1", md_fbb.finished_data())],
            &[("l1", &ok_kt)],
        );
        let ok_decoded = validate_dtcd(&ok_dtcd).expect("valid blobs DTCD");
        assert_eq!(ok_decoded.chart_blobs.len(), 1);
        assert_eq!(ok_decoded.control_blobs.len(), 1);
        assert_eq!(ok_decoded.media_blobs.len(), 1);
        assert_eq!(ok_decoded.kit_blobs.len(), 1);

        let bad_kt =
            make_scene3d_kit_dtkt("gltf", "model", "javascript:alert(1)", false, false, None);
        let bad_kt_dtcd = encode_canvas_document(&ok_doc, &[], &[], &[], &[("l1", &bad_kt)]);
        assert!(validate_dtcd(&bad_kt_dtcd).is_err());

        let mut bad_fore_doc = empty_canvas_document("b-fore-bad", "Main", SceneView::Board);
        let mut fore_stack = empty_canvas_document("b-fore", "Fore", SceneView::Scene).active_board;
        let mut bad_twin = TwinSceneDocument::default();
        bad_twin.nodes.push(TwinSceneNode {
            id: "bad-fore-node".to_owned(),
            kind: TwinNodeKind::GltfModel,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "javascript:alert(1)".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec![],
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        });
        fore_stack.twin_scene_doc = Some(bad_twin);
        bad_fore_doc.foreboard = Some(fore_stack);
        let bad_fore_dtcd = encode_canvas_document(&bad_fore_doc, &[], &[], &[], &[]);
        assert!(validate_dtcd(&bad_fore_dtcd).is_err());
    }

    #[test]
    fn sanitize_dtpj_strips_credentials_and_preserves_schema_metadata() {
        let base = build_default_dtpj("proj-sec", "安全脱敏测试", "rev-1");
        let with_dep = rewrite_dtpj(
            &base,
            Some("安全脱敏测试"),
            Some("proj-sec"),
            Some("rev-1"),
            Some("sec-slug"),
            Some("rev-1"),
            1_700_000_000_000,
            Some(RenderMode::Published),
            false,
            Some(&DeploymentSettingsOwned {
                guest_password_required: true,
                guest_password: Some("GUEST_DEP_SECRET_42".to_owned()),
                watermark_enabled: true,
                watermark_text: Some("WM".to_owned()),
                ..Default::default()
            }),
        )
        .expect("rewrite dep");
        let (with_secrets, ()) = super::rewrite_dtpj_runtime_json(&with_dep, "rev-1", |_meta, runtimes| {
            runtimes[0] = serde_json::json!({
                "projectSettings": {
                    "visitorConfig": {
                        "requirePassword": true,
                        "password": "VISITOR_CFG_SECRET_99",
                        "watermark": "SAFE_WM"
                    }
                },
                "dataSources": [
                    {
                        "id": "src_mysql",
                        "name": "生产数据库",
                        "type": "mysql",
                        "endpoint": "mysql://admin:SuperSecretPass@10.0.0.8:3306/prod",
                        "refreshSec": 5,
                        "signingKey": "SIGNING_KEY_XYZ",
                        "headers": { "Authorization": "Bearer TOP_SECRET_TOKEN" },
                        "auth": { "type": "bearer", "token": "NESTED_TOKEN_999" },
                        "options": {
                            "client_secret": "CLIENT_SECRET_777",
                            "bridgeUrl": "https://internal-bridge.corp/sql",
                            "headerPairs": [
                                { "key": "X-API-Key", "value": "PAIR_API_KEY_888" },
                                { "name": "Accept", "value": "application/json" }
                            ]
                        },
                        "config": {
                            "host": "10.0.0.8",
                            "port": 3306,
                            "username": "root",
                            "password": "DB_PASSWORD_12345",
                            "sql": "SELECT secret_col FROM payroll",
                            "sqliteBytes": [83, 81, 76, 105, 116, 101],
                            "channel": "line_a",
                            "nested": { "api_key": "API_KEY_SECRET", "db_password": "DB_PWD_SNAKE" }
                        },
                        "tables": [
                            { "id": "t1", "name": "metrics", "sql": "SELECT * FROM private_tbl" }
                        ],
                        "writeback": {
                            "writebackUrl": "https://internal-plc.corp/ds-wb",
                            "token": "DS_WB_SECRET_111"
                        }
                    },
                    {
                        "id": "src_ws_feed",
                        "type": "websocket",
                        "config": {
                            "wsUrl": "wss://internal-broker.corp:9443/live",
                            "auth": { "type": "bearer", "token": "WS_FEED_SECRET_222" }
                        }
                    }
                ],
                "writebackEndpoints": [
                    {
                        "id": "wb_valve",
                        "targetId": "valve_01",
                        "writebackUrl": "https://internal-scada.corp/valve",
                        "method": "POST",
                        "auth": { "type": "bearer", "token": "WB_EP_SECRET_333" }
                    }
                ],
                "interactions": [
                    {
                        "action": "writeback",
                        "targetId": "pump_01",
                        "writebackUrl": "https://internal-scada.corp/pump"
                    }
                ]
            });
            Ok(())
        })
        .expect("build secret DTPJ");

        let sanitized = super::sanitize_dtpj_for_public_viewer(&with_secrets).expect("sanitize");
        for needle in [
            "SuperSecretPass",
            "SIGNING_KEY_XYZ",
            "TOP_SECRET_TOKEN",
            "NESTED_TOKEN_999",
            "DB_PASSWORD_12345",
            "CLIENT_SECRET_777",
            "internal-bridge.corp",
            "internal-plc.corp",
            "internal-broker.corp",
            "internal-scada.corp",
            "DS_WB_SECRET_111",
            "WS_FEED_SECRET_222",
            "WB_EP_SECRET_333",
            "PAIR_API_KEY_888",
            "DB_PWD_SNAKE",
            "SELECT secret_col",
            "SELECT * FROM private_tbl",
            "API_KEY_SECRET",
            "10.0.0.8",
            "GUEST_DEP_SECRET_42",
            "VISITOR_CFG_SECRET_99",
        ] {
            assert!(
                !sanitized
                    .windows(needle.len())
                    .any(|w| w == needle.as_bytes()),
                "sanitized DTPJ must not contain secret '{needle}'"
            );
        }

        let parsed_sanitized = validate_dtpj(&sanitized).expect("valid sanitized DTPJ");
        let dep = parsed_sanitized.deployment().expect("dep preserved");
        assert!(dep.guest_password_required());
        assert!(dep.guest_password().is_none());

        let (_meta, runtimes) = super::extract_dtpj_runtime_json(&sanitized).expect("extract");
        assert_eq!(
            runtimes[0]["projectSettings"]["visitorConfig"]["requirePassword"],
            true
        );
        assert_eq!(
            runtimes[0]["projectSettings"]["visitorConfig"]["watermark"],
            "SAFE_WM"
        );
        assert!(
            runtimes[0]["projectSettings"]["visitorConfig"]
                .get("password")
                .is_none()
        );
        let ds = &runtimes[0]["dataSources"][0];
        assert_eq!(ds["id"], "src_mysql");
        assert_eq!(ds["refreshSec"], 5);
        assert_eq!(ds["config"]["channel"], "line_a");
        assert_eq!(ds["tables"][0]["name"], "metrics");
        assert_eq!(ds["_sanitizedForPublic"], true);
    }

    #[test]
    fn def_data_01_sanitize_dtpj_strips_project_settings_data_sources_and_connection_history() {
        let base = build_default_dtpj("p-def-01", "DEF-DATA-01 Public Leak Test", "rev-1");
        let (with_secrets, ()) =
            super::rewrite_dtpj_runtime_json(&base, "rev-2", |_meta, runtimes| {
                runtimes[0] = serde_json::json!({
                    "projectSettings": {
                        "requestConcurrency": 4,
                        "dataSources": [
                            {
                                "id": "ds-mysql-1",
                                "type": "mysql",
                                "config": {
                                    "host": "10.0.1.9",
                                    "port": 3306,
                                    "username": "audit_user",
                                    "password": "AUDIT_LEAK_SECRET_PWD_987654",
                                    "bridgeUrl": "https://user:BRIDGE_PASS@bridge.internal/query"
                                },
                                "tables": [{ "id": "t1", "name": "t_sales", "sql": "SELECT * FROM payroll" }]
                            },
                            {
                                "id": "ds-manager-1",
                                "type": "shanhaibi-manager",
                                "config": {
                                    "endpoint": "https://manager.internal:19291",
                                    "appKey": "AK_LEAK_SECRET_001",
                                    "accessToken": "TOK_LEAK_SECRET_002"
                                }
                            },
                            {
                                "id": "ds-api-1",
                                "type": "api",
                                "config": {
                                    "url": "https://api.internal/v1",
                                    "auth": { "type": "jwt", "jwtSecret": "JWT_SECRET_LEAK_003" },
                                    "signingKey": "SIGNING_KEY_LEAK_004"
                                }
                            }
                        ],
                        "connectionHistory": [
                            {
                                "id": "hist-1",
                                "name": "Prod MySQL",
                                "host": "10.0.1.9",
                                "password": "AUDIT_LEAK_SECRET_PWD_987654",
                                "token": "HIST_TOKEN_LEAK_005"
                            }
                        ]
                    },
                    "dataSources": [
                        {
                            "id": "ds-mysql-1",
                            "type": "mysql",
                            "config": {
                                "password": "AUDIT_LEAK_SECRET_PWD_987654"
                            }
                        }
                    ]
                });
                Ok(())
            })
            .expect("build leaky DTPJ");

        let sanitized = super::sanitize_dtpj_for_public_viewer(&with_secrets).expect("sanitize");
        for secret in [
            "AUDIT_LEAK_SECRET_PWD_987654",
            "BRIDGE_PASS",
            "bridge.internal",
            "AK_LEAK_SECRET_001",
            "TOK_LEAK_SECRET_002",
            "JWT_SECRET_LEAK_003",
            "SIGNING_KEY_LEAK_004",
            "HIST_TOKEN_LEAK_005",
            "connectionHistory",
            "SELECT * FROM payroll",
            "10.0.1.9",
        ] {
            assert!(
                !sanitized
                    .windows(secret.len())
                    .any(|w| w == secret.as_bytes()),
                "public DTPJ leaked secret '{secret}'"
            );
        }

        let (_meta, runtimes) = super::extract_dtpj_runtime_json(&sanitized).expect("extract");
        assert_eq!(runtimes[0]["projectSettings"]["requestConcurrency"], 4);
        assert!(
            runtimes[0]["projectSettings"]
                .get("connectionHistory")
                .is_none()
        );
        let ps_ds = &runtimes[0]["projectSettings"]["dataSources"][0];
        assert_eq!(ps_ds["id"], "ds-mysql-1");
        assert_eq!(ps_ds["_sanitizedForPublic"], true);
        assert_eq!(ps_ds["tables"][0]["name"], "t_sales");
    }
}
