use std::{
    collections::HashMap,
    io::{self, Read},
    path::{Path as StdPath, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use flatbuffers::FlatBufferBuilder;
use mime::Mime;
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    error::ApiError,
    object_store::{self, ObjectStore},
    project_catalog_generated::{
        AssetUploadMsg, AssetUploadMsgArgs, CatalogMessageKind, MultipartUploadInitRespMsg,
        MultipartUploadInitRespMsgArgs, MultipartUploadPartRespMsg, MultipartUploadPartRespMsgArgs,
        MultipartUploadStatusRespMsg, MultipartUploadStatusRespMsgArgs, ProjectCatalogEnvelope,
        ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    },
    scene,
};

pub(crate) const MAX_FILE_BYTES: usize = 30 * 1024 * 1024;
pub(crate) const MAX_MULTIPART_FILE_BYTES: usize = 512 * 1024 * 1024;
pub(crate) const MAX_MULTIPART_PART_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const DEFAULT_MULTIPART_CHUNK_BYTES: usize = 8 * 1024 * 1024;
const MAX_MULTIPART_PARTS: u32 = 256;
const SESSION_IO_PERMITS: u32 = MAX_MULTIPART_PARTS * 16;
const MULTIPART_SESSION_TTL_SECS: u64 = 3600;
const MULTIPART_INIT_BODY_MAX_BYTES: usize = 64 * 1024;
const DEFAULT_MULTIPART_COMPLETE_CONCURRENCY: usize = 4;

fn multipart_complete_semaphore() -> &'static tokio::sync::Semaphore {
    static SEM: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    SEM.get_or_init(|| {
        let permits = std::env::var("MULTIPART_COMPLETE_MAX_CONCURRENCY")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(DEFAULT_MULTIPART_COMPLETE_CONCURRENCY)
            .clamp(1, 32);
        tokio::sync::Semaphore::new(permits)
    })
}

struct SessionGate {
    /// Shared across concurrent part uploads / status checks (1 permit each);
    /// all `SESSION_IO_PERMITS` acquired exclusively across init, complete, abort, and eviction.
    io_permits: Arc<tokio::sync::Semaphore>,
    /// Single-permit semaphore serializing cold manifest loads, manifest updates, and disk renames
    /// so concurrent parts never collide or regress.
    manifest_permit: tokio::sync::Semaphore,
}

impl Default for SessionGate {
    fn default() -> Self {
        Self {
            io_permits: Arc::new(tokio::sync::Semaphore::new(
                usize::try_from(SESSION_IO_PERMITS).unwrap_or(4096),
            )),
            manifest_permit: tokio::sync::Semaphore::new(1),
        }
    }
}

fn prune_unused_session_gate(
    session_gates: &Mutex<HashMap<String, Arc<SessionGate>>>,
    upload_id: &str,
) {
    let mut guard = session_gates.lock();
    if guard
        .get(upload_id)
        .is_some_and(|g| Arc::strong_count(g) == 1)
    {
        guard.remove(upload_id);
    }
}

struct OwnedSessionGate {
    gate: Option<Arc<SessionGate>>,
    session_gates: Arc<Mutex<HashMap<String, Arc<SessionGate>>>>,
    upload_id: String,
}

impl OwnedSessionGate {
    fn gate(&self) -> &SessionGate {
        self.gate.as_ref().expect("owned session gate active")
    }

    fn gate_arc(&self) -> Arc<SessionGate> {
        Arc::clone(self.gate.as_ref().expect("owned session gate active"))
    }

    fn io_permits_arc(&self) -> Arc<tokio::sync::Semaphore> {
        Arc::clone(&self.gate().io_permits)
    }

    async fn acquire_shared_io(
        self,
        unavailable_msg: &'static str,
    ) -> Result<SessionIoPermit, ApiError> {
        let sem = self.io_permits_arc();
        let permit = sem
            .acquire_owned()
            .await
            .map_err(|_| ApiError::ServiceUnavailable(unavailable_msg))?;
        Ok(SessionIoPermit::new(permit, self))
    }

    async fn acquire_exclusive_io(
        self,
        unavailable_msg: &'static str,
    ) -> Result<SessionIoPermit, ApiError> {
        let sem = self.io_permits_arc();
        let permit = sem
            .acquire_many_owned(SESSION_IO_PERMITS)
            .await
            .map_err(|_| ApiError::ServiceUnavailable(unavailable_msg))?;
        Ok(SessionIoPermit::new(permit, self))
    }

    fn try_acquire_exclusive_io(self) -> Option<SessionIoPermit> {
        let sem = self.io_permits_arc();
        let permit = sem.try_acquire_many_owned(SESSION_IO_PERMITS).ok()?;
        Some(SessionIoPermit::new(permit, self))
    }
}

impl Drop for OwnedSessionGate {
    fn drop(&mut self) {
        self.gate.take();
        prune_unused_session_gate(&self.session_gates, &self.upload_id);
    }
}

/// Bundles an owned `io_permits` semaphore permit with its [`OwnedSessionGate`] so that the
/// semaphore permit is guaranteed to drop **before** `Arc<SessionGate>` decrements and prunes
/// `session_gates` (`rust-skills` `mem-drop-order`), even when moved into `spawn_blocking`.
struct SessionIoPermit {
    permit: Option<tokio::sync::OwnedSemaphorePermit>,
    gate: OwnedSessionGate,
}

impl SessionIoPermit {
    fn new(permit: tokio::sync::OwnedSemaphorePermit, gate: OwnedSessionGate) -> Self {
        Self {
            permit: Some(permit),
            gate,
        }
    }

    fn gate(&self) -> &SessionGate {
        self.gate.gate()
    }

    fn gate_arc(&self) -> Arc<SessionGate> {
        self.gate.gate_arc()
    }
}

impl Drop for SessionIoPermit {
    fn drop(&mut self) {
        // Explicit drop order: release semaphore permit(s) before `OwnedSessionGate` drops.
        self.permit.take();
    }
}

#[derive(Clone, Copy)]
enum SessionAccess<'a> {
    Shared(&'a SessionGate),
    Exclusive,
}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

/// Owns a staged `.tmp` part file alongside its [`SessionIoPermit`]. If the upload future is
/// cancelled or returns early before `disarm()`, `Drop` removes the `.tmp` file on Tokio's
/// blocking pool *before* releasing `SessionIoPermit` so concurrent `abort_multipart_upload`
/// never races `remove_dir_all` against an orphaned `.tmp` write/unlink.
struct StagedPartFile {
    tmp_path: Option<PathBuf>,
    io_permit: Option<SessionIoPermit>,
}

impl StagedPartFile {
    fn tmp_path(&self) -> &StdPath {
        self.tmp_path.as_deref().expect("staged temp path active")
    }

    fn gate_arc(&self) -> Arc<SessionGate> {
        self.io_permit
            .as_ref()
            .expect("staged part io_permit active")
            .gate_arc()
    }

    fn disarm(&mut self) {
        self.tmp_path = None;
    }
}

impl Drop for StagedPartFile {
    fn drop(&mut self) {
        let Some(tmp_path) = self.tmp_path.take() else {
            return;
        };
        let io_permit = self.io_permit.take();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn_blocking(move || {
                let _ = std::fs::remove_file(&tmp_path);
                drop(io_permit);
            });
        } else {
            let _ = std::fs::remove_file(&tmp_path);
            drop(io_permit);
        }
    }
}

#[derive(Clone)]
pub(crate) struct MultipartUploadStore {
    sessions: Arc<RwLock<HashMap<String, MultipartSession>>>,
    session_gates: Arc<Mutex<HashMap<String, Arc<SessionGate>>>>,
    staging_root: PathBuf,
}

#[derive(Clone, Serialize, Deserialize)]
struct MultipartSession {
    filename: Option<String>,
    declared_mime: Option<String>,
    expected_total_bytes: u64,
    #[serde(default)]
    chunk_bytes: u32,
    parts: HashMap<u32, MultipartPartMeta>,
    created_at_ms: i64,
    updated_at_ms: i64,
}

#[derive(Clone, Serialize, Deserialize)]
struct MultipartPartMeta {
    byte_len: u64,
    sha256: String,
}

impl MultipartUploadStore {
    pub(crate) fn new(local_fallback_root: &std::path::Path) -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            session_gates: Arc::new(Mutex::new(HashMap::new())),
            staging_root: local_fallback_root.join(".multipart_uploads"),
        }
    }

    fn scoped_session_gate(&self, upload_id: &str) -> OwnedSessionGate {
        let gate = {
            let mut guard = self.session_gates.lock();
            guard
                .entry(upload_id.to_owned())
                .or_insert_with(|| Arc::new(SessionGate::default()))
                .clone()
        };
        OwnedSessionGate {
            gate: Some(gate),
            session_gates: Arc::clone(&self.session_gates),
            upload_id: upload_id.to_owned(),
        }
    }

    fn has_active_session_gate(&self, upload_id: &str) -> bool {
        self.session_gates.lock().contains_key(upload_id)
    }

    fn session_ttl_ms() -> i64 {
        i64::try_from(MULTIPART_SESSION_TTL_SECS)
            .unwrap_or(3600)
            .saturating_mul(1000)
    }

    async fn session_may_exist(&self, upload_id: &str) -> bool {
        if self.sessions.read().contains_key(upload_id) {
            return true;
        }
        tokio::fs::try_exists(self.manifest_path(upload_id))
            .await
            .unwrap_or(false)
    }

    fn session_dir(&self, upload_id: &str) -> PathBuf {
        self.staging_root.join(upload_id)
    }

    fn manifest_path(&self, upload_id: &str) -> PathBuf {
        self.session_dir(upload_id).join("manifest.json")
    }

    fn part_path(&self, upload_id: &str, part_number: u32) -> PathBuf {
        self.session_dir(upload_id)
            .join(format!("part-{part_number:04}"))
    }

    async fn persist_manifest(
        &self,
        upload_id: &str,
        session: &MultipartSession,
    ) -> Result<(), ApiError> {
        let dir = self.session_dir(upload_id);
        tokio::fs::create_dir_all(&dir).await?;
        let tmp_path = dir.join(format!("manifest.{}.tmp", Uuid::new_v4().simple()));
        let final_path = self.manifest_path(upload_id);
        let bytes = serde_json::to_vec(session)?;
        tokio::fs::write(&tmp_path, bytes).await?;
        if let Err(err) = tokio::fs::rename(&tmp_path, &final_path).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(err.into());
        }
        Ok(())
    }

    async fn evict_session_if_exclusive(
        &self,
        upload_id: &str,
        access: SessionAccess<'_>,
        now_ms: i64,
        ttl_ms: i64,
    ) -> Option<MultipartSession> {
        let _upgrade_permit = match access {
            SessionAccess::Exclusive => None,
            SessionAccess::Shared(gate) => {
                // Caller holds 1 shared permit; upgrade non-blockingly to all `SESSION_IO_PERMITS`
                // before mutating `sessions` or deleting `session_dir`. If another task is
                // actively reading/uploading on this session, never delete files out from under it.
                let Ok(permit) = gate.io_permits.try_acquire_many(SESSION_IO_PERMITS - 1) else {
                    return self
                        .sessions
                        .read()
                        .get(upload_id)
                        .filter(|live| now_ms.saturating_sub(live.updated_at_ms) <= ttl_ms)
                        .cloned();
                };
                Some(permit)
            }
        };

        let refreshed = {
            let mut guard = self.sessions.write();
            match guard.get(upload_id) {
                Some(live) if now_ms.saturating_sub(live.updated_at_ms) <= ttl_ms => {
                    Some(live.clone())
                }
                Some(_) => {
                    guard.remove(upload_id);
                    None
                }
                None => None,
            }
        };
        if let Some(live) = refreshed {
            return Some(live);
        }
        let _ = tokio::fs::remove_dir_all(self.session_dir(upload_id)).await;
        None
    }

    async fn load_session_with_access(
        &self,
        upload_id: &str,
        access: SessionAccess<'_>,
    ) -> Result<Option<MultipartSession>, ApiError> {
        let ttl_ms = Self::session_ttl_ms();
        let now_ms = Utc::now().timestamp_millis();

        let cached = self.sessions.read().get(upload_id).cloned();
        if let Some(cached) = cached {
            if now_ms.saturating_sub(cached.updated_at_ms) <= ttl_ms {
                return Ok(Some(cached));
            }
            return Ok(self
                .evict_session_if_exclusive(upload_id, access, now_ms, ttl_ms)
                .await);
        }

        // Cold-disk load path: serialize behind `manifest_permit` when shared so concurrent
        // cold-resume requests read disk once and cannot race disk reads against part commits.
        {
            let _manifest_permit = match access {
                SessionAccess::Shared(gate) => Some(
                    gate.manifest_permit
                        .acquire()
                        .await
                        .map_err(|_| ApiError::ServiceUnavailable("分片会话加载服务暂时不可用"))?,
                ),
                SessionAccess::Exclusive => None,
            };

            let cached = self.sessions.read().get(upload_id).cloned();
            if let Some(cached) = cached {
                if now_ms.saturating_sub(cached.updated_at_ms) <= ttl_ms {
                    return Ok(Some(cached));
                }
            } else {
                let manifest_path = self.manifest_path(upload_id);
                let Ok(raw) = tokio::fs::read(&manifest_path).await else {
                    return Ok(None);
                };
                if let Ok(mut session) = serde_json::from_slice::<MultipartSession>(&raw)
                    && now_ms.saturating_sub(session.updated_at_ms) <= ttl_ms
                {
                    // Retain only parts whose staging file actually exists on disk.
                    let mut verified_parts = HashMap::with_capacity(session.parts.len());
                    for (part_num, meta) in session.parts {
                        if tokio::fs::try_exists(self.part_path(upload_id, part_num))
                            .await
                            .unwrap_or(false)
                        {
                            verified_parts.insert(part_num, meta);
                        }
                    }
                    session.parts = verified_parts;
                    let resolved = self
                        .sessions
                        .write()
                        .entry(upload_id.to_owned())
                        .or_insert_with(|| session)
                        .clone();
                    return Ok(Some(resolved));
                }
            }
        }

        Ok(self
            .evict_session_if_exclusive(upload_id, access, now_ms, ttl_ms)
            .await)
    }

    #[cfg(test)]
    async fn load_session(&self, upload_id: &str) -> Result<Option<MultipartSession>, ApiError> {
        if !self.session_may_exist(upload_id).await {
            return Ok(None);
        }
        let io_permit = self
            .scoped_session_gate(upload_id)
            .acquire_shared_io("分片会话加载服务暂时不可用")
            .await?;
        self.load_session_with_access(upload_id, SessionAccess::Shared(io_permit.gate()))
            .await
    }

    async fn evict_expired(&self) {
        let ttl_ms = Self::session_ttl_ms();
        let now_ms = Utc::now().timestamp_millis();
        let expired_candidates: Vec<String> = self
            .sessions
            .read()
            .iter()
            .filter(|(_, s)| now_ms.saturating_sub(s.updated_at_ms) > ttl_ms)
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired_candidates {
            let Some(_io_permit) = self.scoped_session_gate(&id).try_acquire_exclusive_io() else {
                continue;
            };
            let still_expired = self
                .sessions
                .read()
                .get(&id)
                .is_some_and(|s| now_ms.saturating_sub(s.updated_at_ms) > ttl_ms);
            if still_expired {
                self.sessions.write().remove(&id);
                let _ = tokio::fs::remove_dir_all(self.session_dir(&id)).await;
            }
        }
        if let Ok(mut entries) = tokio::fs::read_dir(&self.staging_root).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let Ok(file_type) = entry.file_type().await else {
                    continue;
                };
                if !file_type.is_dir() {
                    continue;
                }
                let path = entry.path();
                let dir_id = path.file_name().and_then(|n| n.to_str()).map(str::to_owned);
                // Fast-skip sessions already live and unexpired in memory without contending on
                // their gates or reading `manifest.json` from disk.
                if dir_id.as_deref().is_some_and(|id| {
                    self.sessions
                        .read()
                        .get(id)
                        .is_some_and(|s| now_ms.saturating_sub(s.updated_at_ms) <= ttl_ms)
                }) {
                    continue;
                }
                let _io_permit = match dir_id.as_deref() {
                    Some(id) => {
                        let Some(permit) = self.scoped_session_gate(id).try_acquire_exclusive_io()
                        else {
                            continue;
                        };
                        Some(permit)
                    }
                    None => None,
                };
                if dir_id.as_deref().is_some_and(|id| {
                    self.sessions
                        .read()
                        .get(id)
                        .is_some_and(|s| now_ms.saturating_sub(s.updated_at_ms) <= ttl_ms)
                }) {
                    continue;
                }
                let manifest = path.join("manifest.json");
                let expired = match tokio::fs::read(&manifest).await {
                    Ok(raw) => serde_json::from_slice::<MultipartSession>(&raw)
                        .map_or(true, |s| now_ms.saturating_sub(s.updated_at_ms) > ttl_ms),
                    Err(_) => true,
                };
                if expired {
                    if let Some(ref id) = dir_id {
                        self.sessions.write().remove(id);
                    }
                    let _ = tokio::fs::remove_dir_all(&path).await;
                }
            }
        }
    }
}

fn validate_safe_filename(name: &str) -> Result<(), ApiError> {
    let lower = name.to_ascii_lowercase();
    if name.chars().any(char::is_control)
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || lower.contains("%2f")
        || lower.contains("%5c")
        || lower.contains("%00")
    {
        return Err(ApiError::Invalid("文件名包含非法路径或控制字符"));
    }
    Ok(())
}

fn reject_proprietary_extension(filename: &str) -> Result<(), ApiError> {
    let ext = filename
        .rsplit('.')
        .next()
        .filter(|_| filename.contains('.'))
        .map(str::to_ascii_lowercase);
    if let Some(ext_str) = ext.as_deref() {
        match ext_str {
            "osgb" => {
                return Err(ApiError::Invalid(
                    "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传",
                ));
            }
            "rvt" | "dta" => {
                return Err(ApiError::Invalid(
                    "Revit (.rvt) / 造形家 (.dta) 专有格式暂不支持直接上传，请先导出为 .glb 或 .gltf 后再上传",
                ));
            }
            "glbx" | "gltfx" => {
                return Err(ApiError::Invalid(
                    "加密模型格式 (.glbx/.gltfx) 不受支持，请导出标准未加密 .glb 或 .gltf 后再上传",
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

fn encode_asset_upload_dtpc(url: &str, id: &str, byte_len: u64, mime_type: &str) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let url_off = fbb.create_string(url);
    let key_off = fbb.create_string(id);
    let sha_off = fbb.create_string(id);
    let mime_off = fbb.create_string(mime_type);
    let msg = AssetUploadMsg::create(
        &mut fbb,
        &AssetUploadMsgArgs {
            url: Some(url_off),
            key: Some(key_off),
            sha256: Some(sha_off),
            byte_len,
            mime_type: Some(mime_off),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetUpload,
            asset_upload: Some(msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) async fn init_multipart_upload(
    State(multipart): State<MultipartUploadStore>,
    body: Bytes,
) -> Result<Response, ApiError> {
    if body.len() > MULTIPART_INIT_BODY_MAX_BYTES || !scene::is_dtpc_buffer(&body) {
        return Err(ApiError::Invalid(
            "分片上传初始化请求不是有效的 DTPC FlatBuffers",
        ));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
        .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
    if env.kind() != CatalogMessageKind::MultipartUploadInitReq {
        return Err(ApiError::Invalid(
            "DTPC 消息类型不是 MultipartUploadInitReq",
        ));
    }
    let req = env
        .multipart_upload_init_req()
        .ok_or(ApiError::Invalid("缺少 MultipartUploadInitReq 载荷"))?;
    let filename = req
        .filename()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(ref name) = filename {
        validate_safe_filename(name)?;
        reject_proprietary_extension(name)?;
    }
    let declared_mime = req
        .mime_type()
        .map(|s| s.split(';').next().unwrap_or("").trim())
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let total_bytes = req.total_bytes();
    if total_bytes == 0 || total_bytes > u64::try_from(MAX_MULTIPART_FILE_BYTES).unwrap_or(u64::MAX)
    {
        return Err(ApiError::Invalid(
            "分片上传文件大小须在 1 字节到 512 MB 之间",
        ));
    }

    let requested_chunk =
        usize::try_from(req.chunk_bytes()).unwrap_or(DEFAULT_MULTIPART_CHUNK_BYTES);
    let chunk_bytes = if requested_chunk == 0 {
        DEFAULT_MULTIPART_CHUNK_BYTES
    } else {
        requested_chunk.clamp(256 * 1024, MAX_MULTIPART_PART_BYTES)
    };

    multipart.evict_expired().await;
    let upload_id = Uuid::new_v4().to_string();
    let chunk_u32 = u32::try_from(chunk_bytes).unwrap_or(u32::MAX);
    {
        let _io_permit = multipart
            .scoped_session_gate(&upload_id)
            .acquire_exclusive_io("分片初始化服务暂时不可用")
            .await?;
        let dir = multipart.session_dir(&upload_id);
        let now_ms = Utc::now().timestamp_millis();
        let session = MultipartSession {
            filename,
            declared_mime,
            expected_total_bytes: total_bytes,
            chunk_bytes: chunk_u32,
            parts: HashMap::new(),
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        };
        if let Err(err) = multipart.persist_manifest(&upload_id, &session).await {
            let _ = tokio::fs::remove_dir_all(&dir).await;
            return Err(err);
        }
        multipart
            .sessions
            .write()
            .insert(upload_id.clone(), session);
    }

    let mut fbb = FlatBufferBuilder::new();
    let id_off = fbb.create_string(&upload_id);
    let resp = MultipartUploadInitRespMsg::create(
        &mut fbb,
        &MultipartUploadInitRespMsgArgs {
            upload_id: Some(id_off),
            chunk_bytes: chunk_u32,
            max_file_bytes: u64::try_from(MAX_MULTIPART_FILE_BYTES).unwrap_or(u64::MAX),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::MultipartUploadInitResp,
            multipart_upload_init_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(scene::fb_response(fbb.finished_data().to_vec()))
}

pub(crate) async fn get_multipart_upload_status(
    State(multipart): State<MultipartUploadStore>,
    Path(upload_id): Path<String>,
) -> Result<Response, ApiError> {
    let normalized_id = Uuid::parse_str(&upload_id)
        .map(|u| u.to_string())
        .map_err(|_| ApiError::NotFound)?;
    if !multipart.session_may_exist(&normalized_id).await {
        return Err(ApiError::NotFound);
    }
    let session = {
        let io_permit = multipart
            .scoped_session_gate(&normalized_id)
            .acquire_shared_io("分片状态服务暂时不可用")
            .await?;
        multipart
            .load_session_with_access(&normalized_id, SessionAccess::Shared(io_permit.gate()))
            .await?
            .ok_or(ApiError::NotFound)?
    };
    let mut part_numbers: Vec<u32> = session.parts.keys().copied().collect();
    part_numbers.sort_unstable();
    let uploaded_bytes = session
        .parts
        .values()
        .map(|m| m.byte_len)
        .fold(0_u64, u64::saturating_add);
    let expires_at_ms = u64::try_from(
        session
            .updated_at_ms
            .saturating_add(i64::try_from(MULTIPART_SESSION_TTL_SECS).unwrap_or(3600) * 1000)
            .max(0),
    )
    .unwrap_or(0);

    let mut fbb = FlatBufferBuilder::new();
    let id_off = fbb.create_string(&normalized_id);
    let fname_off = session.filename.as_deref().map(|s| fbb.create_string(s));
    let mime_off = session
        .declared_mime
        .as_deref()
        .map(|s| fbb.create_string(s));
    let parts_vec = fbb.create_vector(&part_numbers);
    let resp = MultipartUploadStatusRespMsg::create(
        &mut fbb,
        &MultipartUploadStatusRespMsgArgs {
            upload_id: Some(id_off),
            filename: fname_off,
            mime_type: mime_off,
            total_bytes: session.expected_total_bytes,
            chunk_bytes: if session.chunk_bytes > 0 {
                session.chunk_bytes
            } else {
                u32::try_from(DEFAULT_MULTIPART_CHUNK_BYTES).unwrap_or(u32::MAX)
            },
            uploaded_part_numbers: Some(parts_vec),
            uploaded_bytes,
            expires_at_ms,
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::MultipartUploadStatusResp,
            multipart_upload_status_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(scene::fb_response(fbb.finished_data().to_vec()))
}

pub(crate) async fn upload_multipart_part(
    State(multipart): State<MultipartUploadStore>,
    Path((upload_id, part_number)): Path<(String, u32)>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    upload_multipart_part_with_max_total(
        multipart,
        upload_id,
        part_number,
        bytes,
        MAX_MULTIPART_FILE_BYTES,
    )
    .await
}

#[cfg(test)]
#[derive(Default)]
struct PartUploadTestHooks {
    on_blocking_write: Option<Box<dyn FnOnce() + Send>>,
    on_post_rename: Option<Box<dyn FnOnce() + Send>>,
}

async fn upload_multipart_part_with_max_total(
    multipart: MultipartUploadStore,
    upload_id: String,
    part_number: u32,
    bytes: Bytes,
    max_total_bytes: usize,
) -> Result<Response, ApiError> {
    upload_multipart_part_inner(
        multipart,
        upload_id,
        part_number,
        bytes,
        max_total_bytes,
        #[cfg(test)]
        PartUploadTestHooks::default(),
    )
    .await
}

async fn upload_multipart_part_inner(
    multipart: MultipartUploadStore,
    upload_id: String,
    part_number: u32,
    bytes: Bytes,
    max_total_bytes: usize,
    #[cfg(test)] mut hooks: PartUploadTestHooks,
) -> Result<Response, ApiError> {
    let normalized_id = Uuid::parse_str(&upload_id)
        .map(|u| u.to_string())
        .map_err(|_| ApiError::NotFound)?;
    if part_number == 0 || part_number > MAX_MULTIPART_PARTS {
        return Err(ApiError::Invalid("分片编号须在 1 到 256 之间"));
    }
    if bytes.is_empty() || bytes.len() > MAX_MULTIPART_PART_BYTES {
        return Err(ApiError::Invalid("单个分片大小须在 1 字节到 16 MB 之间"));
    }
    let part_len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let max_total = u64::try_from(max_total_bytes).unwrap_or(u64::MAX);

    if !multipart.session_may_exist(&normalized_id).await {
        return Err(ApiError::NotFound);
    }
    let io_permit = multipart
        .scoped_session_gate(&normalized_id)
        .acquire_shared_io("分片处理服务暂时不可用")
        .await?;

    let Some(existing) = multipart
        .load_session_with_access(&normalized_id, SessionAccess::Shared(io_permit.gate()))
        .await?
    else {
        return Err(ApiError::NotFound);
    };
    let other_sum: u64 = existing
        .parts
        .iter()
        .filter(|(n, _)| **n != part_number)
        .map(|(_, m)| m.byte_len)
        .fold(0_u64, u64::saturating_add);
    if other_sum.saturating_add(part_len) > max_total {
        return Err(ApiError::Invalid("分片累计体积超过 512 MB 上限"));
    }

    let session_dir = multipart.session_dir(&normalized_id);
    let path = multipart.part_path(&normalized_id, part_number);
    let cancelled = Arc::new(AtomicBool::new(false));
    let cancel_guard = CancelOnDrop(Arc::clone(&cancelled));
    #[cfg(test)]
    let on_blocking_write = hooks.on_blocking_write.take();
    let (part_sha, mut staged) =
        tokio::task::spawn_blocking(move || -> Result<(String, StagedPartFile), ApiError> {
            let sha = object_store::content_hash(&bytes);
            #[cfg(test)]
            if let Some(cb) = on_blocking_write {
                cb();
            }
            if cancelled.load(Ordering::Acquire) {
                return Err(ApiError::ServiceUnavailable("分片上传已取消"));
            }
            let tmp_path = session_dir.join(format!(
                "part-{part_number:04}.{}.tmp",
                Uuid::new_v4().simple()
            ));
            if let Err(err) = std::fs::write(&tmp_path, &bytes) {
                if err.kind() == io::ErrorKind::NotFound {
                    return Err(ApiError::NotFound);
                }
                return Err(err.into());
            }
            if cancelled.load(Ordering::Acquire) {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(ApiError::ServiceUnavailable("分片上传已取消"));
            }
            Ok((
                sha,
                StagedPartFile {
                    tmp_path: Some(tmp_path),
                    io_permit: Some(io_permit),
                },
            ))
        })
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "multipart part hash/write blocking task failed");
            ApiError::ServiceUnavailable("分片处理服务暂时不可用")
        })??;
    drop(cancel_guard);

    let gate_arc = staged.gate_arc();
    {
        let _manifest_permit = gate_arc
            .manifest_permit
            .acquire()
            .await
            .map_err(|_| ApiError::ServiceUnavailable("分片处理服务暂时不可用"))?;
        let budget_check = {
            let guard = multipart.sessions.read();
            match guard.get(&normalized_id) {
                None => Err(ApiError::NotFound),
                Some(session) => {
                    let live_other_sum: u64 = session
                        .parts
                        .iter()
                        .filter(|(n, _)| **n != part_number)
                        .map(|(_, m)| m.byte_len)
                        .fold(0_u64, u64::saturating_add);
                    if live_other_sum.saturating_add(part_len) > max_total {
                        Err(ApiError::Invalid("分片累计体积超过 512 MB 上限"))
                    } else {
                        Ok(())
                    }
                }
            }
        };
        let tmp_path = staged.tmp_path().to_path_buf();
        if let Err(err) = budget_check {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            staged.disarm();
            return Err(err);
        }
        if let Err(err) = tokio::fs::rename(&tmp_path, &path).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            staged.disarm();
            return Err(err.into());
        }
        staged.disarm();
        #[cfg(test)]
        if let Some(cb) = hooks.on_post_rename.take() {
            cb();
        }
        let Some(updated_snapshot) = ({
            let mut guard = multipart.sessions.write();
            guard.get_mut(&normalized_id).map(|session| {
                session.parts.insert(
                    part_number,
                    MultipartPartMeta {
                        byte_len: part_len,
                        sha256: part_sha.clone(),
                    },
                );
                session.updated_at_ms = Utc::now().timestamp_millis();
                session.clone()
            })
        }) else {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(ApiError::NotFound);
        };
        multipart
            .persist_manifest(&normalized_id, &updated_snapshot)
            .await?;
    }
    drop(gate_arc);
    drop(staged);

    let mut fbb = FlatBufferBuilder::new();
    let sha_off = fbb.create_string(&part_sha);
    let resp = MultipartUploadPartRespMsg::create(
        &mut fbb,
        &MultipartUploadPartRespMsgArgs {
            part_number,
            byte_len: part_len,
            sha256: Some(sha_off),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::MultipartUploadPartResp,
            multipart_upload_part_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(scene::fb_response(fbb.finished_data().to_vec()))
}

pub(crate) async fn complete_multipart_upload(
    State(storage): State<ObjectStore>,
    State(multipart): State<MultipartUploadStore>,
    Path(upload_id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let normalized_id = Uuid::parse_str(&upload_id)
        .map(|u| u.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let (expected_sha256, requested_part_count) = if body.is_empty() {
        (None, None)
    } else {
        if body.len() > MULTIPART_INIT_BODY_MAX_BYTES || !scene::is_dtpc_buffer(&body) {
            return Err(ApiError::Invalid("分片完成请求不是有效的 DTPC FlatBuffers"));
        }
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
                .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
        if env.kind() != CatalogMessageKind::MultipartUploadCompleteReq {
            return Err(ApiError::Invalid(
                "DTPC 消息类型不是 MultipartUploadCompleteReq",
            ));
        }
        let req = env
            .multipart_upload_complete_req()
            .ok_or(ApiError::Invalid("缺少 MultipartUploadCompleteReq 载荷"))?;
        let sha = req
            .expected_sha256()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        let cnt = (req.part_count() > 0).then_some(req.part_count());
        (sha, cnt)
    };

    if !multipart.session_may_exist(&normalized_id).await {
        return Err(ApiError::NotFound);
    }
    let _complete_permit = multipart_complete_semaphore()
        .acquire()
        .await
        .map_err(|_| ApiError::ServiceUnavailable("分片合并服务暂时不可用"))?;
    let _io_permit = multipart
        .scoped_session_gate(&normalized_id)
        .acquire_exclusive_io("分片合并服务暂时不可用")
        .await?;

    let Some(session) = multipart
        .load_session_with_access(&normalized_id, SessionAccess::Exclusive)
        .await?
    else {
        return Err(ApiError::NotFound);
    };

    let part_count =
        requested_part_count.unwrap_or_else(|| u32::try_from(session.parts.len()).unwrap_or(0));
    if part_count == 0 || part_count > MAX_MULTIPART_PARTS {
        return Err(ApiError::Invalid("分片数量无效或尚未上传任何分片"));
    }
    let mut total_expected: usize = 0;
    let mut part_specs: Vec<(PathBuf, String)> =
        Vec::with_capacity(usize::try_from(part_count).unwrap_or(0));
    for idx in 1..=part_count {
        let meta = session
            .parts
            .get(&idx)
            .ok_or(ApiError::Invalid("分片不完整，缺少必要分片"))?;
        total_expected =
            total_expected.saturating_add(usize::try_from(meta.byte_len).unwrap_or(usize::MAX));
        part_specs.push((
            multipart.part_path(&normalized_id, idx),
            meta.sha256.clone(),
        ));
    }
    if total_expected == 0 || total_expected > MAX_MULTIPART_FILE_BYTES {
        return Err(ApiError::Invalid("分片合并体积超过 512 MB 上限"));
    }
    let _ = session.created_at_ms;
    let _ = session.expected_total_bytes;

    let filename = session.filename.clone();
    let declared_mime = session.declared_mime.clone();
    let (assembled, full_sha, content_type) =
        tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, String, Mime), ApiError> {
            let mut assembled = Vec::with_capacity(total_expected);
            let mut full_hasher = Sha256::new();
            let mut read_buf = vec![0_u8; 128 * 1024];

            for (part_path, expected_part_sha) in part_specs {
                let mut file = match std::fs::File::open(&part_path) {
                    Ok(f) => f,
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {
                        return Err(ApiError::Invalid("分片不完整，缺少必要分片"));
                    }
                    Err(err) => return Err(err.into()),
                };
                let mut part_hasher = Sha256::new();
                loop {
                    let n = file.read(&mut read_buf)?;
                    if n == 0 {
                        break;
                    }
                    if n > MAX_MULTIPART_FILE_BYTES.saturating_sub(assembled.len()) {
                        return Err(ApiError::Invalid("分片合并体积超过 512 MB 上限"));
                    }
                    let chunk = &read_buf[..n];
                    part_hasher.update(chunk);
                    full_hasher.update(chunk);
                    assembled.extend_from_slice(chunk);
                }
                if hex::encode(part_hasher.finalize()) != expected_part_sha {
                    return Err(ApiError::Invalid("分片校验和不一致，请重新上传"));
                }
            }

            let full_sha = hex::encode(full_hasher.finalize());
            if let Some(ref expected) = expected_sha256
                && full_sha != *expected
            {
                return Err(ApiError::Invalid("文件整体 SHA-256 校验失败"));
            }

            let content_type = validate_and_classify_asset_with_limit(
                filename.as_deref(),
                declared_mime.as_deref(),
                &assembled,
                MAX_MULTIPART_FILE_BYTES,
            )?;
            Ok((assembled, full_sha, content_type))
        })
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "multipart complete assembly/hash blocking task failed");
            ApiError::ServiceUnavailable("分片合并服务暂时不可用")
        })??;

    let byte_len = u64::try_from(assembled.len()).unwrap_or(u64::MAX);
    let id = storage
        .put_immutable_with_hash(
            "assets",
            "",
            Bytes::from(assembled),
            content_type.as_ref(),
            &full_sha,
        )
        .await?;
    let url = format!("/api/project-assets/{id}/{content_type}");

    multipart.sessions.write().remove(&normalized_id);
    let _ = tokio::fs::remove_dir_all(multipart.session_dir(&normalized_id)).await;

    Ok(scene::fb_response(encode_asset_upload_dtpc(
        &url,
        &id,
        byte_len,
        content_type.as_ref(),
    )))
}

pub(crate) async fn abort_multipart_upload(
    State(multipart): State<MultipartUploadStore>,
    Path(upload_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let normalized_id = Uuid::parse_str(&upload_id)
        .map(|u| u.to_string())
        .map_err(|_| ApiError::NotFound)?;
    let in_mem_or_active = multipart.has_active_session_gate(&normalized_id)
        || multipart.sessions.read().contains_key(&normalized_id);
    if !in_mem_or_active
        && !tokio::fs::try_exists(multipart.session_dir(&normalized_id))
            .await
            .unwrap_or(false)
    {
        return Ok(StatusCode::NO_CONTENT);
    }
    let _io_permit = multipart
        .scoped_session_gate(&normalized_id)
        .acquire_exclusive_io("分片清理服务暂时不可用")
        .await?;
    multipart.sessions.write().remove(&normalized_id);
    let _ = tokio::fs::remove_dir_all(multipart.session_dir(&normalized_id)).await;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn upload_asset(
    State(storage): State<ObjectStore>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::Invalid("素材文件为空"));
    }
    let filename = headers
        .get("x-asset-filename")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let declared_mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or("").trim())
        .filter(|s| !s.is_empty());

    let (content_type, content_sha) = if bytes.len() >= 64 * 1024 {
        let filename_owned = filename.map(str::to_owned);
        let declared_owned = declared_mime.map(str::to_owned);
        let bytes_for_task = bytes.clone();
        tokio::task::spawn_blocking(move || -> Result<(Mime, String), ApiError> {
            let ct = validate_and_classify_asset(
                filename_owned.as_deref(),
                declared_owned.as_deref(),
                &bytes_for_task,
            )?;
            let sha = object_store::content_hash(&bytes_for_task);
            Ok((ct, sha))
        })
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "upload_asset validate/hash blocking task failed");
            ApiError::ServiceUnavailable("素材校验服务暂时不可用")
        })??
    } else {
        let ct = validate_and_classify_asset(filename, declared_mime, &bytes)?;
        let sha = object_store::content_hash(&bytes);
        (ct, sha)
    };
    let byte_len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let id = storage
        .put_immutable_with_hash("assets", "", bytes, content_type.as_ref(), &content_sha)
        .await?;
    let url = format!("/api/project-assets/{id}/{content_type}");
    Ok(scene::fb_response(encode_asset_upload_dtpc(
        &url,
        &id,
        byte_len,
        content_type.as_ref(),
    )))
}

pub(crate) async fn read_asset(
    State(storage): State<ObjectStore>,
    headers: HeaderMap,
    Path((id, kind, subtype)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let content_type = media_type(&format!("{kind}/{subtype}")).ok_or(ApiError::NotFound)?;
    let raw_bytes = storage
        .get_immutable("assets", "", &id)
        .await?
        .ok_or(ApiError::NotFound)?;

    let (bytes, content_type_header) =
        if raw_bytes.len() >= 20 && &raw_bytes[0..8] == b"obj3\x02\x00\x00\x00" {
            let mut normalized = raw_bytes.to_vec();
            normalized[0..4].copy_from_slice(b"glTF");
            (
                Bytes::from(normalized),
                HeaderValue::from_static("model/gltf-binary"),
            )
        } else {
            let header = HeaderValue::from_str(content_type.as_ref())
                .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
            (raw_bytes, header)
        };
    let total_len = bytes.len();

    if let Some(range_raw) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some((start, end)) = parse_single_byte_range(range_raw, total_len)?
    {
        let slice = bytes.slice(start..=end);
        let content_range = HeaderValue::from_str(&format!("bytes {start}-{end}/{total_len}"))
            .unwrap_or_else(|_| HeaderValue::from_static("bytes */0"));
        let content_length = HeaderValue::from_str(&slice.len().to_string())
            .unwrap_or_else(|_| HeaderValue::from_static("0"));
        return Ok((
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, content_type_header),
                (header::ACCEPT_RANGES, HeaderValue::from_static("bytes")),
                (header::CONTENT_RANGE, content_range),
                (header::CONTENT_LENGTH, content_length),
                (
                    header::X_CONTENT_TYPE_OPTIONS,
                    HeaderValue::from_static("nosniff"),
                ),
                (
                    header::CONTENT_SECURITY_POLICY,
                    HeaderValue::from_static("sandbox"),
                ),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=31536000, immutable"),
                ),
            ],
            slice,
        )
            .into_response());
    }

    let content_length = HeaderValue::from_str(&total_len.to_string())
        .unwrap_or_else(|_| HeaderValue::from_static("0"));
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type_header),
            (header::ACCEPT_RANGES, HeaderValue::from_static("bytes")),
            (header::CONTENT_LENGTH, content_length),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
            (
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("sandbox"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            ),
        ],
        bytes,
    )
        .into_response())
}

fn parse_single_byte_range(
    header_val: &str,
    total_len: usize,
) -> Result<Option<(usize, usize)>, ApiError> {
    let Some(spec) = header_val.trim().strip_prefix("bytes=") else {
        return Ok(None);
    };
    if total_len == 0 || spec.contains(',') {
        return Err(ApiError::RangeNotSatisfiable { total_len });
    }
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return Err(ApiError::RangeNotSatisfiable { total_len });
    };
    let (start, end) = if start_str.is_empty() {
        let suffix: usize = end_str
            .trim()
            .parse()
            .map_err(|_| ApiError::RangeNotSatisfiable { total_len })?;
        if suffix == 0 {
            return Err(ApiError::RangeNotSatisfiable { total_len });
        }
        let s = total_len.saturating_sub(suffix);
        (s, total_len - 1)
    } else {
        let s: usize = start_str
            .trim()
            .parse()
            .map_err(|_| ApiError::RangeNotSatisfiable { total_len })?;
        if s >= total_len {
            return Err(ApiError::RangeNotSatisfiable { total_len });
        }
        let e = if end_str.trim().is_empty() {
            total_len - 1
        } else {
            let parsed_e: usize = end_str
                .trim()
                .parse()
                .map_err(|_| ApiError::RangeNotSatisfiable { total_len })?;
            parsed_e.min(total_len - 1)
        };
        if e < s {
            return Err(ApiError::RangeNotSatisfiable { total_len });
        }
        (s, e)
    };
    Ok(Some((start, end)))
}

pub(crate) fn validate_and_classify_asset(
    filename: Option<&str>,
    declared_mime: Option<&str>,
    bytes: &[u8],
) -> Result<Mime, ApiError> {
    validate_and_classify_asset_with_limit(filename, declared_mime, bytes, MAX_FILE_BYTES)
}

pub(crate) fn validate_and_classify_asset_with_limit(
    filename: Option<&str>,
    declared_mime: Option<&str>,
    bytes: &[u8],
    max_bytes: usize,
) -> Result<Mime, ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::Invalid("素材文件为空"));
    }
    if bytes.len() > max_bytes {
        return if max_bytes <= MAX_FILE_BYTES {
            Err(ApiError::Invalid(
                "上传文件超过 30 MB 限制；超大模型请放置于 /kits/assets/ 静态资源目录通过流式加载",
            ))
        } else {
            Err(ApiError::Invalid(
                "上传文件超过 512 MB 分片上传上限；超大模型请放置于 /kits/assets/ 静态资源目录通过流式加载",
            ))
        };
    }
    if let Some(name) = filename {
        validate_safe_filename(name)?;
    }

    reject_dangerous_or_proprietary_magic(bytes)?;

    let ext = filename
        .and_then(|name| name.rsplit('.').next())
        .filter(|_| filename.is_some_and(|n| n.contains('.')))
        .map(str::to_ascii_lowercase);

    if let Some(ref ext_str) = ext {
        return validate_by_extension(ext_str, bytes);
    }

    if let Some(mime_str) = declared_mime {
        let lower_mime = mime_str.to_ascii_lowercase();
        if lower_mime != "application/octet-stream" {
            if let Some(parsed) = media_type(&lower_mime) {
                if validate_bytes_for_mime(&parsed, bytes) {
                    return Ok(parsed);
                }
                return Err(ApiError::Invalid(
                    "文件内容与声明的 Content-Type 不匹配或已损坏",
                ));
            }
            return Err(ApiError::Invalid("不支持的上传资源 Content-Type"));
        }
    }

    sniff_asset_bytes(bytes).ok_or(ApiError::Invalid(
        "无法识别或不受支持的文件格式，请上传有效的 .glb/.gltf/.obj/.obj3/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json 或图片/音视频资源",
    ))
}

fn reject_dangerous_or_proprietary_magic(bytes: &[u8]) -> Result<(), ApiError> {
    if bytes.starts_with(b"MZ")
        || bytes.starts_with(b"\x7FELF")
        || bytes.starts_with(&[0xFE, 0xED, 0xFA, 0xCE])
        || bytes.starts_with(&[0xFE, 0xED, 0xFA, 0xCF])
        || bytes.starts_with(&[0xCE, 0xFA, 0xED, 0xFE])
        || bytes.starts_with(&[0xCF, 0xFA, 0xED, 0xFE])
        || bytes.starts_with(&[0xCA, 0xFE, 0xBA, 0xBE])
        || bytes.starts_with(b"#!")
    {
        return Err(ApiError::Invalid(
            "安全策略拒绝可执行程序或脚本文件上传（支持 .glb/.gltf/.obj/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json 及常规媒体）",
        ));
    }
    if bytes.starts_with(b"Kaydara FBX Binary") && !is_valid_fbx(bytes) {
        return Err(ApiError::Invalid(
            "损坏的二进制 FBX 文件：缺少完整文件头；请重新导出标准 FBX 7.x 或转换为 .glb 后上传",
        ));
    }
    if bytes.starts_with(b"OSGB") {
        return Err(ApiError::Invalid(
            "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传",
        ));
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_ascii_lowercase();
    let trimmed_head = head.trim_start();
    if trimmed_head.starts_with("<!doctype html")
        || trimmed_head.starts_with("<html")
        || trimmed_head.starts_with("<script")
    {
        return Err(ApiError::Invalid("安全策略拒绝 HTML 或脚本内容上传"));
    }
    Ok(())
}

fn validate_by_extension(ext: &str, bytes: &[u8]) -> Result<Mime, ApiError> {
    match ext {
        "osgb" => Err(ApiError::Invalid(
            "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传",
        )),
        "fbx" => {
            if is_valid_fbx(bytes) {
                Ok("model/fbx".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .fbx 文件：仅支持标准 Kaydara FBX 7.x 二进制或含 Vertices/PolygonVertexIndex 的 ASCII FBX，或请转换为 .glb 后上传",
                ))
            }
        }
        "rvt" | "dta" => Err(ApiError::Invalid(
            "Revit (.rvt) / 造形家 (.dta) 专有格式暂不支持直接上传，请先导出为 .glb 或 .gltf 后再上传",
        )),
        "glbx" | "gltfx" => Err(ApiError::Invalid(
            "加密模型格式 (.glbx/.gltfx) 不受支持，请导出标准未加密 .glb 或 .gltf 后再上传",
        )),
        "glb" => {
            if is_valid_glb(bytes) {
                Ok("model/gltf-binary".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .glb 文件：魔数必须为 glTF v2 且长度合法",
                ))
            }
        }
        "obj3" => {
            if is_valid_obj3(bytes) {
                Ok("model/gltf-binary".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid("无效的 .obj3 文件：缺少 obj3 v2 文件头"))
            }
        }
        "gltf" => {
            if is_valid_gltf(bytes) {
                Ok("model/gltf+json".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .gltf 文件：必须包含合法 JSON 与 asset.version",
                ))
            }
        }
        "obj" => {
            if is_valid_obj(bytes) {
                Ok("model/obj".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .obj 文件：未检测到有效的 Wavefront OBJ 几何指令",
                ))
            }
        }
        "stl" => {
            if is_valid_stl(bytes) {
                Ok("model/stl".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .stl 文件：二进制三角面长度或 ASCII solid 头校验失败",
                ))
            }
        }
        "ply" => {
            if is_valid_ply(bytes) {
                Ok("model/ply".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .ply 文件：缺少 ply / format / end_header 头",
                ))
            }
        }
        "splat" => {
            if is_valid_splat(bytes) {
                Ok("model/splat".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .splat 高斯泼溅文件：大小须为 32 字节整数倍且含有限坐标",
                ))
            }
        }
        "hdr" => {
            if is_valid_hdr(bytes) {
                Ok("image/vnd.radiance".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .hdr 环境贴图：缺少 #?RADIANCE 或 #?RGBE 文件头",
                ))
            }
        }
        "ktx2" => {
            if is_valid_ktx2(bytes) {
                Ok("image/ktx2".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid("无效的 .ktx2 纹理：缺少 KTX 20 魔数头"))
            }
        }
        "dds" => {
            if is_valid_dds(bytes) {
                Ok(mime::APPLICATION_OCTET_STREAM)
            } else {
                Err(ApiError::Invalid("无效的 .dds 纹理：缺少 DDS 文件头"))
            }
        }
        "geojson" => {
            if is_valid_geojson(bytes) {
                Ok("application/geo+json".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .geojson 文件：必须为包含有效 GeoJSON type 的 JSON 对象",
                ))
            }
        }
        "shp" => {
            if is_valid_shapefile_shp(bytes) {
                Ok("application/x-esri-shape".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .shp Shapefile 文件：缺少 ESRI 9994 文件头或版本字段",
                ))
            }
        }
        "mvt" | "pbf" => {
            if is_valid_mvt_pbf(bytes) {
                Ok("application/vnd.mapbox-vector-tile"
                    .parse()
                    .expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .mvt/.pbf 矢量瓦片：必须为合法 Protobuf 或 Gzip 压缩矢量瓦片",
                ))
            }
        }
        "gml" => {
            if is_valid_gml_xml(bytes) {
                Ok("application/gml+xml".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .gml 矢量文件：必须为合法 UTF-8 XML/GML 文档且不含不安全指令",
                ))
            }
        }
        "xml" => {
            if is_valid_gml_xml(bytes) {
                Ok("application/xml".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .xml 矢量文件：必须为合法 UTF-8 XML 文档且不含不安全指令",
                ))
            }
        }
        "b3dm" => {
            if is_valid_3dtiles_tile(bytes, b"b3dm", 28) {
                Ok("application/x-3dtiles-b3dm".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .b3dm 倾斜摄影瓦片：缺少 b3dm v1 文件头或长度不合法",
                ))
            }
        }
        "pnts" => {
            if is_valid_3dtiles_tile(bytes, b"pnts", 28) {
                Ok("application/x-3dtiles-pnts".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .pnts 点云瓦片：缺少 pnts v1 文件头或长度不合法",
                ))
            }
        }
        "i3dm" => {
            if is_valid_3dtiles_tile(bytes, b"i3dm", 32) {
                Ok("application/x-3dtiles-i3dm".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .i3dm 实例化瓦片：缺少 i3dm v1 文件头或长度不合法",
                ))
            }
        }
        "cmpt" => {
            if is_valid_3dtiles_tile(bytes, b"cmpt", 16) {
                Ok("application/x-3dtiles-cmpt".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .cmpt 复合瓦片：缺少 cmpt v1 文件头或长度不合法",
                ))
            }
        }
        "json" => {
            if is_valid_json_object(bytes) {
                Ok(mime::APPLICATION_JSON)
            } else {
                Err(ApiError::Invalid(
                    "无效的 .json / tileset.json 文件：必须为合法 UTF-8 JSON 对象",
                ))
            }
        }
        "3dl" | "cube" => {
            if is_valid_lut_text(bytes) {
                Ok(mime::TEXT_PLAIN)
            } else {
                Err(ApiError::Invalid("无效的 .3dl/.cube 色彩查找表文件"))
            }
        }
        "png" if is_valid_png(bytes) => Ok(mime::IMAGE_PNG),
        "jpg" | "jpeg" if is_valid_jpeg(bytes) => Ok(mime::IMAGE_JPEG),
        "webp" if is_valid_webp(bytes) => Ok("image/webp".parse().expect("valid mime")),
        "gif" if is_valid_gif(bytes) => Ok(mime::IMAGE_GIF),
        "bmp" if is_valid_bmp(bytes) => Ok(mime::IMAGE_BMP),
        "avif" if is_valid_avif(bytes) => Ok("image/avif".parse().expect("valid mime")),
        "svg" if is_valid_svg(bytes) => Ok(mime::IMAGE_SVG),
        "mp4" if is_valid_mp4(bytes) => Ok("video/mp4".parse().expect("valid mime")),
        "webm" if is_valid_webm(bytes) => Ok("video/webm".parse().expect("valid mime")),
        "mov" if is_valid_mp4(bytes) => Ok("video/quicktime".parse().expect("valid mime")),
        "flv" if is_valid_flv(bytes) => Ok("video/x-flv".parse().expect("valid mime")),
        "mp3" if is_valid_mp3(bytes) => Ok("audio/mpeg".parse().expect("valid mime")),
        "wav" if is_valid_wav(bytes) => Ok("audio/wav".parse().expect("valid mime")),
        "ogg" if is_valid_ogg(bytes) => Ok("audio/ogg".parse().expect("valid mime")),
        "flac" if is_valid_flac(bytes) => Ok("audio/flac".parse().expect("valid mime")),
        "pdf" if bytes.starts_with(b"%PDF-") => Ok(mime::APPLICATION_PDF),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "svg" | "mp4" | "webm"
        | "mov" | "flv" | "mp3" | "wav" | "ogg" | "flac" | "pdf" => {
            Err(ApiError::Invalid("文件内容与扩展名不匹配或已损坏"))
        }
        _ => Err(ApiError::Invalid(
            "不支持的文件扩展名，请上传 .glb/.gltf/.fbx/.obj/.obj3/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json/.shp/.mvt/.pbf/.gml/.xml/.b3dm/.pnts/.i3dm/.cmpt/.3dl/.cube 或图片/音视频资源",
        )),
    }
}

fn validate_bytes_for_mime(mime: &Mime, bytes: &[u8]) -> bool {
    match mime.as_ref() {
        "model/gltf-binary" => is_valid_glb(bytes) || is_valid_obj3(bytes),
        "model/gltf+json" => is_valid_gltf(bytes),
        "model/obj" => is_valid_obj(bytes),
        "model/stl" => is_valid_stl(bytes),
        "model/ply" => is_valid_ply(bytes),
        "model/fbx" => is_valid_fbx(bytes),
        "model/splat" => is_valid_splat(bytes),
        "image/ktx2" => is_valid_ktx2(bytes),
        "image/vnd.radiance" => is_valid_hdr(bytes),
        "image/png" => is_valid_png(bytes),
        "image/jpeg" => is_valid_jpeg(bytes),
        "image/webp" => is_valid_webp(bytes),
        "image/gif" => is_valid_gif(bytes),
        "image/bmp" => is_valid_bmp(bytes),
        "image/avif" => is_valid_avif(bytes),
        "image/svg+xml" => is_valid_svg(bytes),
        "video/mp4" | "video/quicktime" => is_valid_mp4(bytes),
        "video/webm" => is_valid_webm(bytes),
        "video/x-flv" => is_valid_flv(bytes),
        "audio/mpeg" => is_valid_mp3(bytes),
        "audio/wav" => is_valid_wav(bytes),
        "audio/ogg" | "video/ogg" => is_valid_ogg(bytes),
        "audio/flac" => is_valid_flac(bytes),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        "application/geo+json" => is_valid_geojson(bytes),
        "application/json" => is_valid_json_object(bytes),
        "application/x-esri-shape" | "application/vnd.shp" => is_valid_shapefile_shp(bytes),
        "application/vnd.mapbox-vector-tile" | "application/x-protobuf" => is_valid_mvt_pbf(bytes),
        "application/gml+xml" | "application/xml" | "text/xml" => is_valid_gml_xml(bytes),
        "application/x-3dtiles-b3dm" => is_valid_3dtiles_tile(bytes, b"b3dm", 28),
        "application/x-3dtiles-pnts" => is_valid_3dtiles_tile(bytes, b"pnts", 28),
        "application/x-3dtiles-i3dm" => is_valid_3dtiles_tile(bytes, b"i3dm", 32),
        "application/x-3dtiles-cmpt" => is_valid_3dtiles_tile(bytes, b"cmpt", 16),
        "text/plain" => !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok(),
        _ => sniff_asset_bytes(bytes).is_some(),
    }
}

fn sniff_asset_bytes(bytes: &[u8]) -> Option<Mime> {
    if is_valid_glb(bytes) {
        return "model/gltf-binary".parse().ok();
    }
    if is_valid_ply(bytes) {
        return "model/ply".parse().ok();
    }
    if is_valid_fbx(bytes) {
        return "model/fbx".parse().ok();
    }
    if is_valid_obj3(bytes) || is_valid_dds(bytes) {
        return Some(mime::APPLICATION_OCTET_STREAM);
    }
    if is_valid_ktx2(bytes) {
        return "image/ktx2".parse().ok();
    }
    if is_valid_hdr(bytes) {
        return "image/vnd.radiance".parse().ok();
    }
    if is_valid_png(bytes) {
        return Some(mime::IMAGE_PNG);
    }
    if is_valid_jpeg(bytes) {
        return Some(mime::IMAGE_JPEG);
    }
    if is_valid_webp(bytes) {
        return "image/webp".parse().ok();
    }
    if is_valid_gif(bytes) {
        return Some(mime::IMAGE_GIF);
    }
    if is_valid_bmp(bytes) {
        return Some(mime::IMAGE_BMP);
    }
    if is_valid_avif(bytes) {
        return "image/avif".parse().ok();
    }
    if is_valid_mp4(bytes) {
        return "video/mp4".parse().ok();
    }
    if is_valid_webm(bytes) {
        return "video/webm".parse().ok();
    }
    if is_valid_flv(bytes) {
        return "video/x-flv".parse().ok();
    }
    if is_valid_3dtiles_tile(bytes, b"b3dm", 28) {
        return "application/x-3dtiles-b3dm".parse().ok();
    }
    if is_valid_3dtiles_tile(bytes, b"pnts", 28) {
        return "application/x-3dtiles-pnts".parse().ok();
    }
    if is_valid_3dtiles_tile(bytes, b"i3dm", 32) {
        return "application/x-3dtiles-i3dm".parse().ok();
    }
    if is_valid_3dtiles_tile(bytes, b"cmpt", 16) {
        return "application/x-3dtiles-cmpt".parse().ok();
    }
    if is_valid_shapefile_shp(bytes) {
        return "application/x-esri-shape".parse().ok();
    }
    if bytes.starts_with(b"%PDF-") {
        return Some(mime::APPLICATION_PDF);
    }
    if is_valid_gltf(bytes) {
        return "model/gltf+json".parse().ok();
    }
    if is_valid_geojson(bytes) {
        return "application/geo+json".parse().ok();
    }
    if is_valid_json_object(bytes) {
        return Some(mime::APPLICATION_JSON);
    }
    if is_valid_stl(bytes) {
        return "model/stl".parse().ok();
    }
    if is_valid_obj(bytes) {
        return "model/obj".parse().ok();
    }
    if is_valid_splat(bytes) {
        return "model/splat".parse().ok();
    }
    None
}

fn is_valid_glb(bytes: &[u8]) -> bool {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        return false;
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let declared_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    if version != 2 || declared_len < 20 || declared_len > bytes.len() {
        return false;
    }
    let mut offset = 12_usize;
    let mut chunk_index = 0_usize;
    while offset < declared_len {
        let Some(header_end) = offset.checked_add(8) else {
            return false;
        };
        if header_end > declared_len {
            return false;
        }
        let chunk_len = u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        let chunk_type = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]);
        if chunk_index == 0 && chunk_type != 0x4E4F_534A {
            return false;
        }
        let Some(next_offset) = header_end.checked_add(chunk_len) else {
            return false;
        };
        if next_offset > declared_len {
            return false;
        }
        offset = next_offset;
        chunk_index += 1;
    }
    chunk_index > 0 && offset == declared_len
}

fn is_valid_obj3(bytes: &[u8]) -> bool {
    bytes.len() >= 20 && &bytes[0..8] == b"obj3\x02\x00\x00\x00"
}

fn is_valid_gltf(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    let Ok(serde_json::Value::Object(root)) = serde_json::from_str::<serde_json::Value>(trimmed)
    else {
        return false;
    };
    let Some(serde_json::Value::Object(asset)) = root.get("asset") else {
        return false;
    };
    asset
        .get("version")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|v| !v.trim().is_empty())
}

fn is_valid_obj(bytes: &[u8]) -> bool {
    if bytes.contains(&0) {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    text.lines().any(|line| {
        let t = line.trim_start();
        t.starts_with("v ")
            || t.starts_with("vn ")
            || t.starts_with("vt ")
            || t.starts_with("f ")
            || t.starts_with("o ")
            || t.starts_with("g ")
            || t.starts_with("mtllib ")
            || t.starts_with("usemtl ")
    })
}

fn is_valid_stl(bytes: &[u8]) -> bool {
    if bytes.len() >= 5
        && bytes[..5].eq_ignore_ascii_case(b"solid")
        && let Ok(text) = std::str::from_utf8(bytes)
    {
        let lower = text.to_ascii_lowercase();
        if lower.contains("facet") && lower.contains("endsolid") {
            return true;
        }
    }
    if bytes.len() >= 84 {
        let tris = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
        if let Some(expected) = tris.checked_mul(50).and_then(|v| v.checked_add(84)) {
            return expected == bytes.len();
        }
    }
    false
}

fn is_valid_ply(bytes: &[u8]) -> bool {
    if !(bytes.starts_with(b"ply\n") || bytes.starts_with(b"ply\r\n")) {
        return false;
    }
    let header_len = bytes.len().min(4096);
    let header = String::from_utf8_lossy(&bytes[..header_len]);
    header.contains("format ") && header.contains("end_header")
}

fn is_valid_splat(bytes: &[u8]) -> bool {
    if bytes.len() < 32 {
        return false;
    }
    let (records, remainder) = bytes.as_chunks::<32>();
    if !remainder.is_empty() {
        return false;
    }
    for record in records {
        for i in 0..6 {
            let off = i * 4;
            let val = f32::from_le_bytes([
                record[off],
                record[off + 1],
                record[off + 2],
                record[off + 3],
            ]);
            if !val.is_finite() {
                return false;
            }
        }
    }
    true
}

fn is_valid_hdr(bytes: &[u8]) -> bool {
    bytes.starts_with(b"#?RADIANCE") || bytes.starts_with(b"#?RGBE")
}

fn is_valid_ktx2(bytes: &[u8]) -> bool {
    bytes.len() >= 80 && bytes.starts_with(b"\xABKTX 20\xBB\r\n\x1A\n")
}

fn is_valid_dds(bytes: &[u8]) -> bool {
    bytes.len() >= 128
        && &bytes[0..4] == b"DDS "
        && u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) == 124
}

fn is_valid_json_object(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    matches!(
        serde_json::from_str::<serde_json::Value>(trimmed),
        Ok(serde_json::Value::Object(_))
    )
}

fn is_valid_geojson(bytes: &[u8]) -> bool {
    const GEOJSON_TYPES: [&str; 9] = [
        "FeatureCollection",
        "Feature",
        "Point",
        "MultiPoint",
        "LineString",
        "MultiLineString",
        "Polygon",
        "MultiPolygon",
        "GeometryCollection",
    ];
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    let Ok(serde_json::Value::Object(root)) = serde_json::from_str::<serde_json::Value>(trimmed)
    else {
        return false;
    };
    root.get("type")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|t| GEOJSON_TYPES.contains(&t))
}

fn is_valid_lut_text(bytes: &[u8]) -> bool {
    if bytes.contains(&0) {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    text.lines().any(|line| {
        let t = line.trim();
        t.starts_with("LUT_3D_SIZE")
            || t.starts_with("LUT_1D_SIZE")
            || t.starts_with("3DMESH")
            || (t.split_whitespace().count() == 3
                && t.split_whitespace()
                    .all(|p| p.parse::<f64>().is_ok_and(f64::is_finite)))
    })
}

fn is_valid_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

fn is_valid_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF]
}

fn is_valid_webp(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
}

fn is_valid_gif(bytes: &[u8]) -> bool {
    bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")
}

fn is_valid_bmp(bytes: &[u8]) -> bool {
    bytes.starts_with(b"BM")
}

fn is_valid_avif(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
}

fn is_valid_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let lower = text.to_ascii_lowercase();
    lower.contains("<svg") && !lower.contains("<script")
}

fn is_valid_mp4(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && (&bytes[4..8] == b"ftyp" || &bytes[4..8] == b"moov" || &bytes[4..8] == b"wide")
}

fn is_valid_webm(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3])
}

fn is_valid_mp3(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
}

fn is_valid_wav(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE"
}

fn is_valid_ogg(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS")
}

fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

fn is_valid_fbx(bytes: &[u8]) -> bool {
    if bytes.len() >= 27 && bytes.starts_with(b"Kaydara FBX Binary  \0") {
        return true;
    }
    let head = &bytes[..bytes.len().min(64 * 1024)];
    (contains_subslice(head, b"; FBX") || contains_subslice(head, b"FBXHeaderExtension:"))
        && contains_subslice(bytes, b"Vertices:")
        && contains_subslice(bytes, b"PolygonVertexIndex:")
}

fn is_valid_flac(bytes: &[u8]) -> bool {
    bytes.starts_with(b"fLaC")
}

fn is_valid_flv(bytes: &[u8]) -> bool {
    bytes.len() >= 9 && &bytes[0..3] == b"FLV" && bytes[3] == 1
}

fn is_valid_3dtiles_tile(bytes: &[u8], magic: &[u8; 4], min_header_len: usize) -> bool {
    if bytes.len() < min_header_len || &bytes[0..4] != magic {
        return false;
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let byte_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    version == 1 && byte_len >= min_header_len && byte_len <= bytes.len()
}

fn is_valid_shapefile_shp(bytes: &[u8]) -> bool {
    if bytes.len() < 100 {
        return false;
    }
    let file_code = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let version = u32::from_le_bytes([bytes[28], bytes[29], bytes[30], bytes[31]]);
    file_code == 9994 && version == 1000
}

fn read_pb_varint_bounded(bytes: &[u8], pos: &mut usize) -> Option<u64> {
    let mut val = 0_u64;
    let mut shift = 0_u32;
    while *pos < bytes.len() && shift < 64 {
        let b = bytes[*pos];
        *pos += 1;
        val |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some(val);
        }
        shift += 7;
    }
    None
}

fn is_valid_mvt_pbf(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    // Gzip-compressed MVT / PBF tiles start with 0x1F 0x8B and deflate method 0x08.
    if bytes.len() >= 10 && bytes[0] == 0x1f && bytes[1] == 0x8b && bytes[2] == 0x08 {
        return true;
    }
    // Reject obvious HTML/text/script smuggling disguised as .mvt/.pbf.
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(64)]).to_ascii_lowercase();
    if head.trim_start().starts_with("<html")
        || head.trim_start().starts_with("<!doctype")
        || head.trim_start().starts_with("<script")
    {
        return false;
    }
    // Walk top-level Protobuf fields cleanly without out-of-bounds spans, requiring at least one
    // length-delimited field (wire type 2 — every MVT Tile contains `repeated Layer layers = 3`)
    // so short plain-ASCII scripts like `alert(1);` cannot accidentally parse as fixed64 fields.
    let mut pos = 0_usize;
    let mut fields = 0_usize;
    let mut has_length_delimited = false;
    while pos < bytes.len() && fields < 128 {
        let Some(tag) = read_pb_varint_bounded(bytes, &mut pos) else {
            return false;
        };
        let field_num = tag >> 3;
        let wire_type = tag & 7;
        if field_num == 0 {
            return false;
        }
        match wire_type {
            0 => {
                if read_pb_varint_bounded(bytes, &mut pos).is_none() {
                    return false;
                }
            }
            1 => {
                if pos.checked_add(8).is_none_or(|end| end > bytes.len()) {
                    return false;
                }
                pos += 8;
            }
            2 => {
                let Some(len) = read_pb_varint_bounded(bytes, &mut pos) else {
                    return false;
                };
                let Ok(len_usize) = usize::try_from(len) else {
                    return false;
                };
                if pos
                    .checked_add(len_usize)
                    .is_none_or(|end| end > bytes.len())
                {
                    return false;
                }
                pos += len_usize;
                has_length_delimited = true;
            }
            5 => {
                if pos.checked_add(4).is_none_or(|end| end > bytes.len()) {
                    return false;
                }
                pos += 4;
            }
            _ => return false,
        }
        fields += 1;
    }
    fields > 0 && has_length_delimited && (pos == bytes.len() || fields == 128)
}

fn is_valid_gml_xml(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.contains(&0) {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    if !trimmed.starts_with('<') || !trimmed.ends_with('>') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("<!entity")
        || lower.contains("<!doctype")
        || lower.contains("<script")
        || lower.contains("javascript:")
    {
        return false;
    }
    // Must contain at least one closing tag or self-closing XML element.
    trimmed.contains("</") || trimmed.contains("/>")
}

fn media_type(value: &str) -> Option<Mime> {
    let (kind, subtype) = value.split_once('/')?;
    if !(matches!(kind, "image" | "video" | "audio")
        || matches!(
            value,
            "model/gltf-binary"
                | "model/gltf+json"
                | "model/obj"
                | "model/stl"
                | "model/ply"
                | "model/fbx"
                | "model/splat"
                | "application/pdf"
                | "application/octet-stream"
                | "application/geo+json"
                | "application/json"
                | "application/x-esri-shape"
                | "application/vnd.shp"
                | "application/vnd.mapbox-vector-tile"
                | "application/x-protobuf"
                | "application/gml+xml"
                | "application/xml"
                | "application/x-3dtiles-b3dm"
                | "application/x-3dtiles-pnts"
                | "application/x-3dtiles-i3dm"
                | "application/x-3dtiles-cmpt"
                | "text/xml"
                | "text/plain"
        ))
        || subtype.is_empty()
        || subtype.len() > 64
        || !subtype
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"+.-_".contains(&byte))
    {
        return None;
    }
    value.parse().ok()
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use axum::{
        body::{Body, to_bytes},
        extract::FromRef,
        http::{Request, StatusCode, header},
    };
    use flatbuffers::FlatBufferBuilder;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use super::{
        MAX_FILE_BYTES, MAX_MULTIPART_FILE_BYTES, MultipartUploadStore, media_type,
        parse_single_byte_range, validate_and_classify_asset,
        validate_and_classify_asset_with_limit,
    };
    use crate::{
        error::ApiError,
        object_store::{self, ObjectStore},
        project_catalog_generated::{
            CatalogMessageKind, MultipartUploadCompleteReqMsg, MultipartUploadCompleteReqMsgArgs,
            MultipartUploadInitReqMsg, MultipartUploadInitReqMsgArgs, ProjectCatalogEnvelope,
            ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
            root_as_project_catalog_envelope_with_opts,
        },
        project_files,
        scene::dtpc_verifier_options,
    };

    #[derive(Clone)]
    struct TestAssetsState {
        storage: ObjectStore,
        multipart: MultipartUploadStore,
    }

    impl FromRef<TestAssetsState> for ObjectStore {
        fn from_ref(s: &TestAssetsState) -> Self {
            s.storage.clone()
        }
    }

    impl FromRef<TestAssetsState> for MultipartUploadStore {
        fn from_ref(s: &TestAssetsState) -> Self {
            s.multipart.clone()
        }
    }

    fn test_state(storage: ObjectStore) -> TestAssetsState {
        let multipart = MultipartUploadStore::new(storage.local_fallback_root());
        TestAssetsState { storage, multipart }
    }

    fn minimal_glb() -> Vec<u8> {
        let json_chunk = br#"{"asset":{"version":"2.0"}} "#; // 28 bytes (4-byte aligned)
        let total_len = 12 + 8 + json_chunk.len();
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2_u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_chunk.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
        out.extend_from_slice(json_chunk);
        out
    }

    fn minimal_dds() -> Vec<u8> {
        let mut out = vec![0_u8; 128];
        out[0..4].copy_from_slice(b"DDS ");
        out[4..8].copy_from_slice(&124_u32.to_le_bytes());
        out
    }

    fn minimal_ktx2() -> Vec<u8> {
        let mut out = vec![0_u8; 80];
        out[0..12].copy_from_slice(b"\xABKTX 20\xBB\r\n\x1A\n");
        out
    }

    #[test]
    fn validates_supported_3d_and_media_formats() {
        assert_eq!(
            validate_and_classify_asset(Some("model.glb"), None, &minimal_glb())
                .expect("glb")
                .as_ref(),
            "model/gltf-binary"
        );
        // obj3 v2 normalized to glTF v2 (.glb) passes as model/gltf-binary
        let mut normalized_obj3 = minimal_glb();
        assert_eq!(&normalized_obj3[0..4], b"glTF");
        assert_eq!(
            validate_and_classify_asset(
                Some("building.glb"),
                Some("model/gltf-binary"),
                &normalized_obj3,
            )
            .expect("normalized obj3 as glb")
            .as_ref(),
            "model/gltf-binary"
        );
        normalized_obj3[0..4].copy_from_slice(b"obj3");
        assert!(validate_and_classify_asset(Some("building.obj3"), None, &normalized_obj3).is_ok());

        assert_eq!(
            validate_and_classify_asset(
                Some("scene.gltf"),
                None,
                br#"{"asset":{"version":"2.0"}}"#
            )
            .expect("gltf")
            .as_ref(),
            "model/gltf+json"
        );
        assert_eq!(
            validate_and_classify_asset(Some("mesh.obj"), None, b"v 0 0 0\nf 1 1 1\n")
                .expect("obj")
                .as_ref(),
            "model/obj"
        );
        let mut bin_stl = vec![0_u8; 84 + 50];
        bin_stl[80..84].copy_from_slice(&1_u32.to_le_bytes());
        assert_eq!(
            validate_and_classify_asset(Some("part.stl"), None, &bin_stl)
                .expect("stl")
                .as_ref(),
            "model/stl"
        );
        assert_eq!(
            validate_and_classify_asset(
                Some("cloud.ply"),
                None,
                b"ply\nformat ascii 1.0\nend_header\n"
            )
            .expect("ply")
            .as_ref(),
            "model/ply"
        );
        assert_eq!(
            validate_and_classify_asset(
                None,
                Some("model/ply"),
                b"ply\nformat ascii 1.0\nend_header\n"
            )
            .expect("filename-less ply")
            .as_ref(),
            "model/ply"
        );
        assert_eq!(
            validate_and_classify_asset(Some("gs.splat"), None, &[0_u8; 64])
                .expect("splat")
                .as_ref(),
            "model/splat"
        );
        assert_eq!(
            validate_and_classify_asset(None, Some("model/splat"), &[0_u8; 64])
                .expect("splat by mime")
                .as_ref(),
            "model/splat"
        );
        assert_eq!(
            validate_and_classify_asset(
                Some("sky.hdr"),
                None,
                b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n"
            )
            .expect("hdr")
            .as_ref(),
            "image/vnd.radiance"
        );
        assert_eq!(
            validate_and_classify_asset(Some("env.ktx2"), None, &minimal_ktx2())
                .expect("ktx2")
                .as_ref(),
            "image/ktx2"
        );
        assert!(validate_and_classify_asset(Some("tex.dds"), None, &minimal_dds()).is_ok());
        assert_eq!(
            validate_and_classify_asset(
                Some("map.geojson"),
                None,
                br#"{"type":"FeatureCollection"}"#
            )
            .expect("geojson")
            .as_ref(),
            "application/geo+json"
        );
        assert!(
            validate_and_classify_asset(Some("grade.cube"), None, b"LUT_3D_SIZE 2\n0 0 0\n")
                .is_ok()
        );
        assert_eq!(
            validate_and_classify_asset(
                Some("asset.obj3"),
                None,
                b"obj3\x02\x00\x00\x00{\"asset\":{}}"
            )
            .expect("obj3")
            .as_ref(),
            "model/gltf-binary"
        );
        assert!(
            validate_and_classify_asset(None, Some("model/gltf-binary"), &minimal_glb()).is_ok()
        );
        let mut raw_obj3 = minimal_glb();
        raw_obj3[0..4].copy_from_slice(b"obj3");
        assert_eq!(
            validate_and_classify_asset(None, Some("model/gltf-binary"), &raw_obj3)
                .expect("filename-less obj3 with model/gltf-binary")
                .as_ref(),
            "model/gltf-binary"
        );
        assert!(super::validate_bytes_for_mime(
            &"model/gltf-binary".parse().expect("valid mime"),
            &raw_obj3
        ));
    }

    #[test]
    fn rejects_malformed_3d_chunks_headers_and_json_payloads() {
        // GLB with truncated/overflowing chunk0 length
        let mut bad_glb_chunk = minimal_glb();
        bad_glb_chunk[12..16].copy_from_slice(&999_999_u32.to_le_bytes());
        assert!(validate_and_classify_asset(Some("bad_chunk.glb"), None, &bad_glb_chunk).is_err());

        // GLB with chunk0 type != JSON
        let mut bad_glb_type = minimal_glb();
        bad_glb_type[16..20].copy_from_slice(b"BIN\x00");
        assert!(validate_and_classify_asset(Some("bad_type.glb"), None, &bad_glb_type).is_err());

        // KTX2 truncated below 80-byte header
        assert!(
            validate_and_classify_asset(Some("short.ktx2"), None, b"\xABKTX 20\xBB\r\n\x1A\nrest")
                .is_err()
        );

        // Splat with finite record 0 and Infinity/NaN in record 1
        let mut bad_splat = vec![0_u8; 64];
        bad_splat[32..36].copy_from_slice(&f32::INFINITY.to_le_bytes());
        assert!(validate_and_classify_asset(Some("bad.splat"), None, &bad_splat).is_err());

        // GLTF invalid JSON or missing asset.version
        assert!(
            validate_and_classify_asset(
                Some("bad.gltf"),
                None,
                br#"{invalid json, "asset": 1, "version": "2.0"}"#,
            )
            .is_err()
        );
        assert!(
            validate_and_classify_asset(Some("no_ver.gltf"), None, br#"{"asset":{}}"#).is_err()
        );

        // GeoJSON / JSON invalid syntax or array root
        assert!(
            validate_and_classify_asset(Some("bad.geojson"), None, br#"{not: valid json}"#)
                .is_err()
        );
        assert!(validate_and_classify_asset(Some("arr.geojson"), None, br#"[1, 2, 3]"#).is_err());
        assert!(
            validate_and_classify_asset(Some("no_type.geojson"), None, br#"{"foo":"bar"}"#)
                .is_err()
        );
        assert!(validate_and_classify_asset(Some("arr.json"), None, br#"[1, 2, 3]"#).is_err());

        // DDS with invalid dwSize != 124
        let mut bad_dds = minimal_dds();
        bad_dds[4..8].copy_from_slice(&0_u32.to_le_bytes());
        assert!(validate_and_classify_asset(Some("bad.dds"), None, &bad_dds).is_err());

        // LUT garbage text
        assert!(
            validate_and_classify_asset(Some("bad.cube"), None, b"hello world not a lut").is_err()
        );
    }

    #[test]
    fn rejects_dangerous_proprietary_and_oversized_files_with_hints() {
        let exe_err = validate_and_classify_asset(Some("bad.exe"), None, b"MZ\x90\x00")
            .expect_err("exe rejected");
        assert!(exe_err.to_string().contains("可执行"));

        let osgb_err =
            validate_and_classify_asset(Some("tile.osgb"), None, b"OSGB\x01\x00\x00\x00")
                .expect_err("osgb rejected");
        assert!(osgb_err.to_string().contains("GISBox"));

        let fbx_err =
            validate_and_classify_asset(Some("model.fbx"), None, b"Kaydara FBX Binary  \x00")
                .expect_err("truncated fbx rejected");
        assert!(fbx_err.to_string().contains(".glb"));

        let mut valid_bin_fbx = Vec::with_capacity(32);
        valid_bin_fbx.extend_from_slice(b"Kaydara FBX Binary  \x00\x1a\x00");
        valid_bin_fbx.extend_from_slice(&7400_u32.to_le_bytes());
        valid_bin_fbx.extend_from_slice(&[0_u8; 5]);
        let bin_mime = validate_and_classify_asset(Some("mesh.fbx"), None, &valid_bin_fbx)
            .expect("valid binary fbx accepted");
        assert_eq!(bin_mime.as_ref(), "model/fbx");

        let ascii_fbx = br#"; FBX 7.4.0
Objects: { Geometry: 1, "G", "Mesh" { Vertices: *9 { a: 0,0,0,1,0,0,0,1,0 } PolygonVertexIndex: *3 { a: 0,1,-3 } } }"#;
        let ascii_mime = validate_and_classify_asset(Some("tri.fbx"), None, ascii_fbx)
            .expect("valid ascii fbx accepted");
        assert_eq!(ascii_mime.as_ref(), "model/fbx");
        assert!(media_type("model/fbx").is_some());

        assert!(validate_and_classify_asset(Some("bad.glb"), None, b"not-glb").is_err());
        assert!(validate_and_classify_asset(Some("revit.rvt"), None, b"rvt").is_err());
        assert!(validate_and_classify_asset(Some("enc.glbx"), None, b"glbx").is_err());

        let too_big = vec![0_u8; MAX_FILE_BYTES + 1];
        let size_err = validate_and_classify_asset(Some("huge.splat"), None, &too_big)
            .expect_err("over 30 MiB rejected");
        assert!(size_err.to_string().contains("30 MB"));
    }

    #[test]
    fn media_type_and_byte_range_parsing_work() {
        assert!(media_type("model/gltf-binary").is_some());
        assert!(media_type("model/gltf+json").is_some());
        assert!(media_type("image/ktx2").is_some());
        assert!(media_type("application/geo+json").is_some());

        assert_eq!(
            parse_single_byte_range("bytes=0-3", 10).expect("range"),
            Some((0, 3))
        );
        assert_eq!(
            parse_single_byte_range("bytes=5-", 10).expect("open range"),
            Some((5, 9))
        );
        assert_eq!(
            parse_single_byte_range("bytes=-4", 10).expect("suffix range"),
            Some((6, 9))
        );
        assert!(matches!(
            parse_single_byte_range("bytes=20-30", 10),
            Err(ApiError::RangeNotSatisfiable { total_len: 10 })
        ));
    }

    #[tokio::test]
    async fn upload_asset_route_returns_dtpc_kits_assets_hint_for_over_30_mib() {
        let storage =
            ObjectStore::for_test("http://127.0.0.1:9", PathBuf::from(".")).expect("test storage");
        let app = crate::project_assets_router().with_state(test_state(storage));

        let payload = vec![0_u8; project_files::MAX_FILE_BYTES + 1];
        let req = Request::builder()
            .method("POST")
            .uri("/api/project-assets")
            .header("x-asset-filename", "huge.splat")
            .body(Body::from(payload))
            .expect("build request");

        let resp = app.oneshot(req).await.expect("oneshot response");
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read body");
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("valid DTPC envelope");
        assert_eq!(env.kind(), CatalogMessageKind::Error);
        let msg = env.error_message().expect("error message");
        assert!(
            msg.contains("/kits/assets/"),
            "expected /kits/assets/ hint, got: {msg}"
        );
    }

    #[tokio::test]
    async fn read_asset_route_returns_416_with_content_range_on_unsatisfiable_range() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0_u8; 2048];
                let _ = stream.read(&mut buf).await;
                let resp =
                    b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n0123456789";
                let _ = stream.write_all(resp).await;
            }
        });

        let storage = ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from("."))
            .expect("test storage");
        let app = crate::project_assets_router().with_state(test_state(storage));

        let valid_hash = "0".repeat(64);
        let req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .header(header::RANGE, "bytes=20-30")
            .body(Body::empty())
            .expect("build request");

        let resp = app.oneshot(req).await.expect("oneshot response");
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
    async fn read_asset_normalizes_obj3_magic_and_serves_gltf_binary_mime() {
        let mut obj3_bytes = minimal_glb();
        obj3_bytes[0..4].copy_from_slice(b"obj3");
        let payload = obj3_bytes.clone();

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0_u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(&payload).await;
                }
            }
        });

        let storage = ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from("."))
            .expect("test storage");
        let app = crate::project_assets_router().with_state(test_state(storage));

        let valid_hash = "1".repeat(64);
        let full_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .body(Body::empty())
            .expect("build full request");
        let full_resp = app.clone().oneshot(full_req).await.expect("full response");
        assert_eq!(full_resp.status(), StatusCode::OK);
        assert_eq!(
            full_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("model/gltf-binary")
        );
        let full_body = to_bytes(full_resp.into_body(), 1024 * 64)
            .await
            .expect("read full body");
        assert_eq!(&full_body[0..8], b"glTF\x02\x00\x00\x00");
        assert_eq!(&full_body[8..], &obj3_bytes[8..]);

        let range_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .header(header::RANGE, "bytes=0-3")
            .body(Body::empty())
            .expect("build range request");
        let range_resp = app.oneshot(range_req).await.expect("range response");
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("model/gltf-binary")
        );
        let range_body = to_bytes(range_resp.into_body(), 1024)
            .await
            .expect("read range body");
        assert_eq!(&range_body[..], b"glTF");
    }

    #[tokio::test]
    async fn tier5_adversarial_multipart_range_truncated_obj3_and_path_traversal_filename() {
        // 1. Path traversal ..%2f and null-byte filenames rejected cleanly
        assert!(
            validate_and_classify_asset(Some("..%2fetc/passwd.glb"), None, &minimal_glb()).is_err()
        );
        assert!(validate_and_classify_asset(Some("evil\0.glb"), None, &minimal_glb()).is_err());
        assert!(validate_and_classify_asset(Some("../secret.glb"), None, &minimal_glb()).is_err());

        // 2. Truncated 16-byte .obj3 rejected by validation and NOT rewritten to glTF in read_asset
        let truncated_obj3 = b"obj3\x02\x00\x00\x0012345678".to_vec();
        assert_eq!(truncated_obj3.len(), 16);
        assert!(validate_and_classify_asset(Some("short.obj3"), None, &truncated_obj3).is_err());

        // 3. Multipart HTTP Range: bytes=0-0, 2-3 rejected with 416 Range Not Satisfiable + DTPC Error
        assert!(matches!(
            parse_single_byte_range("bytes=0-0, 2-3", 10),
            Err(ApiError::RangeNotSatisfiable { total_len: 10 })
        ));

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0_u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        truncated_obj3.len()
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(&truncated_obj3).await;
                }
            }
        });

        let storage = ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from("."))
            .expect("test storage");
        let app = crate::project_assets_router().with_state(test_state(storage));
        let valid_hash = "2".repeat(64);

        let multipart_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .header(header::RANGE, "bytes=0-0, 2-3")
            .body(Body::empty())
            .expect("multipart range req");
        let multipart_resp = app.clone().oneshot(multipart_req).await.expect("resp");
        assert_eq!(multipart_resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        let err_body = to_bytes(multipart_resp.into_body(), 1024 * 64)
            .await
            .expect("err body");
        let err_env =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &err_body)
                .expect("valid DTPC error");
        assert_eq!(err_env.kind(), CatalogMessageKind::Error);

        // Truncated 16-byte obj3 falls back safely without out-of-bounds panic or glTF mime rewrite
        let short_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .body(Body::empty())
            .expect("short obj3 req");
        let short_resp = app.oneshot(short_req).await.expect("short resp");
        assert_eq!(short_resp.status(), StatusCode::OK);
        assert_eq!(
            short_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/octet-stream")
        );
    }

    #[tokio::test]
    async fn multipart_upload_supports_out_of_order_parts_abort_and_over_30_mib_limit() {
        let tmp_dir = std::env::temp_dir().join(format!("dt-mp-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).expect("create tmp dir");

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            for _ in 0..4 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = vec![0_u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req_head = String::from_utf8_lossy(&buf[..n]);
                    let resp = if req_head.starts_with("HEAD ") {
                        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    } else {
                        "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    };
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            }
        });

        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), tmp_dir.clone()).expect("storage");
        let app = crate::project_assets_router().with_state(test_state(storage));

        // Proprietary .rvt rejected on init
        let mut fbb_bad = FlatBufferBuilder::new();
        let bad_name = fbb_bad.create_string("scene.rvt");
        let bad_req = MultipartUploadInitReqMsg::create(
            &mut fbb_bad,
            &MultipartUploadInitReqMsgArgs {
                filename: Some(bad_name),
                total_bytes: 1024,
                ..Default::default()
            },
        );
        let bad_env = ProjectCatalogEnvelope::create(
            &mut fbb_bad,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadInitReq,
                multipart_upload_init_req: Some(bad_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb_bad, bad_env);
        let resp_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/project-assets/uploads")
                    .body(Body::from(fbb_bad.finished_data().to_vec()))
                    .expect("bad init"),
            )
            .await
            .expect("resp");
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // Over 30 MiB allowed by multipart classifier up to 512 MiB
        let over_30 = vec![0_u8; MAX_FILE_BYTES + 64];
        assert!(
            validate_and_classify_asset_with_limit(
                Some("big.splat"),
                None,
                &over_30,
                MAX_MULTIPART_FILE_BYTES,
            )
            .is_ok()
        );

        // Valid init -> part 2 -> part 1 -> mismatch complete -> valid complete
        let glb = minimal_glb();
        let mid = glb.len() / 2;
        let part1 = glb[..mid].to_vec();
        let part2 = glb[mid..].to_vec();
        let full_sha = object_store::content_hash(&glb);

        let mut fbb = FlatBufferBuilder::new();
        let name = fbb.create_string("building.glb");
        let mime = fbb.create_string("model/gltf-binary");
        let init_req = MultipartUploadInitReqMsg::create(
            &mut fbb,
            &MultipartUploadInitReqMsgArgs {
                filename: Some(name),
                mime_type: Some(mime),
                total_bytes: glb.len() as u64,
                chunk_bytes: 0,
            },
        );
        let init_env = ProjectCatalogEnvelope::create(
            &mut fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadInitReq,
                multipart_upload_init_req: Some(init_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb, init_env);
        let init_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/project-assets/uploads")
                    .body(Body::from(fbb.finished_data().to_vec()))
                    .expect("init req"),
            )
            .await
            .expect("init resp");
        assert_eq!(init_resp.status(), StatusCode::OK);
        let init_body = to_bytes(init_resp.into_body(), 1024 * 64)
            .await
            .expect("init body");
        let init_parsed =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &init_body)
                .expect("init env");
        let upload_id = init_parsed
            .multipart_upload_init_resp()
            .expect("resp")
            .upload_id()
            .to_owned();

        // Upload part 2 first, then part 1
        let p2_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/parts/2"))
                    .body(Body::from(part2))
                    .expect("p2"),
            )
            .await
            .expect("p2 resp");
        assert_eq!(p2_resp.status(), StatusCode::OK);
        let p1_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/parts/1"))
                    .body(Body::from(part1))
                    .expect("p1"),
            )
            .await
            .expect("p1 resp");
        assert_eq!(p1_resp.status(), StatusCode::OK);

        // SHA-256 mismatch rejected
        let mut fbb_bad_sha = FlatBufferBuilder::new();
        let wrong_sha = fbb_bad_sha.create_string(&"f".repeat(64));
        let bad_c = MultipartUploadCompleteReqMsg::create(
            &mut fbb_bad_sha,
            &MultipartUploadCompleteReqMsgArgs {
                expected_sha256: Some(wrong_sha),
                part_count: 2,
            },
        );
        let bad_c_env = ProjectCatalogEnvelope::create(
            &mut fbb_bad_sha,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadCompleteReq,
                multipart_upload_complete_req: Some(bad_c),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb_bad_sha, bad_c_env);
        let bad_c_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/complete"))
                    .body(Body::from(fbb_bad_sha.finished_data().to_vec()))
                    .expect("bad complete"),
            )
            .await
            .expect("resp");
        assert_eq!(bad_c_resp.status(), StatusCode::BAD_REQUEST);

        // Matching complete succeeds and returns AssetUploadMsg
        let mut fbb_ok = FlatBufferBuilder::new();
        let ok_sha = fbb_ok.create_string(&full_sha);
        let ok_c = MultipartUploadCompleteReqMsg::create(
            &mut fbb_ok,
            &MultipartUploadCompleteReqMsgArgs {
                expected_sha256: Some(ok_sha),
                part_count: 2,
            },
        );
        let ok_c_env = ProjectCatalogEnvelope::create(
            &mut fbb_ok,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadCompleteReq,
                multipart_upload_complete_req: Some(ok_c),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb_ok, ok_c_env);
        let ok_c_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/complete"))
                    .body(Body::from(fbb_ok.finished_data().to_vec()))
                    .expect("ok complete"),
            )
            .await
            .expect("resp");
        assert_eq!(ok_c_resp.status(), StatusCode::OK);
        let ok_body = to_bytes(ok_c_resp.into_body(), 1024 * 64)
            .await
            .expect("ok body");
        let ok_parsed =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &ok_body)
                .expect("ok env");
        assert_eq!(ok_parsed.kind(), CatalogMessageKind::AssetUpload);
        assert_eq!(
            ok_parsed.asset_upload().expect("upload").sha256(),
            Some(full_sha.as_str())
        );

        // Abort returns 204
        let abort_resp = app
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!(
                        "/api/project-assets/uploads/{}",
                        uuid::Uuid::new_v4()
                    ))
                    .body(Body::empty())
                    .expect("abort"),
            )
            .await
            .expect("abort resp");
        assert_eq!(abort_resp.status(), StatusCode::NO_CONTENT);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn multipart_upload_resumes_across_store_restart() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut header_buf = Vec::new();
                let mut tmp = [0_u8; 4096];
                let mut content_length = 0_usize;
                let mut body_start = 0_usize;
                while let Ok(n) = stream.read(&mut tmp).await {
                    if n == 0 {
                        break;
                    }
                    header_buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = header_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        body_start = pos + 4;
                        let head = String::from_utf8_lossy(&header_buf[..pos]);
                        for line in head.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_length = v.trim().parse::<usize>().unwrap_or(0);
                            }
                        }
                        break;
                    }
                }
                let mut received = header_buf.len().saturating_sub(body_start);
                while received < content_length {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    received = received.saturating_add(n);
                }
                let _ = stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
            }
        });

        let tmp_dir = std::env::temp_dir().join(format!("dt_mp_resume_{}", uuid::Uuid::new_v4()));
        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), tmp_dir.clone()).expect("store");
        let store_before = MultipartUploadStore::new(storage.local_fallback_root());

        let total = 32 * 1024 * 1024_usize;
        let json_payload = br#"{"asset":{"version":"2.0"}} "#;
        let json_len = json_payload.len();
        let bin_header_off = 12 + 8 + json_len;
        let bin_len = total - bin_header_off - 8;
        let mut full = vec![b'R'; total];
        full[0..4].copy_from_slice(b"glTF");
        full[4..8].copy_from_slice(&2_u32.to_le_bytes());
        full[8..12].copy_from_slice(&(u32::try_from(total).expect("len")).to_le_bytes());
        full[12..16].copy_from_slice(&(u32::try_from(json_len).expect("jlen")).to_le_bytes());
        full[16..20].copy_from_slice(&0x4e4f_534a_u32.to_le_bytes()); // JSON
        full[20..20 + json_len].copy_from_slice(json_payload);
        full[bin_header_off..bin_header_off + 4]
            .copy_from_slice(&(u32::try_from(bin_len).expect("blen")).to_le_bytes());
        full[bin_header_off + 4..bin_header_off + 8]
            .copy_from_slice(&0x004e_4942_u32.to_le_bytes()); // BIN
        let expected_sha = object_store::content_hash(&full);
        let part1 = full[..16 * 1024 * 1024].to_vec();
        let part2 = full[16 * 1024 * 1024..].to_vec();

        #[derive(Clone)]
        struct TestMultipartState {
            storage: ObjectStore,
            multipart: MultipartUploadStore,
        }
        impl axum::extract::FromRef<TestMultipartState> for ObjectStore {
            fn from_ref(s: &TestMultipartState) -> Self {
                s.storage.clone()
            }
        }
        impl axum::extract::FromRef<TestMultipartState> for MultipartUploadStore {
            fn from_ref(s: &TestMultipartState) -> Self {
                s.multipart.clone()
            }
        }

        let app_before =
            crate::project_assets_router::<TestMultipartState>().with_state(TestMultipartState {
                storage: storage.clone(),
                multipart: store_before,
            });

        let mut init_fbb = FlatBufferBuilder::new();
        let fname = init_fbb.create_string("resume.glb");
        let init_req = MultipartUploadInitReqMsg::create(
            &mut init_fbb,
            &MultipartUploadInitReqMsgArgs {
                filename: Some(fname),
                total_bytes: u64::try_from(total).expect("u64"),
                chunk_bytes: 16 * 1024 * 1024,
                ..Default::default()
            },
        );
        let init_env = ProjectCatalogEnvelope::create(
            &mut init_fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadInitReq,
                multipart_upload_init_req: Some(init_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut init_fbb, init_env);
        let init_resp = app_before
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/project-assets/uploads")
                    .body(Body::from(init_fbb.finished_data().to_vec()))
                    .expect("init"),
            )
            .await
            .expect("init resp");
        assert_eq!(init_resp.status(), StatusCode::OK);
        let init_body = to_bytes(init_resp.into_body(), 1024 * 64)
            .await
            .expect("init body");
        let upload_id =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &init_body)
                .expect("init env")
                .multipart_upload_init_resp()
                .expect("resp")
                .upload_id()
                .to_owned();

        // Upload part 1 before simulated restart.
        let p1_resp = app_before
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/parts/1"))
                    .body(Body::from(part1))
                    .expect("p1"),
            )
            .await
            .expect("p1 resp");
        assert_eq!(p1_resp.status(), StatusCode::OK);

        // Construct a brand-new MultipartUploadStore with empty in-memory sessions.
        let store_after = MultipartUploadStore::new(storage.local_fallback_root());
        let app_after =
            crate::project_assets_router::<TestMultipartState>().with_state(TestMultipartState {
                storage,
                multipart: store_after,
            });

        let status_resp = app_after
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/project-assets/uploads/{upload_id}"))
                    .body(Body::empty())
                    .expect("status"),
            )
            .await
            .expect("status resp");
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_body = to_bytes(status_resp.into_body(), 1024 * 64)
            .await
            .expect("status body");
        let status_env =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &status_body)
                .expect("status env");
        assert_eq!(
            status_env.kind(),
            CatalogMessageKind::MultipartUploadStatusResp
        );
        let status_msg = status_env
            .multipart_upload_status_resp()
            .expect("status msg");
        assert_eq!(
            status_msg
                .uploaded_part_numbers()
                .expect("parts")
                .iter()
                .collect::<Vec<_>>(),
            vec![1]
        );
        assert_eq!(status_msg.uploaded_bytes(), 16 * 1024 * 1024);

        // Upload only part 2 and complete.
        let p2_resp = app_after
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/parts/2"))
                    .body(Body::from(part2))
                    .expect("p2"),
            )
            .await
            .expect("p2 resp");
        assert_eq!(p2_resp.status(), StatusCode::OK);

        let mut c_fbb = FlatBufferBuilder::new();
        let sha_off = c_fbb.create_string(&expected_sha);
        let c_req = MultipartUploadCompleteReqMsg::create(
            &mut c_fbb,
            &MultipartUploadCompleteReqMsgArgs {
                expected_sha256: Some(sha_off),
                part_count: 2,
            },
        );
        let c_env = ProjectCatalogEnvelope::create(
            &mut c_fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadCompleteReq,
                multipart_upload_complete_req: Some(c_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut c_fbb, c_env);
        let c_resp = app_after
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/complete"))
                    .body(Body::from(c_fbb.finished_data().to_vec()))
                    .expect("complete"),
            )
            .await
            .expect("complete resp");
        assert_eq!(c_resp.status(), StatusCode::OK);
        let c_body = to_bytes(c_resp.into_body(), 1024 * 64)
            .await
            .expect("c body");
        let parsed = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &c_body)
            .expect("c env");
        assert_eq!(
            parsed.asset_upload().expect("upload").sha256(),
            Some(expected_sha.as_str())
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn def_twin_19_22_gis_vector_3dtiles_and_flv_allowlist_validation_and_spoof_rejection() {
        // 1. ESRI Shapefile (.shp): 100-byte header with BE magic 9994 and LE version 1000
        let mut valid_shp = vec![0_u8; 100];
        valid_shp[0..4].copy_from_slice(&9994_u32.to_be_bytes());
        valid_shp[24..28].copy_from_slice(&50_u32.to_be_bytes()); // file length in 16-bit words
        valid_shp[28..32].copy_from_slice(&1000_u32.to_le_bytes()); // version 1000
        valid_shp[32..36].copy_from_slice(&5_u32.to_le_bytes()); // Polygon
        assert_eq!(
            validate_and_classify_asset(Some("roads.shp"), None, &valid_shp)
                .expect("valid shp")
                .as_ref(),
            "application/x-esri-shape"
        );
        assert!(validate_and_classify_asset(Some("bad.shp"), None, &[0_u8; 100]).is_err());
        assert!(validate_and_classify_asset(Some("short.shp"), None, &valid_shp[..40]).is_err());

        // 2. Mapbox Vector Tile (.mvt / .pbf): protobuf field 3 wire type 2 (tag 0x1a) + length 4 + bytes
        let valid_mvt = vec![0x1a_u8, 0x04, b't', b'e', b's', b't'];
        assert_eq!(
            validate_and_classify_asset(Some("tile.mvt"), None, &valid_mvt)
                .expect("valid mvt")
                .as_ref(),
            "application/vnd.mapbox-vector-tile"
        );
        assert_eq!(
            validate_and_classify_asset(Some("tile.pbf"), None, &valid_mvt)
                .expect("valid pbf")
                .as_ref(),
            "application/vnd.mapbox-vector-tile"
        );
        // Gzipped MVT (0x1f 0x8b 0x08 ...)
        let gzip_mvt = vec![0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03];
        assert!(validate_and_classify_asset(Some("tile_gz.pbf"), None, &gzip_mvt).is_ok());
        // Spoofed/truncated MVT & plain-JS smuggling fail
        assert!(validate_and_classify_asset(Some("bad.mvt"), None, &[0x1a, 0x7f, 0x01]).is_err());
        assert!(validate_and_classify_asset(Some("html.mvt"), None, b"<html>bad</html>").is_err());
        assert!(validate_and_classify_asset(Some("js.mvt"), None, b"alert(1);").is_err());

        // Large (>64 KB) ASCII FBX where PolygonVertexIndex appears past byte 65,536 must be accepted
        let mut large_fbx = Vec::from(&b"; FBX 7.4.0 project file\nObjects: {\nGeometry: 1, \"G\", \"Mesh\" {\nVertices: *18000 {\na: "[..]);
        large_fbx.extend(std::iter::repeat_n(b'0', 70_000));
        large_fbx.extend_from_slice(b"\n}\nPolygonVertexIndex: *3 {\na: 0,1,-3\n}\n}\n}\n");
        assert_eq!(
            validate_and_classify_asset(Some("large_ascii.fbx"), None, &large_fbx)
                .expect("large ASCII FBX >64KB must be accepted")
                .as_ref(),
            "model/fbx"
        );

        // 3. GML / XML vector files (valid accepted; script / XXE DOCTYPE rejected)
        let valid_gml = br#"<?xml version="1.0" encoding="UTF-8"?><gml:FeatureCollection xmlns:gml="http://www.opengis.net/gml"><gml:featureMember/></gml:FeatureCollection>"#;
        assert_eq!(
            validate_and_classify_asset(Some("parcels.gml"), None, valid_gml)
                .expect("valid gml")
                .as_ref(),
            "application/gml+xml"
        );
        assert_eq!(
            validate_and_classify_asset(Some("parcels.xml"), None, valid_gml)
                .expect("valid xml")
                .as_ref(),
            "application/xml"
        );
        let xxe_gml = br#"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gml:FeatureCollection/>"#;
        assert!(validate_and_classify_asset(Some("xxe.gml"), None, xxe_gml).is_err());
        let xss_xml = br#"<root><script>alert(1)</script></root>"#;
        assert!(validate_and_classify_asset(Some("xss.xml"), None, xss_xml).is_err());

        // 4. 3D Tiles binary formats: .b3dm / .pnts / .i3dm / .cmpt
        let make_tile = |magic: &[u8; 4], len: usize| -> Vec<u8> {
            let mut v = vec![0_u8; len];
            v[0..4].copy_from_slice(magic);
            v[4..8].copy_from_slice(&1_u32.to_le_bytes()); // version = 1
            v[8..12].copy_from_slice(&(len as u32).to_le_bytes()); // byteLength
            v
        };
        for (ext, magic, min_len, mime) in [
            ("b3dm", b"b3dm", 28_usize, "application/x-3dtiles-b3dm"),
            ("pnts", b"pnts", 28_usize, "application/x-3dtiles-pnts"),
            ("i3dm", b"i3dm", 32_usize, "application/x-3dtiles-i3dm"),
            ("cmpt", b"cmpt", 16_usize, "application/x-3dtiles-cmpt"),
        ] {
            let valid = make_tile(magic, min_len + 8);
            assert_eq!(
                validate_and_classify_asset(Some(&format!("tile.{ext}")), None, &valid)
                    .expect("valid 3d tile")
                    .as_ref(),
                mime
            );
            // Wrong magic or version 2 rejected
            let mut bad_ver = valid.clone();
            bad_ver[4..8].copy_from_slice(&2_u32.to_le_bytes());
            assert!(
                validate_and_classify_asset(Some(&format!("bad.{ext}")), None, &bad_ver).is_err()
            );
            assert!(
                validate_and_classify_asset(Some(&format!("spoof.{ext}")), None, b"not a tile")
                    .is_err()
            );
        }

        // 5. HTTP-FLV (.flv): FLV\x01 + flags (video=1|audio=4) + dataOffset=9
        let valid_flv = [
            b'F', b'L', b'V', 0x01, 0x05, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00,
        ];
        assert_eq!(
            validate_and_classify_asset(Some("cam01.flv"), None, &valid_flv)
                .expect("valid flv")
                .as_ref(),
            "video/x-flv"
        );
        assert!(
            validate_and_classify_asset(Some("bad.flv"), None, b"FLV\x02\x05\x00\x00\x00\x09")
                .is_err()
        );
        assert!(
            validate_and_classify_asset(Some("spoof.flv"), None, b"MZ\x90\x00\x00\x00\x00\x00\x00")
                .is_err()
        );
    }

    #[tokio::test]
    async fn large_single_asset_and_tampered_multipart_part_verify_off_runtime() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut header_buf = Vec::new();
                let mut tmp = [0_u8; 4096];
                let mut content_length = 0_usize;
                let mut body_start = 0_usize;
                let mut is_head = false;
                while let Ok(n) = stream.read(&mut tmp).await {
                    if n == 0 {
                        break;
                    }
                    header_buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = header_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        body_start = pos + 4;
                        let head = String::from_utf8_lossy(&header_buf[..pos]);
                        is_head = head.starts_with("HEAD ");
                        for line in head.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_length = v.trim().parse::<usize>().unwrap_or(0);
                            }
                        }
                        break;
                    }
                }
                let mut received = header_buf.len().saturating_sub(body_start);
                while received < content_length {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    received = received.saturating_add(n);
                }
                let resp: &[u8] = if is_head {
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                };
                let _ = stream.write_all(resp).await;
            }
        });

        let tmp_dir =
            std::env::temp_dir().join(format!("dt_blocking_asset_{}", uuid::Uuid::new_v4()));
        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), tmp_dir.clone()).expect("store");
        let state = test_state(storage);

        // Build an 80 KiB valid GLB (> 64 KiB spawn_blocking threshold)
        let json_payload = br#"{"asset":{"version":"2.0"}} "#;
        let bin_len = 80 * 1024_usize;
        let total_len = 12 + 8 + json_payload.len() + 8 + bin_len;
        let mut large_glb = Vec::with_capacity(total_len);
        large_glb.extend_from_slice(b"glTF");
        large_glb.extend_from_slice(&2_u32.to_le_bytes());
        large_glb.extend_from_slice(&(total_len as u32).to_le_bytes());
        large_glb.extend_from_slice(&(json_payload.len() as u32).to_le_bytes());
        large_glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
        large_glb.extend_from_slice(json_payload);
        large_glb.extend_from_slice(&(bin_len as u32).to_le_bytes());
        large_glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
        large_glb.resize(total_len, 0xAB);
        let expected_sha = object_store::content_hash(&large_glb);

        let app = axum::Router::new()
            .route(
                "/api/project-assets",
                axum::routing::post(project_files::upload_asset),
            )
            .route(
                "/api/project-assets/uploads/init",
                axum::routing::post(project_files::init_multipart_upload),
            )
            .route(
                "/api/project-assets/uploads/{upload_id}/parts/{part_number}",
                axum::routing::put(project_files::upload_multipart_part),
            )
            .route(
                "/api/project-assets/uploads/{upload_id}/complete",
                axum::routing::post(project_files::complete_multipart_upload),
            )
            .with_state(state.clone());

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/project-assets")
                    .header("x-asset-filename", "large.glb")
                    .header(header::CONTENT_TYPE, "model/gltf-binary")
                    .body(Body::from(large_glb.clone()))
                    .expect("upload large glb"),
            )
            .await
            .expect("upload resp");
        assert_eq!(resp.status(), StatusCode::OK);
        let body = to_bytes(resp.into_body(), 64 * 1024).await.expect("body");
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("dtpc");
        assert_eq!(
            env.asset_upload().expect("asset_upload").sha256(),
            Some(expected_sha.as_str())
        );

        // Multipart tampered-on-disk part checksum detection across >128 KiB streaming read
        let mut init_fbb = FlatBufferBuilder::new();
        let fname = init_fbb.create_string("tampered.glb");
        let init_req = MultipartUploadInitReqMsg::create(
            &mut init_fbb,
            &MultipartUploadInitReqMsgArgs {
                filename: Some(fname),
                mime_type: None,
                total_bytes: total_len as u64,
                chunk_bytes: 256 * 1024,
            },
        );
        let init_env = ProjectCatalogEnvelope::create(
            &mut init_fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::MultipartUploadInitReq,
                multipart_upload_init_req: Some(init_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut init_fbb, init_env);
        let init_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/project-assets/uploads/init")
                    .body(Body::from(init_fbb.finished_data().to_vec()))
                    .expect("init"),
            )
            .await
            .expect("init resp");
        assert_eq!(init_resp.status(), StatusCode::OK);
        let init_body = to_bytes(init_resp.into_body(), 16 * 1024)
            .await
            .expect("ib");
        let upload_id =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &init_body)
                .expect("ie")
                .multipart_upload_init_resp()
                .expect("ir")
                .upload_id()
                .to_owned();

        let p_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/parts/1"))
                    .body(Body::from(large_glb))
                    .expect("part 1"),
            )
            .await
            .expect("part resp");
        assert_eq!(p_resp.status(), StatusCode::OK);

        // Corrupt 1 byte on disk and verify incremental part_hasher catches it
        let part_file = state.multipart.part_path(&upload_id, 1);
        let mut disk_bytes = std::fs::read(&part_file).expect("read part");
        disk_bytes[total_len - 1] ^= 0xFF;
        std::fs::write(&part_file, &disk_bytes).expect("tamper part");

        let bad_complete = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/project-assets/uploads/{upload_id}/complete"))
                    .body(Body::empty())
                    .expect("complete"),
            )
            .await
            .expect("complete resp");
        assert_eq!(bad_complete.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn multipart_concurrent_parts_budget_and_abort_races_are_safe() {
        use axum::{
            body::{Body, Bytes, to_bytes},
            extract::{Path, State},
            http::Request,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tower::ServiceExt;

        use crate::{
            project_catalog_generated::{
                CatalogMessageKind, MultipartUploadInitReqMsg, MultipartUploadInitReqMsgArgs,
                ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs,
                finish_project_catalog_envelope_buffer, root_as_project_catalog_envelope_with_opts,
            },
            project_files::{self, MultipartUploadStore, upload_multipart_part_with_max_total},
            scene::dtpc_verifier_options,
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut tmp = [0_u8; 4096];
                let mut header_buf = Vec::new();
                let mut content_length = 0_usize;
                let mut body_start = 0_usize;
                let mut is_head = false;
                while let Ok(n) = stream.read(&mut tmp).await {
                    if n == 0 {
                        break;
                    }
                    header_buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = header_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        body_start = pos + 4;
                        let head = String::from_utf8_lossy(&header_buf[..pos]);
                        is_head = head.starts_with("HEAD ");
                        for line in head.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_length = v.trim().parse::<usize>().unwrap_or(0);
                            }
                        }
                        break;
                    }
                }
                let mut received = header_buf.len().saturating_sub(body_start);
                while received < content_length {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    received = received.saturating_add(n);
                }
                let resp: &[u8] = if is_head {
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                };
                let _ = stream.write_all(resp).await;
            }
        });

        let tmp_dir =
            std::env::temp_dir().join(format!("dt_multipart_races_{}", uuid::Uuid::new_v4()));
        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), tmp_dir.clone()).expect("store");
        let state = test_state(storage);

        let build_init_body = |name: &str, total: u64| -> Vec<u8> {
            let mut fbb = FlatBufferBuilder::new();
            let fname = fbb.create_string(name);
            let req = MultipartUploadInitReqMsg::create(
                &mut fbb,
                &MultipartUploadInitReqMsgArgs {
                    filename: Some(fname),
                    mime_type: None,
                    total_bytes: total,
                    chunk_bytes: 256 * 1024,
                },
            );
            let env = ProjectCatalogEnvelope::create(
                &mut fbb,
                &ProjectCatalogEnvelopeArgs {
                    kind: CatalogMessageKind::MultipartUploadInitReq,
                    multipart_upload_init_req: Some(req),
                    ..Default::default()
                },
            );
            finish_project_catalog_envelope_buffer(&mut fbb, env);
            fbb.finished_data().to_vec()
        };

        let init_session = |mp: MultipartUploadStore, name: &'static str, total: u64| async move {
            let resp = project_files::init_multipart_upload(
                State(mp),
                Bytes::from(build_init_body(name, total)),
            )
            .await
            .expect("init session");
            let body = to_bytes(resp.into_body(), 16 * 1024).await.expect("body");
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
                .expect("env")
                .multipart_upload_init_resp()
                .expect("resp")
                .upload_id()
                .to_owned()
        };

        // 1. 16 concurrent part uploads must never collide on manifest.json.tmp or lose parts
        let uid_parallel = init_session(state.multipart.clone(), "parallel.glb", 1024 * 1024).await;
        let mut set = tokio::task::JoinSet::new();
        for part_no in 1..=16_u32 {
            let mp = state.multipart.clone();
            let uid = uid_parallel.clone();
            set.spawn(async move {
                let payload = Bytes::from(vec![part_no as u8; 4096]);
                project_files::upload_multipart_part(State(mp), Path((uid, part_no)), payload).await
            });
        }
        while let Some(joined) = set.join_next().await {
            let resp = joined.expect("join").expect("concurrent part upload ok");
            assert_eq!(resp.status(), StatusCode::OK);
        }
        // Reloading from disk into a fresh store must preserve all 16 parts
        let fresh_store = MultipartUploadStore::new(&tmp_dir);
        let reloaded = fresh_store
            .load_session(&uid_parallel)
            .await
            .expect("reload")
            .expect("session exists");
        assert_eq!(reloaded.parts.len(), 16);

        // 2. Atomic cumulative budget enforcement under concurrent part uploads (TOCTOU guard)
        let uid_budget = init_session(state.multipart.clone(), "budget.glb", 24 * 1024).await;
        let mut budget_set = tokio::task::JoinSet::new();
        for part_no in 1..=6_u32 {
            let mp = state.multipart.clone();
            let uid = uid_budget.clone();
            budget_set.spawn(async move {
                upload_multipart_part_with_max_total(
                    mp,
                    uid,
                    part_no,
                    Bytes::from(vec![0x5A; 8 * 1024]),
                    24 * 1024,
                )
                .await
            });
        }
        let mut ok_count = 0_usize;
        let mut rejected_count = 0_usize;
        while let Some(joined) = budget_set.join_next().await {
            match joined.expect("join") {
                Ok(resp) => {
                    assert_eq!(resp.status(), StatusCode::OK);
                    ok_count += 1;
                }
                Err(ApiError::Invalid(_)) => {
                    rejected_count += 1;
                }
                Err(other) => panic!("unexpected budget error: {other:?}"),
            }
        }
        assert_eq!(ok_count, 3);
        assert_eq!(rejected_count, 3);
        let after_budget = state
            .multipart
            .load_session(&uid_budget)
            .await
            .expect("load")
            .expect("exists");
        let total_staged: u64 = after_budget.parts.values().map(|p| p.byte_len).sum();
        assert_eq!(total_staged, 24 * 1024);

        // 3. Concurrent abort vs upload_multipart_part / complete_multipart_upload:
        //    must never return 500 or resurrect .multipart_uploads/{id} after abort finishes.
        let app = axum::Router::new()
            .route(
                "/api/project-assets/uploads/{upload_id}/parts/{part_number}",
                axum::routing::put(project_files::upload_multipart_part),
            )
            .route(
                "/api/project-assets/uploads/{upload_id}/complete",
                axum::routing::post(project_files::complete_multipart_upload),
            )
            .route(
                "/api/project-assets/uploads/{upload_id}",
                axum::routing::delete(project_files::abort_multipart_upload),
            )
            .with_state(state.clone());

        let valid_glb = minimal_glb();
        for _ in 0..10 {
            let uid = init_session(
                state.multipart.clone(),
                "race.glb",
                valid_glb.len() as u64 * 4,
            )
            .await;
            let app_put = app.clone();
            let uid_put = uid.clone();
            let part_payload = valid_glb.clone();
            let put_task = tokio::spawn(async move {
                app_put
                    .oneshot(
                        Request::builder()
                            .method("PUT")
                            .uri(format!("/api/project-assets/uploads/{uid_put}/parts/1"))
                            .body(Body::from(part_payload))
                            .expect("put req"),
                    )
                    .await
                    .expect("put resp")
                    .status()
            });

            let app_complete = app.clone();
            let uid_complete = uid.clone();
            let complete_task = tokio::spawn(async move {
                app_complete
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!(
                                "/api/project-assets/uploads/{uid_complete}/complete"
                            ))
                            .body(Body::empty())
                            .expect("complete req"),
                    )
                    .await
                    .expect("complete resp")
                    .status()
            });

            let app_abort = app.clone();
            let uid_abort = uid.clone();
            let abort_task = tokio::spawn(async move {
                app_abort
                    .oneshot(
                        Request::builder()
                            .method("DELETE")
                            .uri(format!("/api/project-assets/uploads/{uid_abort}"))
                            .body(Body::empty())
                            .expect("abort req"),
                    )
                    .await
                    .expect("abort resp")
                    .status()
            });

            let (put_status, complete_status, abort_status) =
                tokio::join!(put_task, complete_task, abort_task);
            let put_status = put_status.expect("put join");
            let complete_status = complete_status.expect("complete join");
            let abort_status = abort_status.expect("abort join");

            assert_ne!(put_status, StatusCode::INTERNAL_SERVER_ERROR);
            assert_ne!(complete_status, StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(abort_status, StatusCode::NO_CONTENT);

            // Re-issue abort once tasks settle and verify zero orphaned directory or resurrectable state
            let final_abort = project_files::abort_multipart_upload(
                State(state.multipart.clone()),
                Path(uid.clone()),
            )
            .await
            .expect("final abort");
            assert_eq!(final_abort, StatusCode::NO_CONTENT);
            assert!(!state.multipart.session_dir(&uid).exists());
            assert!(
                state
                    .multipart
                    .load_session(&uid)
                    .await
                    .expect("load after abort")
                    .is_none()
            );
        }
        assert!(state.multipart.session_gates.lock().is_empty());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn multipart_gate_pruning_concurrent_init_eviction_and_cold_resume_races() {
        use axum::{
            body::{Bytes, to_bytes},
            extract::{Path, State},
        };

        use crate::{
            project_catalog_generated::{
                CatalogMessageKind, MultipartUploadInitReqMsg, MultipartUploadInitReqMsgArgs,
                ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs,
                finish_project_catalog_envelope_buffer, root_as_project_catalog_envelope_with_opts,
            },
            project_files::{
                self, MULTIPART_SESSION_TTL_SECS, MultipartUploadStore, SESSION_IO_PERMITS,
            },
            scene::dtpc_verifier_options,
        };

        let tmp_dir =
            std::env::temp_dir().join(format!("dt_mp_gate_edges_{}", uuid::Uuid::new_v4()));
        let storage =
            ObjectStore::for_test("http://127.0.0.1:9", tmp_dir.clone()).expect("test store");
        let mp = MultipartUploadStore::new(&tmp_dir);

        let build_init_body = |name: &str, total: u64| -> Vec<u8> {
            let mut fbb = FlatBufferBuilder::new();
            let fname = fbb.create_string(name);
            let req = MultipartUploadInitReqMsg::create(
                &mut fbb,
                &MultipartUploadInitReqMsgArgs {
                    filename: Some(fname),
                    mime_type: None,
                    total_bytes: total,
                    chunk_bytes: 256 * 1024,
                },
            );
            let env = ProjectCatalogEnvelope::create(
                &mut fbb,
                &ProjectCatalogEnvelopeArgs {
                    kind: CatalogMessageKind::MultipartUploadInitReq,
                    multipart_upload_init_req: Some(req),
                    ..Default::default()
                },
            );
            finish_project_catalog_envelope_buffer(&mut fbb, env);
            fbb.finished_data().to_vec()
        };

        // 1. Bogus UUID calls across all endpoints never allocate or leak session_gates / sessions.
        let bogus_id = uuid::Uuid::new_v4().to_string();
        assert!(matches!(
            project_files::get_multipart_upload_status(State(mp.clone()), Path(bogus_id.clone()))
                .await,
            Err(ApiError::NotFound)
        ));
        assert!(matches!(
            project_files::upload_multipart_part(
                State(mp.clone()),
                Path((bogus_id.clone(), 1)),
                Bytes::from_static(b"abcd"),
            )
            .await,
            Err(ApiError::NotFound)
        ));
        assert!(matches!(
            project_files::complete_multipart_upload(
                State(storage.clone()),
                State(mp.clone()),
                Path(bogus_id.clone()),
                Bytes::new(),
            )
            .await,
            Err(ApiError::NotFound)
        ));
        assert_eq!(
            project_files::abort_multipart_upload(State(mp.clone()), Path(bogus_id))
                .await
                .expect("abort bogus"),
            StatusCode::NO_CONTENT
        );
        assert!(mp.session_gates.lock().is_empty());
        assert!(mp.sessions.read().is_empty());

        // 2. Active io_permits holder prevents evict_expired from deleting an in-flight session;
        //    releasing the permit allows the next evict_expired to clean up both disk and memory.
        let init_one = |store: MultipartUploadStore| async move {
            let resp = project_files::init_multipart_upload(
                State(store),
                Bytes::from(build_init_body("ttl.glb", 64 * 1024)),
            )
            .await
            .expect("init");
            let body = to_bytes(resp.into_body(), 16 * 1024).await.expect("body");
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
                .expect("env")
                .multipart_upload_init_resp()
                .expect("resp")
                .upload_id()
                .to_owned()
        };
        let expired_active_id = init_one(mp.clone()).await;
        let expired_idle_id = init_one(mp.clone()).await;
        let stale_ts = chrono::Utc::now().timestamp_millis()
            - (i64::try_from(MULTIPART_SESSION_TTL_SECS).unwrap_or(3600) + 120) * 1000;
        for id in [&expired_active_id, &expired_idle_id] {
            let snapshot = {
                let mut guard = mp.sessions.write();
                let s = guard.get_mut(id).expect("session in memory");
                s.updated_at_ms = stale_ts;
                s.clone()
            };
            mp.persist_manifest(id, &snapshot)
                .await
                .expect("persist stale");
        }
        {
            let active_gate = mp.scoped_session_gate(&expired_active_id);
            let _shared_permit = active_gate
                .gate()
                .io_permits
                .acquire()
                .await
                .expect("acquire shared permit");

            // 16 concurrent init_multipart_upload calls trigger evict_expired() concurrently
            // while creating their own staging dirs: active session must survive, idle expired
            // session must be evicted, and none of the 16 concurrent inits may fail with ENOENT.
            let mut init_set = tokio::task::JoinSet::new();
            for _ in 0..16 {
                let store_clone = mp.clone();
                let body = Bytes::from(build_init_body("concurrent_init.glb", 32 * 1024));
                init_set.spawn(async move {
                    project_files::init_multipart_upload(State(store_clone), body).await
                });
            }
            let mut created_ids = Vec::with_capacity(16);
            while let Some(joined) = init_set.join_next().await {
                let resp = joined.expect("join init").expect("concurrent init ok");
                assert_eq!(resp.status(), StatusCode::OK);
                let b = to_bytes(resp.into_body(), 16 * 1024).await.expect("b");
                let id = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &b)
                    .expect("env")
                    .multipart_upload_init_resp()
                    .expect("resp")
                    .upload_id()
                    .to_owned();
                created_ids.push(id);
            }
            assert!(mp.session_dir(&expired_active_id).exists());
            assert!(!mp.session_dir(&expired_idle_id).exists());
            for id in created_ids {
                assert!(mp.session_dir(&id).exists());
                let _ = project_files::abort_multipart_upload(State(mp.clone()), Path(id))
                    .await
                    .expect("cleanup init");
            }
        }
        // Now that active_gate + _shared_permit dropped, evict_expired cleans up expired_active_id
        // and session_gates returns to 0 entries.
        mp.evict_expired().await;
        assert!(!mp.session_dir(&expired_active_id).exists());
        assert!(mp.sessions.read().is_empty());
        assert!(mp.session_gates.lock().is_empty());

        // 3. Cancellation safety: dropping an awaiting upload_multipart_part future mid-flight
        //    must release permits and prune session_gates via ScopedSessionGate::drop.
        let cancel_id = init_one(mp.clone()).await;
        {
            let blocker_gate = mp.scoped_session_gate(&cancel_id);
            let _exclusive = blocker_gate
                .gate()
                .io_permits
                .acquire_many(SESSION_IO_PERMITS)
                .await
                .expect("exclusive block");
            let mp_cancel = mp.clone();
            let cid = cancel_id.clone();
            let mut fut = Box::pin(project_files::upload_multipart_part(
                State(mp_cancel),
                Path((cid, 1)),
                Bytes::from_static(b"cancelled-part"),
            ));
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(15), &mut fut)
                    .await
                    .is_err(),
                "part upload must wait while exclusive permit is held"
            );
            drop(fut);
        }
        assert!(
            mp.session_gates.lock().is_empty(),
            "cancelled future must not leak SessionGate"
        );
        // Mid-flight session disappearance before manifest commit cleans up staged temp file
        // and returns NotFound without leaving orphaned part files on disk.
        {
            let manifest_gate = mp.scoped_session_gate(&cancel_id);
            let manifest_hold = manifest_gate
                .gate()
                .manifest_permit
                .acquire()
                .await
                .expect("hold manifest permit");
            let mp_race = mp.clone();
            let cid_race = cancel_id.clone();
            let part_join = tokio::spawn(async move {
                project_files::upload_multipart_part(
                    State(mp_race),
                    Path((cid_race, 1)),
                    Bytes::from_static(b"vanished-session-part"),
                )
                .await
            });
            // Give spawn_blocking time to stage the .tmp file and block on manifest_permit.
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            mp.sessions.write().remove(&cancel_id);
            drop(manifest_hold);
            drop(manifest_gate);
            let err = part_join.await.expect("part join");
            assert!(matches!(err, Err(ApiError::NotFound)));
            assert!(!mp.part_path(&cancel_id, 1).exists());
        }
        assert_eq!(
            project_files::abort_multipart_upload(State(mp.clone()), Path(cancel_id))
                .await
                .expect("abort cancel_id"),
            StatusCode::NO_CONTENT
        );

        // 4. Cold-resume concurrent status + part upload + abort on a fresh store must never
        //    resurrect an aborted session in memory or leak gates.
        for _ in 0..8 {
            let cold_id = init_one(mp.clone()).await;
            let _ = project_files::upload_multipart_part(
                State(mp.clone()),
                Path((cold_id.clone(), 1)),
                Bytes::from(vec![0x33; 2048]),
            )
            .await
            .expect("seed part 1");

            let cold_store = MultipartUploadStore::new(&tmp_dir);
            let s1 = cold_store.clone();
            let id1 = cold_id.clone();
            let t_status = tokio::spawn(async move {
                project_files::get_multipart_upload_status(State(s1), Path(id1)).await
            });
            let s2 = cold_store.clone();
            let id2 = cold_id.clone();
            let t_part = tokio::spawn(async move {
                project_files::upload_multipart_part(
                    State(s2),
                    Path((id2, 2)),
                    Bytes::from(vec![0x44; 2048]),
                )
                .await
            });
            let s3 = cold_store.clone();
            let id3 = cold_id.clone();
            let t_abort = tokio::spawn(async move {
                project_files::abort_multipart_upload(State(s3), Path(id3)).await
            });
            let (r_status, r_part, r_abort) = tokio::join!(t_status, t_part, t_abort);
            let _ = r_status.expect("status join");
            let _ = r_part.expect("part join");
            assert_eq!(
                r_abort.expect("abort join").expect("abort ok"),
                StatusCode::NO_CONTENT
            );

            // Clean up via one final abort in case abort won before part 2 even started? No:
            // even WITHOUT a second abort, if abort ran after init, let's check:
            // wait — if abort ran FIRST (returning 204 after deleting cold_id), then t_status
            // and t_part MUST have returned NotFound and NOT resurrected cold_id!
            assert!(!cold_store.session_dir(&cold_id).exists());
            assert!(!cold_store.sessions.read().contains_key(&cold_id));
            assert!(cold_store.session_gates.lock().is_empty());
            let _ = mp.sessions.write().remove(&cold_id);
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn multipart_ttl_boundary_blocking_cancellation_and_post_rename_races() {
        use axum::{
            body::{Bytes, to_bytes},
            extract::{Path, State},
        };

        use crate::{
            project_catalog_generated::{
                CatalogMessageKind, MultipartUploadInitReqMsg, MultipartUploadInitReqMsgArgs,
                ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs,
                finish_project_catalog_envelope_buffer, root_as_project_catalog_envelope_with_opts,
            },
            project_files::{
                self, MAX_MULTIPART_FILE_BYTES, MULTIPART_SESSION_TTL_SECS, MultipartUploadStore,
                PartUploadTestHooks, upload_multipart_part_inner,
            },
            scene::dtpc_verifier_options,
        };

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let s3_addr = listener.local_addr().expect("s3 addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut header_buf = Vec::new();
                let mut tmp = [0_u8; 4096];
                let mut content_length = 0_usize;
                let mut body_start = 0_usize;
                let mut is_head = false;
                while let Ok(n) = stream.read(&mut tmp).await {
                    if n == 0 {
                        break;
                    }
                    header_buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = header_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        body_start = pos + 4;
                        let head = String::from_utf8_lossy(&header_buf[..pos]);
                        is_head = head.starts_with("HEAD ");
                        for line in head.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_length = v.trim().parse::<usize>().unwrap_or(0);
                            }
                        }
                        break;
                    }
                }
                let mut received = header_buf.len().saturating_sub(body_start);
                while received < content_length {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    received = received.saturating_add(n);
                }
                let resp: &[u8] = if is_head {
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                };
                let _ = stream.write_all(resp).await;
            }
        });

        let tmp_dir =
            std::env::temp_dir().join(format!("dt_mp_ttl_cancel_{}", uuid::Uuid::new_v4()));
        let storage = ObjectStore::for_test(&format!("http://{s3_addr}"), tmp_dir.clone())
            .expect("test store");
        let mp = MultipartUploadStore::new(&tmp_dir);

        let build_init_body = |name: &str, total: u64| -> Vec<u8> {
            let mut fbb = FlatBufferBuilder::new();
            let fname = fbb.create_string(name);
            let req = MultipartUploadInitReqMsg::create(
                &mut fbb,
                &MultipartUploadInitReqMsgArgs {
                    filename: Some(fname),
                    mime_type: None,
                    total_bytes: total,
                    chunk_bytes: 256 * 1024,
                },
            );
            let env = ProjectCatalogEnvelope::create(
                &mut fbb,
                &ProjectCatalogEnvelopeArgs {
                    kind: CatalogMessageKind::MultipartUploadInitReq,
                    multipart_upload_init_req: Some(req),
                    ..Default::default()
                },
            );
            finish_project_catalog_envelope_buffer(&mut fbb, env);
            fbb.finished_data().to_vec()
        };

        let init_named = |store: MultipartUploadStore, name: &'static str, total: u64| async move {
            let resp = project_files::init_multipart_upload(
                State(store),
                Bytes::from(build_init_body(name, total)),
            )
            .await
            .expect("init");
            let body = to_bytes(resp.into_body(), 16 * 1024).await.expect("body");
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
                .expect("env")
                .multipart_upload_init_resp()
                .expect("resp")
                .upload_id()
                .to_owned()
        };

        // 1. Deterministic mid-`spawn_blocking` cancellation + immediate `abort_multipart_upload`:
        //    must NEVER resurrect `session_dir`, leak `.tmp` files, or leak `session_gates`.
        let cancel_blocking_id = init_named(mp.clone(), "cancel_blocking.geojson", 1024).await;
        {
            let (entered_tx, entered_rx) = tokio::sync::oneshot::channel::<()>();
            let release_barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
            let barrier_for_worker = std::sync::Arc::clone(&release_barrier);
            let hooks = PartUploadTestHooks {
                on_blocking_write: Some(Box::new(move || {
                    let _ = entered_tx.send(());
                    barrier_for_worker.wait();
                })),
                on_post_rename: None,
            };
            let mut fut = Box::pin(upload_multipart_part_inner(
                mp.clone(),
                cancel_blocking_id.clone(),
                1,
                Bytes::from_static(b"{\"type\":\"FeatureCollection\"}"),
                MAX_MULTIPART_FILE_BYTES,
                hooks,
            ));
            tokio::select! {
                _ = &mut fut => panic!("part upload must pause inside spawn_blocking hook"),
                res = entered_rx => res.expect("entered spawn_blocking"),
            }
            // Drop the handler future while `spawn_blocking` is mid-flight, then immediately
            // invoke `abort_multipart_upload` concurrently with releasing the blocking worker.
            drop(fut);
            let mp_abort = mp.clone();
            let abort_id = cancel_blocking_id.clone();
            let abort_task = tokio::spawn(async move {
                project_files::abort_multipart_upload(State(mp_abort), Path(abort_id)).await
            });
            tokio::task::spawn_blocking(move || {
                release_barrier.wait();
            })
            .await
            .expect("release blocking worker");
            assert_eq!(
                abort_task.await.expect("join abort").expect("abort ok"),
                StatusCode::NO_CONTENT
            );
            assert!(
                !mp.session_dir(&cancel_blocking_id).exists(),
                "detached spawn_blocking task must not resurrect aborted session_dir"
            );
            assert!(mp.session_gates.lock().is_empty());
        }

        // 2. Post-`spawn_blocking` / pre-`manifest_permit` cancellation (`StagedPartFile::drop`):
        //    must unlink the staged `.tmp` file on the blocking pool before releasing `io_permit`.
        let staged_cancel_id = init_named(mp.clone(), "staged_cancel.geojson", 1024).await;
        {
            let manifest_gate = mp.scoped_session_gate(&staged_cancel_id);
            let manifest_hold = manifest_gate
                .gate()
                .manifest_permit
                .acquire()
                .await
                .expect("hold manifest permit");
            let mut fut = Box::pin(project_files::upload_multipart_part(
                State(mp.clone()),
                Path((staged_cancel_id.clone(), 1)),
                Bytes::from_static(b"staged-temp-cleanup-check"),
            ));
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(30), &mut fut)
                    .await
                    .is_err(),
                "upload must wait on manifest_permit after staging .tmp file"
            );
            let count_tmp = || -> usize {
                std::fs::read_dir(mp.session_dir(&staged_cancel_id))
                    .expect("read session_dir")
                    .filter_map(Result::ok)
                    .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
                    .count()
            };
            assert_eq!(count_tmp(), 1, "staged .tmp file must exist before cancel");
            drop(fut);
            drop(manifest_hold);
            drop(manifest_gate);
            // Wait via exclusive gate acquisition to synchronize with StagedPartFile::drop's
            // blocking cleanup task releasing `SessionIoPermit`.
            {
                let _sync = mp
                    .scoped_session_gate(&staged_cancel_id)
                    .acquire_exclusive_io("sync")
                    .await
                    .expect("sync exclusive");
            }
            assert_eq!(
                count_tmp(),
                0,
                "StagedPartFile::drop must unlink orphaned .tmp file"
            );
            assert!(mp.session_gates.lock().is_empty());
            assert_eq!(
                project_files::abort_multipart_upload(State(mp.clone()), Path(staged_cancel_id))
                    .await
                    .expect("cleanup staged_cancel_id"),
                StatusCode::NO_CONTENT
            );
        }

        // 3. Deterministic post-`tokio::fs::rename` session disappearance branch:
        //    if `sessions` loses the entry right after `rename(&tmp_path, &path)`, `path` is
        //    cleaned up asynchronously outside `sessions.write()` and `NotFound` is returned.
        let post_rename_id = init_named(mp.clone(), "post_rename.geojson", 1024).await;
        {
            let mp_hook = mp.clone();
            let hook_id = post_rename_id.clone();
            let expected_part_path = mp.part_path(&post_rename_id, 1);
            let hooks = PartUploadTestHooks {
                on_blocking_write: None,
                on_post_rename: Some(Box::new(move || {
                    assert!(
                        expected_part_path.exists(),
                        "renamed part file must exist before post-rename session disappearance"
                    );
                    mp_hook.sessions.write().remove(&hook_id);
                })),
            };
            let res = upload_multipart_part_inner(
                mp.clone(),
                post_rename_id.clone(),
                1,
                Bytes::from_static(b"post-rename-vanished"),
                MAX_MULTIPART_FILE_BYTES,
                hooks,
            )
            .await;
            assert!(matches!(res, Err(ApiError::NotFound)));
            assert!(
                !mp.part_path(&post_rename_id, 1).exists(),
                "post-rename missing-session branch must delete renamed part file"
            );
            assert_eq!(
                project_files::abort_multipart_upload(State(mp.clone()), Path(post_rename_id))
                    .await
                    .expect("cleanup post_rename_id"),
                StatusCode::NO_CONTENT
            );
            assert!(mp.session_gates.lock().is_empty());
        }

        // 4. Warm & Cold `load_session` TTL boundary races vs active shared `io_permits`:
        //    a concurrent `get_multipart_upload_status` observing TTL expiry MUST NOT delete
        //    `session_dir` or `part-0001` while an in-flight shared `io_permit` is held, allowing
        //    the in-flight part upload to refresh TTL and `complete_multipart_upload` to succeed.
        let part1_bytes = br#"{"type":"FeatureCollection","#;
        let part2_bytes = br#""features":[]}"#;
        let ttl_race_id = init_named(
            mp.clone(),
            "ttl_boundary.geojson",
            (part1_bytes.len() + part2_bytes.len()) as u64,
        )
        .await;
        let _ = project_files::upload_multipart_part(
            State(mp.clone()),
            Path((ttl_race_id.clone(), 1)),
            Bytes::from_static(part1_bytes),
        )
        .await
        .expect("upload part 1");

        let expired_ts = chrono::Utc::now().timestamp_millis()
            - (i64::try_from(MULTIPART_SESSION_TTL_SECS).unwrap_or(3600) + 30) * 1000;
        let stale_snapshot = {
            let mut guard = mp.sessions.write();
            let s = guard.get_mut(&ttl_race_id).expect("warm session");
            s.updated_at_ms = expired_ts;
            s.clone()
        };
        mp.persist_manifest(&ttl_race_id, &stale_snapshot)
            .await
            .expect("persist expired manifest");

        // 4a. Warm store: hold 1 shared `io_permit` while status check sees expired timestamp.
        {
            let inflight_permit = mp
                .scoped_session_gate(&ttl_race_id)
                .acquire_shared_io("test")
                .await
                .expect("warm shared permit");
            assert!(matches!(
                project_files::get_multipart_upload_status(
                    State(mp.clone()),
                    Path(ttl_race_id.clone())
                )
                .await,
                Err(ApiError::NotFound)
            ));
            assert!(
                mp.part_path(&ttl_race_id, 1).exists(),
                "warm shared load_session must NOT delete staging dir while another io_permit is active"
            );
            assert!(mp.sessions.read().contains_key(&ttl_race_id));
            drop(inflight_permit);
        }

        // 4b. Cold store: empty in-memory `sessions`, expired `manifest.json` on disk, while an
        //     in-flight shared `io_permit` is active — status check must NOT wipe `session_dir`.
        let cold_ttl_store = MultipartUploadStore::new(&tmp_dir);
        {
            let cold_inflight = cold_ttl_store
                .scoped_session_gate(&ttl_race_id)
                .acquire_shared_io("test")
                .await
                .expect("cold shared permit");
            assert!(matches!(
                project_files::get_multipart_upload_status(
                    State(cold_ttl_store.clone()),
                    Path(ttl_race_id.clone()),
                )
                .await,
                Err(ApiError::NotFound)
            ));
            assert!(
                cold_ttl_store.part_path(&ttl_race_id, 1).exists(),
                "cold shared load_session must NOT delete staging dir while another io_permit is active"
            );
            // Simulate the admitted pre-expiry part upload refreshing `updated_at_ms` and committing part 2.
            let mut refreshed = stale_snapshot.clone();
            refreshed.updated_at_ms = chrono::Utc::now().timestamp_millis();
            cold_ttl_store
                .persist_manifest(&ttl_race_id, &refreshed)
                .await
                .expect("refresh manifest");
            cold_ttl_store
                .sessions
                .write()
                .insert(ttl_race_id.clone(), refreshed);
            drop(cold_inflight);
        }
        let _ = project_files::upload_multipart_part(
            State(cold_ttl_store.clone()),
            Path((ttl_race_id.clone(), 2)),
            Bytes::from_static(part2_bytes),
        )
        .await
        .expect("upload part 2 on refreshed session");
        let complete_resp = project_files::complete_multipart_upload(
            State(storage.clone()),
            State(cold_ttl_store.clone()),
            Path(ttl_race_id.clone()),
            Bytes::new(),
        )
        .await
        .expect("complete refreshed session");
        assert_eq!(complete_resp.status(), StatusCode::OK);
        assert!(!cold_ttl_store.session_dir(&ttl_race_id).exists());
        assert!(cold_ttl_store.session_gates.lock().is_empty());
        let _ = mp.sessions.write().remove(&ttl_race_id);

        // 4c. Idle expired session (no other `io_permit` held): `get_multipart_upload_status`
        //     upgrades `1 + (SESSION_IO_PERMITS - 1)` permits and evicts both memory and disk.
        let idle_expired_id = init_named(mp.clone(), "idle_expired.geojson", 512).await;
        {
            let snap = {
                let mut guard = mp.sessions.write();
                let s = guard.get_mut(&idle_expired_id).expect("idle session");
                s.updated_at_ms = expired_ts;
                s.clone()
            };
            mp.persist_manifest(&idle_expired_id, &snap)
                .await
                .expect("persist idle expired");
        }
        assert!(matches!(
            project_files::get_multipart_upload_status(
                State(mp.clone()),
                Path(idle_expired_id.clone())
            )
            .await,
            Err(ApiError::NotFound)
        ));
        assert!(!mp.sessions.read().contains_key(&idle_expired_id));
        assert!(!mp.session_dir(&idle_expired_id).exists());
        assert!(mp.session_gates.lock().is_empty());

        // 5. `evict_expired()` skips live unexpired in-memory sessions without disk manifest reads
        //    (surviving even a stale/corrupt on-disk manifest while live in memory) and ignores
        //    non-directory entries via async `entry.file_type().await`.
        let live_id = init_named(mp.clone(), "live_skip.geojson", 512).await;
        tokio::fs::write(mp.manifest_path(&live_id), b"{corrupt-while-live")
            .await
            .expect("tamper on-disk manifest while in-memory session is fresh");
        let stray_file = mp.staging_root.join("README.keep");
        tokio::fs::write(&stray_file, b"non-dir")
            .await
            .expect("write non-dir file");
        mp.evict_expired().await;
        assert!(
            mp.sessions.read().contains_key(&live_id),
            "live unexpired in-memory session must be fast-skipped by evict_expired"
        );
        assert!(mp.session_dir(&live_id).exists());
        assert!(stray_file.exists());
        assert_eq!(
            project_files::abort_multipart_upload(State(mp.clone()), Path(live_id))
                .await
                .expect("abort live_id"),
            StatusCode::NO_CONTENT
        );
        assert!(mp.session_gates.lock().is_empty());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
