//! Zero-copy browser external image uploads (`HTMLVideoElement`, `HTMLCanvasElement`,
//! `ImageBitmap`) copied directly into Bevy GPU textures via `wgpu::Queue::copy_external_image_to_texture`.

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
use bevy::platform::collections::HashMap;
#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
use rustc_hash::FxHashMap as HashMap;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
use std::cell::RefCell;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
use bevy::{
    asset::AssetId,
    image::Image,
    prelude::{App, IntoScheduleConfigs, Plugin, Res},
    render::{
        Render, RenderApp, RenderSystems,
        render_asset::{RenderAssets, prepare_assets},
        renderer::RenderQueue,
        texture::GpuImage,
    },
};

/// Validates CPU RGBA upload parameters (`TwinCanvas::register_image`) before cancelling any
/// pending same-frame external upload or mutating `pending_images`.
#[cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]
pub(crate) fn validate_cpu_image_upload(
    key: &str,
    width: u32,
    height: u32,
    rgba_len: usize,
) -> Result<(), &'static str> {
    if key.trim().is_empty() {
        return Err("图片 key 不能为空");
    }
    if width == 0 || height == 0 {
        return Err("图片尺寸必须大于 0");
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or("图片尺寸溢出")?;
    if rgba_len != expected {
        return Err("RGBA 字节长度与尺寸不匹配");
    }
    Ok(())
}

/// Coordinates per-slot pending external GPU image uploads against per-surface pending CPU RGBA
/// uploads (`TwinSurfaceState::pending_images`) so same-frame `register_image` and
/// `register_external_*` calls obey strict last-writer-wins ordering regardless of drain order.
#[cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]
pub(crate) struct ExternalUploadQueue<T> {
    slots: HashMap<usize, HashMap<String, T>>,
}

impl<T> Default for ExternalUploadQueue<T> {
    fn default() -> Self {
        Self {
            slots: HashMap::default(),
        }
    }
}

#[cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]
impl<T> ExternalUploadQueue<T> {
    /// Enqueues a newer external upload for `(slot, key)`, removing any stale same-frame CPU
    /// `pending_images` entry for `key` and returning any superseded external upload so its
    /// underlying browser resources (e.g. `ImageBitmap`) can be closed.
    pub(crate) fn enqueue_and_supersede_cpu<P>(
        &mut self,
        slot: usize,
        key: String,
        upload: T,
        pending_cpu_images: &mut HashMap<String, P>,
    ) -> Option<T> {
        pending_cpu_images.remove(&key);
        self.slots.entry(slot).or_default().insert(key, upload)
    }

    /// Cancels any pending same-frame external upload for `(slot, key)` when a newer CPU
    /// `register_image` supersedes it, returning the removed upload so its resources can be closed.
    pub(crate) fn cancel_for_cpu(&mut self, slot: usize, key: &str) -> Option<T> {
        let slot_map = self.slots.get_mut(&slot)?;
        let removed = slot_map.remove(key);
        if slot_map.is_empty() {
            self.slots.remove(&slot);
        }
        removed
    }

    /// Validates a CPU RGBA registration, cancels any pending same-frame external upload for
    /// `(slot, key)`, and enqueues the validated CPU payload into `pending_cpu_images`.
    ///
    /// Invalid dimensions, empty keys, or length mismatches fail without touching either queue.
    pub(crate) fn register_cpu_and_cancel_external(
        &mut self,
        slot: usize,
        key: String,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        pending_cpu_images: &mut HashMap<String, (u32, u32, Vec<u8>)>,
    ) -> Result<Option<T>, &'static str> {
        validate_cpu_image_upload(&key, width, height, rgba.len())?;
        let cancelled = self.cancel_for_cpu(slot, &key);
        pending_cpu_images.insert(key, (width, height, rgba));
        Ok(cancelled)
    }

    /// Drains all pending external uploads queued for `slot`.
    pub(crate) fn drain_slot(&mut self, slot: usize) -> Vec<(String, T)> {
        self.slots
            .remove(&slot)
            .map(|slot_map| slot_map.into_iter().collect())
            .unwrap_or_default()
    }

    /// Clears all pending external uploads for `slot`, invoking `on_drop` on each removed entry.
    pub(crate) fn clear_slot(&mut self, slot: usize, mut on_drop: impl FnMut(T)) {
        if let Some(slot_map) = self.slots.remove(&slot) {
            for upload in slot_map.into_values() {
                on_drop(upload);
            }
        }
    }
}

/// Queue of scheduled render-world external texture copies with deduplication and cancellation by
/// target texture asset ID so newer CPU or external uploads cannot be clobbered by deferred retries.
#[cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]
pub(crate) struct ScheduledCopyQueue<Id, T> {
    jobs: Vec<(Id, T)>,
}

impl<Id, T> Default for ScheduledCopyQueue<Id, T> {
    fn default() -> Self {
        Self { jobs: Vec::new() }
    }
}

#[cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]
impl<Id: PartialEq, T> ScheduledCopyQueue<Id, T> {
    /// Schedules a copy for `id`, superseding any previously queued or deferred copy for the same
    /// `id` and invoking `on_drop` on each superseded job.
    pub(crate) fn schedule(&mut self, id: Id, job: T, on_drop: impl FnMut(T)) {
        self.cancel(&id, on_drop);
        self.jobs.push((id, job));
    }

    /// Cancels all queued or deferred copies for `id`, invoking `on_drop` on each removed job.
    pub(crate) fn cancel(&mut self, id: &Id, mut on_drop: impl FnMut(T)) -> usize {
        let mut removed = 0;
        let mut i = 0;
        while i < self.jobs.len() {
            if self.jobs[i].0 == *id {
                let (_, stale) = self.jobs.remove(i);
                on_drop(stale);
                removed += 1;
            } else {
                i += 1;
            }
        }
        removed
    }

    pub(crate) fn take_all(&mut self) -> Vec<(Id, T)> {
        std::mem::take(&mut self.jobs)
    }

    pub(crate) fn extend(&mut self, retry_jobs: Vec<(Id, T)>) {
        self.jobs.extend(retry_jobs);
    }
}

#[cfg_attr(
    not(all(target_arch = "wasm32", target_os = "unknown")),
    allow(dead_code)
)]
#[inline]
const fn effective_dst_premultiplied_alpha(
    is_webgl2: bool,
    is_image_bitmap: bool,
    requested: bool,
) -> bool {
    // WebGL2 lacks `DownlevelFlags::UNRESTRICTED_EXTERNAL_TEXTURE_COPIES`, so `wgpu-core`
    // rejects `ImageBitmap` copies with `premultiplied_alpha: true`. WebGL2's `texSubImage2D`
    // ignores `UNPACK_PREMULTIPLY_ALPHA_WEBGL` for `ImageBitmap` anyway and relies on the
    // `premultiplyAlpha` option passed to `createImageBitmap(...)`.
    if is_webgl2 && is_image_bitmap {
        false
    } else {
        requested
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
const MAX_DEFERRED_PREPARE_FRAMES: u8 = 2;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) struct ExternalImageUpload {
    pub(crate) source: wgpu::ExternalImageSource,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) premultiplied_alpha: bool,
    pub(crate) flip_y: bool,
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
struct ScheduledExternalCopy {
    source: wgpu::ExternalImageSource,
    width: u32,
    height: u32,
    premultiplied_alpha: bool,
    flip_y: bool,
    retries_left: u8,
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
thread_local! {
    static PENDING_EXTERNAL_UPLOADS: RefCell<ExternalUploadQueue<ExternalImageUpload>> =
        RefCell::new(ExternalUploadQueue::default());
    static RENDER_EXTERNAL_COPIES: RefCell<ScheduledCopyQueue<AssetId<Image>, ScheduledExternalCopy>> =
        RefCell::new(ScheduledCopyQueue::default());
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn close_if_bitmap(source: &wgpu::ExternalImageSource) {
    if let wgpu::ExternalImageSource::ImageBitmap(bmp) = source {
        bmp.close();
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn enqueue_external_upload<P>(
    slot: usize,
    key: String,
    upload: ExternalImageUpload,
    pending_cpu_images: &mut HashMap<String, P>,
) {
    PENDING_EXTERNAL_UPLOADS.with_borrow_mut(|queue| {
        if let Some(prev) = queue.enqueue_and_supersede_cpu(slot, key, upload, pending_cpu_images) {
            close_if_bitmap(&prev.source);
        }
    });
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn register_cpu_image_upload(
    slot: usize,
    key: String,
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    pending_cpu_images: &mut HashMap<String, (u32, u32, Vec<u8>)>,
) -> Result<(), &'static str> {
    PENDING_EXTERNAL_UPLOADS.with_borrow_mut(|queue| {
        let cancelled = queue.register_cpu_and_cancel_external(
            slot,
            key,
            width,
            height,
            rgba,
            pending_cpu_images,
        )?;
        if let Some(prev) = cancelled {
            close_if_bitmap(&prev.source);
        }
        Ok(())
    })
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn drain_slot_uploads(slot: usize) -> Vec<(String, ExternalImageUpload)> {
    PENDING_EXTERNAL_UPLOADS.with_borrow_mut(|queue| queue.drain_slot(slot))
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn clear_slot_uploads(slot: usize) {
    PENDING_EXTERNAL_UPLOADS.with_borrow_mut(|queue| {
        queue.clear_slot(slot, |upload| close_if_bitmap(&upload.source));
    });
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn schedule_render_copy(asset_id: AssetId<Image>, upload: ExternalImageUpload) {
    RENDER_EXTERNAL_COPIES.with_borrow_mut(|queue| {
        queue.schedule(
            asset_id,
            ScheduledExternalCopy {
                source: upload.source,
                width: upload.width,
                height: upload.height,
                premultiplied_alpha: upload.premultiplied_alpha,
                flip_y: upload.flip_y,
                retries_left: MAX_DEFERRED_PREPARE_FRAMES,
            },
            |stale| close_if_bitmap(&stale.source),
        );
    });
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn cancel_render_copies(asset_id: AssetId<Image>) {
    RENDER_EXTERNAL_COPIES.with_borrow_mut(|queue| {
        queue.cancel(&asset_id, |stale| close_if_bitmap(&stale.source));
    });
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn flush_external_texture_copies(
    gpu_images: Res<RenderAssets<GpuImage>>,
    render_queue: Res<RenderQueue>,
) {
    let jobs = RENDER_EXTERNAL_COPIES.with_borrow_mut(ScheduledCopyQueue::take_all);
    if jobs.is_empty() {
        return;
    }

    let is_webgl2 = cfg!(all(feature = "webgl2", not(feature = "webgpu")));
    let mut retry_jobs = Vec::new();
    let mut webgl2_submitted_bitmaps: Vec<web_sys::ImageBitmap> = Vec::new();
    for (asset_id, mut job) in jobs {
        let Some(gpu_image) = gpu_images.get(asset_id) else {
            if job.retries_left > 0 {
                job.retries_left -= 1;
                retry_jobs.push((asset_id, job));
            } else {
                close_if_bitmap(&job.source);
            }
            continue;
        };

        let src_w = job.source.width();
        let src_h = job.source.height();
        let dst_size = gpu_image.texture_descriptor.size;
        let copy_w = job.width.min(src_w).min(dst_size.width);
        let copy_h = job.height.min(src_h).min(dst_size.height);
        if copy_w == 0 || copy_h == 0 {
            close_if_bitmap(&job.source);
            continue;
        }

        let bitmap_to_close = match &job.source {
            wgpu::ExternalImageSource::ImageBitmap(bmp) => Some(bmp.clone()),
            _ => None,
        };
        let dst_premultiplied_alpha = effective_dst_premultiplied_alpha(
            is_webgl2,
            bitmap_to_close.is_some(),
            job.premultiplied_alpha,
        );

        let src_info = wgpu::CopyExternalImageSourceInfo {
            source: job.source,
            origin: wgpu::Origin2d::ZERO,
            flip_y: job.flip_y,
        };
        let dst_texture: &wgpu::Texture = &gpu_image.texture;
        let dst_info = wgpu::CopyExternalImageDestInfo {
            texture: dst_texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
            color_space: wgpu::PredefinedColorSpace::Srgb,
            premultiplied_alpha: dst_premultiplied_alpha,
        };
        let copy_size = wgpu::Extent3d {
            width: copy_w,
            height: copy_h,
            depth_or_array_layers: 1,
        };
        render_queue.copy_external_image_to_texture(&src_info, dst_info, copy_size);
        if let Some(bmp) = bitmap_to_close {
            if is_webgl2 {
                // `wgpu-core`'s WebGL2 `copy_external_image_to_texture` only records the
                // `ImageBitmap` handle into `PendingWrites` until `queue.submit()` replays it.
                // Closing the bitmap immediately detaches it before `texSubImage2D` runs, leaving
                // every zero-copy WebGL2 HUD/overlay PNG permanently blank `(0, 0, 0, 0)`.
                webgl2_submitted_bitmaps.push(bmp);
            } else {
                bmp.close();
            }
        }
    }

    if is_webgl2 && !webgl2_submitted_bitmaps.is_empty() {
        render_queue.submit(std::iter::empty());
        for bmp in webgl2_submitted_bitmaps {
            bmp.close();
        }
    }

    if !retry_jobs.is_empty() {
        RENDER_EXTERNAL_COPIES.with_borrow_mut(|queue| {
            queue.extend(retry_jobs);
        });
    }
}

/// Flushes queued external browser images directly into Bevy GPU textures during render prep.
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) struct ExternalTextureCopyPlugin;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
impl Plugin for ExternalTextureCopyPlugin {
    fn build(&self, app: &mut App) {
        if let Some(render_app) = app.get_sub_app_mut(RenderApp) {
            render_app.add_systems(
                Render,
                flush_external_texture_copies
                    .in_set(RenderSystems::PrepareAssets)
                    .after(prepare_assets::<GpuImage>),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ExternalUploadQueue, HashMap, ScheduledCopyQueue, effective_dst_premultiplied_alpha,
        validate_cpu_image_upload,
    };

    #[test]
    fn cpu_register_image_cancels_same_frame_pending_external_upload() {
        let mut queue = ExternalUploadQueue::<&str>::default();
        let mut pending_cpu: HashMap<String, Vec<u8>> = HashMap::default();
        let key = "/assets/shared.png".to_owned();

        // 1. External bitmap enqueued first in the frame.
        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "bmp-1", &mut pending_cpu),
            None
        );

        // 2. Newer CPU `register_image` arrives before the next tick for the same key.
        let cancelled = queue.cancel_for_cpu(0, &key);
        pending_cpu.insert(key.clone(), vec![255; 16]);

        assert_eq!(
            cancelled,
            Some("bmp-1"),
            "newer CPU upload must cancel and return the superseded external upload for cleanup"
        );
        assert!(
            queue.drain_slot(0).is_empty(),
            "stale external upload must not drain after same-frame CPU register_image"
        );
        assert_eq!(pending_cpu.get(&key).map(Vec::len), Some(16));
    }

    #[test]
    fn external_upload_clears_stale_same_frame_cpu_pending_image() {
        let mut queue = ExternalUploadQueue::<&str>::default();
        let mut pending_cpu: HashMap<String, Vec<u8>> = HashMap::default();
        let key = "/assets/live.png".to_owned();
        let other_key = "/assets/other.png".to_owned();

        // 1. CPU `register_image` enqueued first in the frame.
        pending_cpu.insert(key.clone(), vec![10; 16]);
        pending_cpu.insert(other_key.clone(), vec![20; 16]);

        // 2. Newer external upload arrives in the same frame for `key`.
        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "bmp-2", &mut pending_cpu),
            None
        );

        assert!(
            !pending_cpu.contains_key(&key),
            "newer external upload must clear stale same-frame CPU pending_images entry"
        );
        assert!(
            pending_cpu.contains_key(&other_key),
            "unrelated pending CPU images must remain intact"
        );
        let drained = queue.drain_slot(0);
        assert_eq!(drained, vec![(key, "bmp-2")]);
    }

    #[test]
    fn repeated_same_frame_alternation_and_slot_isolation_preserve_last_writer() {
        let mut queue = ExternalUploadQueue::<&str>::default();
        let mut pending_slot0: HashMap<String, &str> = HashMap::default();
        let mut pending_slot1: HashMap<String, &str> = HashMap::default();
        let key = "https://tiles.example.test/4/10/5.png".to_owned();

        // Slot 1 has an independent external upload for the same URL key.
        assert_eq!(
            queue.enqueue_and_supersede_cpu(1, key.clone(), "slot1-bmp", &mut pending_slot1),
            None
        );

        // Slot 0 alternates ext1 -> ext2 -> cpu1 -> ext3 -> cpu2 within a single frame.
        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "slot0-bmp1", &mut pending_slot0),
            None
        );
        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "slot0-bmp2", &mut pending_slot0),
            Some("slot0-bmp1")
        );
        assert_eq!(queue.cancel_for_cpu(0, &key), Some("slot0-bmp2"));
        pending_slot0.insert(key.clone(), "slot0-cpu1");

        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "slot0-bmp3", &mut pending_slot0),
            None
        );
        assert!(!pending_slot0.contains_key(&key));

        assert_eq!(queue.cancel_for_cpu(0, &key), Some("slot0-bmp3"));
        pending_slot0.insert(key.clone(), "slot0-cpu2");

        // Slot 0 keeps only cpu2; slot 1 keeps its independent external upload untouched.
        assert!(queue.drain_slot(0).is_empty());
        assert_eq!(pending_slot0.get(&key), Some(&"slot0-cpu2"));
        assert_eq!(queue.drain_slot(1), vec![(key, "slot1-bmp")]);
    }

    #[test]
    fn clear_slot_drops_all_queued_entries_only_for_target_slot() {
        let mut queue = ExternalUploadQueue::<&str>::default();
        let mut pending: HashMap<String, ()> = HashMap::default();
        queue.enqueue_and_supersede_cpu(0, "a".to_owned(), "bmp-a", &mut pending);
        queue.enqueue_and_supersede_cpu(0, "b".to_owned(), "bmp-b", &mut pending);
        queue.enqueue_and_supersede_cpu(2, "a".to_owned(), "bmp-slot2", &mut pending);

        let mut closed = Vec::new();
        queue.clear_slot(0, |bmp| closed.push(bmp));
        closed.sort_unstable();
        assert_eq!(closed, vec!["bmp-a", "bmp-b"]);
        assert!(queue.drain_slot(0).is_empty());
        assert_eq!(queue.drain_slot(2), vec![("a".to_owned(), "bmp-slot2")]);
    }

    #[test]
    fn scheduled_copy_queue_supersedes_and_cancels_stale_deferred_copies_per_asset() {
        let mut copies = ScheduledCopyQueue::<u64, &str>::default();
        let mut closed = Vec::new();

        copies.schedule(10, "bmp-10-old", |s| closed.push(s));
        copies.schedule(20, "bmp-20", |s| closed.push(s));
        // Newer external copy for asset 10 supersedes and closes the older deferred copy.
        copies.schedule(10, "bmp-10-new", |s| closed.push(s));
        assert_eq!(closed, vec!["bmp-10-old"]);

        // Newer CPU upload on asset 10 cancels any deferred external copy for asset 10.
        let removed = copies.cancel(&10, |s| closed.push(s));
        assert_eq!(removed, 1);
        assert_eq!(closed, vec!["bmp-10-old", "bmp-10-new"]);

        // Asset 20 remains queued untouched.
        assert_eq!(copies.take_all(), vec![(20, "bmp-20")]);
        assert!(copies.take_all().is_empty());
    }

    #[test]
    fn effective_dst_premultiplied_alpha_disables_webgl2_bitmap_premultiply() {
        assert!(!effective_dst_premultiplied_alpha(true, true, true));
        assert!(!effective_dst_premultiplied_alpha(true, true, false));
        assert!(effective_dst_premultiplied_alpha(true, false, true));
        assert!(!effective_dst_premultiplied_alpha(true, false, false));
        assert!(effective_dst_premultiplied_alpha(false, true, true));
        assert!(!effective_dst_premultiplied_alpha(false, true, false));
    }

    #[test]
    fn invalid_cpu_register_image_does_not_cancel_pending_external_upload() {
        let mut queue = ExternalUploadQueue::<&str>::default();
        let mut pending_cpu: HashMap<String, (u32, u32, Vec<u8>)> = HashMap::default();
        let key = "/assets/valid-ext.png".to_owned();

        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "bmp-valid", &mut pending_cpu),
            None
        );

        // 0x0 dimensions, empty/whitespace key, dimension overflow, and byte-length mismatch must
        // all reject WITHOUT cancelling the pending valid external upload.
        assert!(
            queue
                .register_cpu_and_cancel_external(
                    0,
                    key.clone(),
                    0,
                    0,
                    Vec::new(),
                    &mut pending_cpu,
                )
                .is_err()
        );
        assert!(
            queue
                .register_cpu_and_cancel_external(
                    0,
                    key.clone(),
                    4,
                    0,
                    Vec::new(),
                    &mut pending_cpu,
                )
                .is_err()
        );
        assert!(
            queue
                .register_cpu_and_cancel_external(
                    0,
                    "   ".to_owned(),
                    2,
                    2,
                    vec![255; 16],
                    &mut pending_cpu,
                )
                .is_err()
        );
        assert!(
            queue
                .register_cpu_and_cancel_external(
                    0,
                    key.clone(),
                    2,
                    2,
                    vec![255; 12],
                    &mut pending_cpu,
                )
                .is_err()
        );
        assert!(validate_cpu_image_upload(&key, u32::MAX, u32::MAX, 0).is_err());

        assert!(
            pending_cpu.is_empty(),
            "rejected CPU register_image calls must not enqueue into pending_images"
        );
        assert_eq!(
            queue.drain_slot(0),
            vec![(key.clone(), "bmp-valid")],
            "pending valid external upload must survive rejected register_image calls"
        );

        // Now confirm a valid CPU registration cancels a pending external upload and queues CPU.
        assert_eq!(
            queue.enqueue_and_supersede_cpu(0, key.clone(), "bmp-to-cancel", &mut pending_cpu),
            None
        );
        let cancelled = queue
            .register_cpu_and_cancel_external(0, key.clone(), 2, 2, vec![128; 16], &mut pending_cpu)
            .expect("valid CPU upload must succeed");
        assert_eq!(cancelled, Some("bmp-to-cancel"));
        assert!(queue.drain_slot(0).is_empty());
        assert_eq!(
            pending_cpu.get(&key).map(|(w, h, buf)| (*w, *h, buf.len())),
            Some((2, 2, 16))
        );
    }
}
