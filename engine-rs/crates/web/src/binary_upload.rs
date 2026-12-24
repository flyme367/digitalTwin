//! Safe, pre-allocated chunked binary asset upload staging shared between host tests and WASM.
#![cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
use bevy::platform::collections::HashMap;
#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
use rustc_hash::FxHashMap as HashMap;

/// Maximum binary asset payload accepted from JS (128 MiB).
pub const MAX_BINARY_ASSET_BYTES: usize = 128 * 1024 * 1024;
/// Maximum simultaneous in-flight chunked uploads per canvas.
pub const MAX_PENDING_BINARY_UPLOADS: usize = 64;

struct StagedBinaryUpload {
    key: String,
    mime: String,
    bytes: Vec<u8>,
}

/// Completed binary asset ready to be moved directly into `TwinSurfaceState::queue_binary_asset`.
pub struct CommittedBinaryUpload {
    pub key: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// Per-canvas registry of in-flight chunked binary uploads.
#[derive(Default)]
pub struct BinaryUploadStaging {
    next_id: u32,
    entries: HashMap<u32, StagedBinaryUpload>,
}

impl BinaryUploadStaging {
    /// Pre-allocates a staging buffer for a streamed binary asset upload.
    ///
    /// # Errors
    /// Returns an error message if `key` is empty, `expected_bytes` exceeds 128 MiB,
    /// or the concurrent upload limit is reached.
    pub fn begin(
        &mut self,
        key: &str,
        mime: &str,
        expected_bytes: u32,
    ) -> Result<u32, &'static str> {
        if key.trim().is_empty() {
            return Err("资源 key 不能为空");
        }
        let capacity = expected_bytes as usize;
        if capacity > MAX_BINARY_ASSET_BYTES {
            return Err("二进制资源大小超过 128 MiB 上限");
        }
        if self.entries.len() >= MAX_PENDING_BINARY_UPLOADS {
            return Err("并发二进制资源上传数量已达上限");
        }
        let mut upload_id = self.next_id.wrapping_add(1).max(1);
        while self.entries.contains_key(&upload_id) {
            upload_id = upload_id.wrapping_add(1).max(1);
        }
        self.next_id = upload_id;
        self.entries.insert(
            upload_id,
            StagedBinaryUpload {
                key: key.to_owned(),
                mime: mime.to_owned(),
                bytes: Vec::with_capacity(capacity),
            },
        );
        Ok(upload_id)
    }

    /// Reserves `chunk_len` bytes at the tail of the staged buffer and invokes `write_into`
    /// to copy chunk bytes directly into WASM memory without an intermediate allocation.
    ///
    /// # Errors
    /// Returns an error message if `upload_id` is unknown or the total payload exceeds 128 MiB.
    pub fn append_with<F>(
        &mut self,
        upload_id: u32,
        chunk_len: usize,
        write_into: F,
    ) -> Result<(), &'static str>
    where
        F: FnOnce(&mut [u8]),
    {
        let exceeded = {
            let Some(entry) = self.entries.get_mut(&upload_id) else {
                return Err("无效的二进制资源上传句柄");
            };
            if chunk_len == 0 {
                return Ok(());
            }
            let Some(new_len) = entry.bytes.len().checked_add(chunk_len) else {
                self.entries.remove(&upload_id);
                return Err("二进制资源大小超过 128 MiB 上限");
            };
            if new_len > MAX_BINARY_ASSET_BYTES {
                true
            } else {
                let start = entry.bytes.len();
                entry.bytes.resize(new_len, 0);
                write_into(&mut entry.bytes[start..new_len]);
                false
            }
        };
        if exceeded {
            self.entries.remove(&upload_id);
            return Err("二进制资源大小超过 128 MiB 上限");
        }
        Ok(())
    }

    /// Finalizes a staged upload, normalizing any `obj3` header in place and returning
    /// the owned `Vec<u8>` without cloning.
    ///
    /// # Errors
    /// Returns an error message if `upload_id` is unknown.
    pub fn commit(
        &mut self,
        upload_id: u32,
        mime_override: Option<String>,
    ) -> Result<CommittedBinaryUpload, &'static str> {
        let mut entry = self
            .entries
            .remove(&upload_id)
            .ok_or("无效的二进制资源上传句柄")?;
        let normalized_obj3 =
            entry.bytes.len() >= 20 && &entry.bytes[..8] == b"obj3\x02\x00\x00\x00";
        if normalized_obj3 {
            entry.bytes[..4].copy_from_slice(b"glTF");
        }
        if entry.bytes.capacity() > entry.bytes.len().saturating_mul(2)
            && entry.bytes.capacity().saturating_sub(entry.bytes.len()) > 64 * 1024
        {
            entry.bytes.shrink_to_fit();
        }
        let mime = if normalized_obj3 {
            "model/gltf-binary".to_owned()
        } else {
            mime_override
                .filter(|m| !m.trim().is_empty())
                .unwrap_or(entry.mime)
        };
        Ok(CommittedBinaryUpload {
            key: entry.key,
            mime,
            bytes: entry.bytes,
        })
    }

    /// Aborts an in-flight upload and frees its buffer immediately.
    pub fn abort(&mut self, upload_id: u32) {
        self.entries.remove(&upload_id);
    }

    /// Frees all staged upload buffers (called on `TwinCanvas::drop`).
    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn append_slice(
        staging: &mut BinaryUploadStaging,
        upload_id: u32,
        chunk: &[u8],
    ) -> Result<(), &'static str> {
        staging.append_with(upload_id, chunk.len(), |dst| dst.copy_from_slice(chunk))
    }

    #[test]
    fn rejects_empty_key_and_oversized_expected_bytes() {
        let mut staging = BinaryUploadStaging::default();
        assert!(
            staging
                .begin("   ", "application/octet-stream", 16)
                .is_err()
        );
        assert!(
            staging
                .begin(
                    "/assets/huge.glb",
                    "model/gltf-binary",
                    (MAX_BINARY_ASSET_BYTES + 1) as u32
                )
                .is_err()
        );
        assert!(staging.entries.is_empty());
    }

    #[test]
    fn enforces_max_concurrent_uploads_and_frees_slots_on_abort() {
        let mut staging = BinaryUploadStaging::default();
        let mut ids = Vec::new();
        for idx in 0..MAX_PENDING_BINARY_UPLOADS {
            let id = staging
                .begin(&format!("/assets/m_{idx}.glb"), "model/gltf-binary", 16)
                .expect("within concurrency cap");
            ids.push(id);
        }
        assert!(
            staging
                .begin("/assets/overflow.glb", "model/gltf-binary", 16)
                .is_err()
        );
        staging.abort(ids[0]);
        let reused = staging
            .begin("/assets/retry.glb", "model/gltf-binary", 16)
            .expect("slot freed after abort");
        assert!(reused >= 1);
        staging.clear();
        assert!(staging.entries.is_empty());
    }

    #[test]
    fn normalizes_split_obj3_magic_header_in_place_across_chunks() {
        let mut staging = BinaryUploadStaging::default();
        let id = staging
            .begin("/kits/assets/factory.obj3", "application/octet-stream", 24)
            .expect("begin upload");
        append_slice(&mut staging, id, b"obj").expect("chunk 1");
        append_slice(&mut staging, id, b"3\x02\x00\x00\x00").expect("chunk 2");
        append_slice(&mut staging, id, b"0123456789abcdef").expect("chunk 3");

        let committed = staging
            .commit(id, Some("application/octet-stream".to_owned()))
            .expect("commit");
        assert_eq!(committed.key, "/kits/assets/factory.obj3");
        assert_eq!(committed.mime, "model/gltf-binary");
        assert_eq!(&committed.bytes[..8], b"glTF\x02\x00\x00\x00");
        assert_eq!(&committed.bytes[8..], b"0123456789abcdef");
    }

    #[test]
    fn rejects_accumulated_overflow_and_evicts_staging_entry() {
        let mut staging = BinaryUploadStaging::default();
        let id = staging
            .begin("/assets/stream.glb", "model/gltf-binary", 64)
            .expect("begin");
        append_slice(&mut staging, id, &[1_u8; 32]).expect("small chunk");
        let err = staging.append_with(id, MAX_BINARY_ASSET_BYTES, |dst| dst.fill(0));
        assert!(err.is_err());
        assert!(staging.entries.is_empty());
        assert!(staging.commit(id, None).is_err());
    }

    #[test]
    fn shrinks_overallocated_buffer_on_commit() {
        let mut staging = BinaryUploadStaging::default();
        let id = staging
            .begin("/assets/small.glb", "model/gltf-binary", 512 * 1024)
            .expect("begin");
        append_slice(&mut staging, id, b"tiny-payload").expect("chunk");
        let committed = staging.commit(id, None).expect("commit");
        assert_eq!(committed.bytes, b"tiny-payload");
        assert!(
            committed.bytes.capacity() < 64 * 1024,
            "overallocated capacity {} should shrink on commit",
            committed.bytes.capacity()
        );
    }
}
