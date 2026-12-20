use axum::{
    http::{HeaderValue, StatusCode, header},
    response::IntoResponse,
};
use flatbuffers::FlatBufferBuilder;
use thiserror::Error;

use crate::{
    project_catalog_generated::{
        CatalogMessageKind, ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs,
        finish_project_catalog_envelope_buffer,
    },
    scene::FLATBUFFERS_CONTENT_TYPE,
};

#[derive(Debug, Error)]
pub(crate) enum ApiError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("{0}")]
    InvalidDetail(String),
    #[error("{0}")]
    Unauthorized(&'static str),
    #[error("{0}")]
    Forbidden(&'static str),
    #[error("{0}")]
    Conflict(&'static str),
    #[error("找不到该项目或文件夹")]
    NotFound,
    #[error("请求范围无法满足")]
    RangeNotSatisfiable { total_len: usize },
    #[error("{0}")]
    BadGateway(String),
    #[error("{0}")]
    GatewayTimeout(&'static str),
    #[error("{0}")]
    ServiceUnavailable(&'static str),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error(transparent)]
    StoredJson(#[from] serde_json::Error),
    #[error(transparent)]
    Storage(#[from] std::io::Error),
}

impl IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        let (status, message) = match &self {
            Self::Invalid(message) => (StatusCode::BAD_REQUEST, *message),
            Self::InvalidDetail(message) => (StatusCode::BAD_REQUEST, message.as_str()),
            Self::Unauthorized(message) => (StatusCode::UNAUTHORIZED, *message),
            Self::Forbidden(message) => (StatusCode::FORBIDDEN, *message),
            Self::Conflict(message) => (StatusCode::CONFLICT, *message),
            Self::NotFound => (StatusCode::NOT_FOUND, "找不到该项目或文件夹"),
            Self::RangeNotSatisfiable { .. } => {
                (StatusCode::RANGE_NOT_SATISFIABLE, "请求范围无法满足")
            }
            Self::BadGateway(message) => (StatusCode::BAD_GATEWAY, message.as_str()),
            Self::GatewayTimeout(message) => (StatusCode::GATEWAY_TIMEOUT, *message),
            Self::ServiceUnavailable(message) => (StatusCode::SERVICE_UNAVAILABLE, *message),
            Self::Database(_) | Self::StoredJson(_) | Self::Storage(_) => {
                tracing::error!(error = %self, "workspace request failed");
                (StatusCode::INTERNAL_SERVER_ERROR, "工作台服务暂时不可用")
            }
        };

        let mut fbb = FlatBufferBuilder::new();
        let err_off = fbb.create_string(message);
        let env = ProjectCatalogEnvelope::create(
            &mut fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::Error,
                error_message: Some(err_off),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb, env);
        let mut resp = (
            status,
            [
                (
                    header::CONTENT_TYPE,
                    HeaderValue::from_static(FLATBUFFERS_CONTENT_TYPE),
                ),
                (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            ],
            fbb.finished_data().to_vec(),
        )
            .into_response();
        if let Self::RangeNotSatisfiable { total_len } = self {
            let val = HeaderValue::from_str(&format!("bytes */{total_len}"))
                .unwrap_or_else(|_| HeaderValue::from_static("bytes */0"));
            resp.headers_mut().insert(header::CONTENT_RANGE, val);
        }
        resp
    }
}

#[cfg(test)]
mod tests {
    use axum::{
        body::to_bytes,
        http::{StatusCode, header},
        response::IntoResponse,
    };

    use super::ApiError;
    use crate::{
        project_catalog_generated::{
            CatalogMessageKind, project_catalog_envelope_buffer_has_identifier,
            root_as_project_catalog_envelope_with_opts,
        },
        scene::{FLATBUFFERS_CONTENT_TYPE, dtpc_verifier_options},
    };

    #[tokio::test]
    async fn api_error_encodes_dtpc_error_envelope() {
        let resp = ApiError::Invalid("无效的 3D 模型格式").into_response();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some(FLATBUFFERS_CONTENT_TYPE)
        );
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read body");
        assert!(project_catalog_envelope_buffer_has_identifier(&body));
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("valid DTPC envelope");
        assert_eq!(env.kind(), CatalogMessageKind::Error);
        assert_eq!(env.error_message(), Some("无效的 3D 模型格式"));
    }

    #[tokio::test]
    async fn range_not_satisfiable_encodes_416_and_content_range() {
        let resp = ApiError::RangeNotSatisfiable { total_len: 10 }.into_response();
        assert_eq!(resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes */10")
        );
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read body");
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("valid DTPC envelope");
        assert_eq!(env.kind(), CatalogMessageKind::Error);
    }

    #[tokio::test]
    async fn unauthorized_encodes_401_dtpc_error() {
        let resp = ApiError::Unauthorized("请先登录工作台账号").into_response();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read body");
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("valid DTPC envelope");
        assert_eq!(env.kind(), CatalogMessageKind::Error);
        assert_eq!(env.error_message(), Some("请先登录工作台账号"));
    }
}
