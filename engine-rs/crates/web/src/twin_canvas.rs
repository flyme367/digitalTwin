//! Unified Bevy WebGPU/WebGL2 browser canvas host for Shanhaibi editor and published boards.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::OnceLock,
};

use rustc_hash::{FxBuildHasher, FxHashMap};

use bevy::{
    app::AppExit,
    asset::{
        AssetMetaCheck, AssetPlugin,
        io::{
            AssetSourceBuilder,
            memory::{Dir, MemoryAssetReader},
        },
    },
    camera::{ImageRenderTarget, Projection, RenderTarget, visibility::RenderLayers},
    core_pipeline::tonemapping::Tonemapping,
    diagnostic::{DiagnosticsStore, FrameTimeDiagnosticsPlugin},
    ecs::{
        self as bevy_ecs,
        system::{NonSendMarker, RunSystemOnce, SystemParam},
    },
    log::LogPlugin,
    pbr::DefaultOpaqueRendererMethod,
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::{
        Render, RenderApp,
        render_resource::{TextureFormat, TextureUsages},
        renderer::RenderAdapterInfo,
        sync_world::MainEntity,
        view::window::{ExtractedWindow, prepare_windows},
    },
    window::{CompositeAlphaMode, ExitCondition, PrimaryWindow, RequestRedraw, WindowRef},
    winit::{EventLoopProxy, EventLoopProxyWrapper, UpdateMode, WinitSettings, WinitUserEvent},
};
use bevy_egui::{
    EguiContext, EguiContextSettings, EguiFullOutput, EguiGlobalSettings, EguiPlugin,
    EguiTextureHandle, EguiUserTextures, egui,
};
use digitaltwin_charts::{Chart, ChartCompositingPlugin, ChartExportPlugin, decode_chart};
use digitaltwin_controls::{Control, decode_control};
use digitaltwin_kits::{KitVisual, decode_kit};
use digitaltwin_media::{Media, decode_media, decode_media_runtime};
use digitaltwin_protocol::{decode_canvas_document_borrowed, encode_canvas_event};
use digitaltwin_render::{
    AoRegionRegistry, BinaryAssetHub, BinaryLutRegistry, CameraPostFxSyncInput,
    EnvAtmospherePlugin, EnvSyncParams, ForeboardBackdropBlurSettings, FrameTelemetryInput,
    FxInteractionSignals, Light3dBackdropQuad, Light3dBackdropSyncInput, Light3dEvalContext,
    Light3dRuntimeState, MemoryAssetDir, NODE_PATCH_OPACITY, NODE_PATCH_POSITION,
    NODE_PATCH_ROTATION_DEG, NODE_PATCH_SCALE, NODE_PATCH_VISIBLE, NODE_PATCH_VISIBLE_VALUE,
    NodeLivePatch, NodeVisualRegistry, Pending3dEvents, PostFxPlugin, PrepassRuntimeState,
    Scene3dSyncContext, SceneRuntimeClock, SlotDrawTelemetryQueries, SlotEnvSyncInput,
    SlotViewportShading, SyncedRevisions, TwinAvatarPart, TwinEditorCameraGizmo, TwinScene3dPlugin,
    TwinSceneEntity, TwinSurfaceState, TwinThirdPersonAvatar, apply_script_commands_to_surface,
    classify_gpu_adapter, compute_scene_image_telemetry_stats, compute_slot_draw_telemetry,
    env::{BirdAgentEntity, ProceduralSkyDome},
    extract_lua_scripts_from_state, extract_node_snapshots_for_slot,
    fx::slot_has_active_volumetric_light,
    gis::{GisVectorLabelRegistry, MonomerZoneEntity},
    is_3d_only_map_rgba_key, look_at_stable,
    models::room_culling::RoomCullingState,
    paint_surface_2d_split,
    plotting::markers::MarkerRuntimeState,
    postfx::{BackendCapabilities, is_projection_perspective, resolve_quality_profile},
    project_3d_gizmo, project_selected_3d_boxes, resolve_foreboard_backdrop_blur,
    sync_camera_postfx_and_quality, sync_camera_projection,
    sync_scene_cameras_and_avatars_with_live, sync_slot_3d_with_context, sync_slot_env,
    sync_slot_light3d_backdrop,
};
use digitaltwin_scene::{
    BoardLayerStack, CameraViewPreset, CarouselAnimation, GizmoMode, GizmoSpace, TwinExposureMode,
    TwinLight3dSettings, TwinSkySettings, TwinViewportShading,
};
use digitaltwin_scripting::{
    SandboxPolicy, ScriptCommand, ScriptInput, ScriptRuntimeHandle, TickBatchSnapshot,
    decode_script_commands, decode_script_input, encode_script_input,
};
use js_sys::{Date, Function, Promise, Uint8Array};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use web_sys::{HtmlCanvasElement, HtmlVideoElement, ImageBitmap, Worker};

#[cfg(feature = "publish-realtime")]
use crate::realtime_wasm::{
    ConnectRealtimeArgs, RealtimeTelemetryState, SharedRealtimeState, spawn_wasm_realtime,
};
use crate::{
    binary_upload::{BinaryUploadStaging, MAX_BINARY_ASSET_BYTES},
    external_textures::{
        ExternalImageUpload, ExternalTextureCopyPlugin, cancel_render_copies, clear_slot_uploads,
        drain_slot_uploads, enqueue_external_upload, register_cpu_image_upload,
        schedule_render_copy,
    },
};

static FONTS: OnceLock<egui::FontDefinitions> = OnceLock::new();
const STARTUP_TIMEOUT_MS: f64 = 25_000.0;
const IDLE_EXIT_FRAMES: u32 = 30;
const MAX_SLOTS: usize = 32;
const FRAME_PACING_COOLDOWN_MS: f64 = 1_500.0;
const IDLE_HEARTBEAT_FOCUSED: std::time::Duration = std::time::Duration::from_millis(250);
const IDLE_HEARTBEAT_UNFOCUSED: std::time::Duration = std::time::Duration::from_millis(1_000);

type SharedSurface = Rc<RefCell<TwinSurfaceState>>;
type SharedLuaRuntime = Rc<RefCell<Option<ScriptRuntimeHandle>>>;

struct PendingPick {
    surface_id: u32,
    x: f32,
    y: f32,
    layers_only: bool,
    resolve: Function,
}

struct PendingCreate {
    id: u32,
    canvas: HtmlCanvasElement,
    cancelled: Rc<Cell<bool>>,
}

thread_local! {
    static STARTED: Cell<bool> = const { Cell::new(false) };
    static LOG_INITIALIZED: Cell<bool> = const { Cell::new(false) };
    static ANY_READY_EVER: Cell<bool> = const { Cell::new(false) };
    static NEXT_ID: Cell<u32> = const { Cell::new(1) };
    static SLOT_MASK: Cell<u32> = const { Cell::new(0) };
    static OPS: RefCell<Vec<CanvasOp>> = const { RefCell::new(Vec::new()) };
    static READY: RefCell<HashSet<Entity>> = const { RefCell::new(HashSet::new()) };
    static PENDING_PICKS: RefCell<Vec<PendingPick>> = const { RefCell::new(Vec::new()) };
    static PENDING_CREATES: RefCell<Vec<PendingCreate>> = const { RefCell::new(Vec::new()) };
    static WAKE_PROXY: RefCell<Option<EventLoopProxy<WinitUserEvent>>> =
        const { RefCell::new(None) };
    static LAST_ACTIVITY_MS: Cell<f64> = const { Cell::new(0.0) };
    static IDLE_THROTTLED: Cell<bool> = const { Cell::new(false) };
    static LAST_IDLE_EXIT_MS: Cell<f64> = const { Cell::new(0.0) };
}

fn is_low_fps_suppressed(now_ms: f64) -> bool {
    IDLE_THROTTLED.with(Cell::get)
        || page_is_hidden()
        || {
            let exited = LAST_IDLE_EXIT_MS.with(Cell::get);
            exited > 0.0 && now_ms >= exited && now_ms - exited < FRAME_PACING_COOLDOWN_MS
        }
}

#[cfg(feature = "publish-realtime")]
pub(crate) fn wake_canvas_activity() {
    mark_activity();
}

fn mark_activity() {
    LAST_ACTIVITY_MS.with(|ts| ts.set(Date::now()));
    WAKE_PROXY.with_borrow(|proxy| {
        if let Some(proxy) = proxy.as_ref() {
            let _ = proxy.send_event(WinitUserEvent::WakeUp);
        }
    });
}

fn page_is_hidden() -> bool {
    web_sys::window()
        .and_then(|w| w.document())
        .is_some_and(|d| d.hidden())
}

fn compute_web_update_modes(active: bool, page_hidden: bool) -> (UpdateMode, UpdateMode) {
    if page_hidden {
        let low = UpdateMode::reactive_low_power(IDLE_HEARTBEAT_UNFOCUSED);
        return (low, low);
    }
    if active {
        // Keep both focused and unfocused modes continuous while the tab is visible:
        // `surface_window()` starts with `focused: false` and publish/overlay pages often
        // interact without focusing the `<canvas>` DOM element, so throttling `unfocused_mode`
        // to `reactive_low_power(100ms)` would cap active animations/videos at 10 FPS.
        (UpdateMode::Continuous, UpdateMode::Continuous)
    } else {
        let idle = UpdateMode::Reactive {
            wait: IDLE_HEARTBEAT_FOCUSED,
            react_to_device_events: false,
            react_to_user_events: true,
            react_to_window_events: true,
        };
        (idle, idle)
    }
}

enum CanvasOp {
    Open {
        id: u32,
        slot: usize,
        canvas: HtmlCanvasElement,
        state: SharedSurface,
        lua_runtime: SharedLuaRuntime,
        #[cfg(feature = "publish-realtime")]
        realtime_state: SharedRealtimeState,
        on_event: Function,
        window_out: Rc<Cell<Option<Entity>>>,
        cancelled: Rc<Cell<bool>>,
        is_mobile_browser: bool,
    },
    Close(u32),
}

#[derive(Component)]
struct SurfaceCamera3d(u32);

#[derive(Component)]
struct SurfaceCamera2d(u32);

#[derive(Component)]
struct SurfaceBackdropBlurCamera2d;

#[derive(Component)]
struct SurfaceForeboardCamera2d;

struct ActiveSurface {
    slot: usize,
    canvas: HtmlCanvasElement,
    window: Entity,
    cam3d: Entity,
    cam2d: Entity,
    blur_cam2d: Entity,
    fore_cam2d: Option<Entity>,
    backdrop_blur_active: bool,
    underlay_target: Option<(UVec2, f32, Handle<Image>)>,
    lights: Vec<Entity>,
    pub(crate) state: SharedSurface,
    lua_runtime: SharedLuaRuntime,
    #[cfg(feature = "publish-realtime")]
    realtime_state: SharedRealtimeState,
    on_event: Function,
    cancelled: Rc<Cell<bool>>,
    is_mobile_browser: bool,
}

#[derive(Default)]
struct Surfaces(HashMap<u32, ActiveSurface>);

/// Unified Bevy 2D/3D canvas handle exposed to TypeScript/JavaScript.
#[wasm_bindgen]
pub struct TwinCanvas {
    id: u32,
    slot: usize,
    pub(crate) state: SharedSurface,
    lua_runtime: SharedLuaRuntime,
    canvas: HtmlCanvasElement,
    original_id: String,
    window_entity: Rc<Cell<Option<Entity>>>,
    pending_uploads: RefCell<BinaryUploadStaging>,
    #[cfg(feature = "publish-realtime")]
    realtime_state: SharedRealtimeState,
}

impl TwinCanvas {
    /// Map a CSS offset to the same logical viewport that painted the last frame.
    /// A browser can report a device-pixel content box that differs from CSS size
    /// times devicePixelRatio, especially in scaled or emulated browser windows.
    fn surface_point(&self, x: f32, y: f32) -> [f32; 2] {
        let [width, height] = self.state.borrow().viewport_size;
        let css_width = self.canvas.client_width();
        let css_height = self.canvas.client_height();
        if css_width <= 0 || css_height <= 0 {
            return [x, y];
        }
        [
            x * (width / css_width as f32),
            y * (height / css_height as f32),
        ]
    }
}

impl Drop for TwinCanvas {
    fn drop(&mut self) {
        #[cfg(feature = "publish-realtime")]
        self.realtime_state.borrow_mut().cancel_connection();
        self.pending_uploads.borrow_mut().clear();
        *self.lua_runtime.borrow_mut() = None;
        PENDING_CREATES.with_borrow_mut(|pending| {
            pending.retain(|entry| entry.id != self.id);
        });
        let mut cancelled_unopened = false;
        OPS.with_borrow_mut(|ops| {
            let before = ops.len();
            ops.retain(|op| !matches!(op, CanvasOp::Open { id, .. } if *id == self.id));
            cancelled_unopened = ops.len() < before;
            if !cancelled_unopened && STARTED.with(Cell::get) {
                ops.push(CanvasOp::Close(self.id));
            }
        });
        release_slot(self.slot);
        clear_slot_uploads(self.slot);
        self.canvas.set_id(&self.original_id);
    }
}

#[wasm_bindgen]
impl TwinCanvas {
    /// Cancels any in-flight `TwinCanvas::create` call waiting on `canvas`.
    pub fn cancel_create(canvas: &HtmlCanvasElement) -> bool {
        let mut matched = false;
        PENDING_CREATES.with_borrow(|pending| {
            for entry in pending {
                if entry.canvas == *canvas {
                    entry.cancelled.set(true);
                    matched = true;
                }
            }
        });
        matched
    }

    /// Registers the workspace CJK font for all Bevy canvases.
    ///
    /// # Errors
    /// Returns an error if `bytes` is not a valid OpenType or TrueType font.
    pub fn register_font(bytes: Vec<u8>) -> Result<(), JsValue> {
        let valid = bytes.len() >= 12
            && (bytes.starts_with(b"OTTO") || bytes.starts_with(&[0x00, 0x01, 0x00, 0x00]));
        if !valid {
            return Err(js_err("无效的字体文件"));
        }
        FONTS.get_or_init(|| digitaltwin_charts::canvas_fonts(bytes));
        Ok(())
    }

    /// Creates a new Bevy canvas attached to `canvas` from a `DTCD` FlatBuffers snapshot.
    ///
    /// # Errors
    /// Returns an error for invalid snapshots, detached canvases, cancelled initialization,
    /// exhausted slots, or GPU startup timeout.
    pub async fn create(
        canvas: HtmlCanvasElement,
        snapshot: &[u8],
        on_event: Function,
    ) -> Result<TwinCanvas, JsValue> {
        console_error_panic_hook::set_once();
        let decoded =
            decode_canvas_document_borrowed(snapshot).map_err(|e| js_err(e.to_string()))?;
        let blobs = decode_blobs(
            &decoded.chart_blobs,
            &decoded.control_blobs,
            &decoded.media_blobs,
            &decoded.kit_blobs,
        )?;
        let window = web_sys::window().ok_or_else(|| js_err("浏览器窗口不可用"))?;
        if !canvas.is_connected() {
            return Err(js_err("画布未挂载到文档"));
        }
        let slot = allocate_slot().ok_or_else(|| js_err("并发渲染画布数量已达上限"))?;
        let id = NEXT_ID.with(|next| {
            let v = next.get();
            next.set(v.wrapping_add(1));
            v
        });
        let original_id = canvas.id();
        canvas.set_id(&format!("digitaltwin-twin-{id}"));
        let now = Date::now();
        let state = Rc::new(RefCell::new(TwinSurfaceState::new(
            decoded.document,
            blobs.charts,
            blobs.controls,
            now,
        )));
        {
            let mut state_ref = state.borrow_mut();
            state_ref.media = blobs.media;
            state_ref.kits = blobs.kits;
            state_ref.hydrate_kits_and_embedded_solvers(true);
        }
        let window_entity = Rc::new(Cell::new(None));
        let cancelled = Rc::new(Cell::new(false));
        let lua_runtime: SharedLuaRuntime = Rc::new(RefCell::new(None));
        #[cfg(feature = "publish-realtime")]
        let realtime_state: SharedRealtimeState =
            Rc::new(RefCell::new(RealtimeTelemetryState::default()));

        let instance = Self {
            id,
            slot,
            state: Rc::clone(&state),
            lua_runtime: Rc::clone(&lua_runtime),
            canvas,
            original_id,
            window_entity: Rc::clone(&window_entity),
            pending_uploads: RefCell::new(BinaryUploadStaging::default()),
            #[cfg(feature = "publish-realtime")]
            realtime_state: Rc::clone(&realtime_state),
        };

        PENDING_CREATES.with_borrow_mut(|pending| {
            pending.push(PendingCreate {
                id,
                canvas: instance.canvas.clone(),
                cancelled: Rc::clone(&cancelled),
            });
        });

        let is_mobile_browser = detect_mobile_browser();
        OPS.with_borrow_mut(|ops| {
            ops.push(CanvasOp::Open {
                id,
                slot,
                canvas: instance.canvas.clone(),
                state,
                lua_runtime,
                #[cfg(feature = "publish-realtime")]
                realtime_state,
                on_event,
                window_out: window_entity,
                cancelled: Rc::clone(&cancelled),
                is_mobile_browser,
            });
        });

        start_app(&instance.canvas.id())?;

        loop {
            if cancelled.get() {
                return Err(js_err("渲染画布初始化已取消"));
            }
            if !instance.canvas.is_connected() {
                return Err(js_err("画布已从文档移除，渲染初始化已取消"));
            }
            if instance
                .window_entity
                .get()
                .is_some_and(|entity| READY.with_borrow(|ready| ready.contains(&entity)))
            {
                PENDING_CREATES.with_borrow_mut(|pending| {
                    pending.retain(|entry| entry.id != instance.id);
                });
                instance.canvas.set_tab_index(-1);
                return Ok(instance);
            }
            if Date::now() - now > STARTUP_TIMEOUT_MS {
                return Err(js_err("渲染画布初始化超时"));
            }
            let next = Promise::new(&mut |resolve, reject| {
                if let Err(reason) = window.request_animation_frame(&resolve) {
                    let _ = reject.call1(&JsValue::UNDEFINED, &reason);
                }
            });
            JsFuture::from(next).await?;
        }
    }

    /// Replaces the current canvas document from a `DTCD` FlatBuffers snapshot.
    ///
    /// # Errors
    /// Returns an error if verification or decoding fails.
    pub fn update_document(&self, snapshot: &[u8]) -> Result<(), JsValue> {
        let decoded =
            decode_canvas_document_borrowed(snapshot).map_err(|e| js_err(e.to_string()))?;
        let blobs = decode_blobs(
            &decoded.chart_blobs,
            &decoded.control_blobs,
            &decoded.media_blobs,
            &decoded.kit_blobs,
        )?;
        self.state.borrow_mut().update_document(
            decoded.document,
            blobs.charts,
            blobs.controls,
            blobs.media,
            blobs.kits,
        );
        mark_activity();
        Ok(())
    }

    /// Restarts one chart without changing its data or configuration.
    pub fn reload_chart(&self, id: &str) -> bool {
        let reloaded = self.state.borrow_mut().reload_chart(id);
        if reloaded {
            mark_activity();
        }
        reloaded
    }

    /// Updates one runtime kit widget from a verified `DTKT` snapshot.
    ///
    /// # Errors
    /// Returns an error for an invalid snapshot or a layer absent from the current document.
    pub fn update_kit(&self, id: &str, snapshot: &[u8]) -> Result<(), JsValue> {
        let kit = decode_kit(snapshot).map_err(js_err)?;
        if !self.state.borrow_mut().update_kit(id, kit) {
            return Err(js_err("套件不存在"));
        }
        mark_activity();
        Ok(())
    }

    /// Updates one runtime control from a verified `DTCT` snapshot.
    ///
    /// # Errors
    /// Returns an error for an invalid snapshot or a control absent from the current document.
    pub fn update_control(&self, id: &str, snapshot: &[u8]) -> Result<(), JsValue> {
        let control = decode_control(snapshot).map_err(js_err)?;
        let mut state = self.state.borrow_mut();
        let target = state
            .controls
            .get_mut(id)
            .ok_or_else(|| js_err("控件不存在"))?;
        *target = control;
        state.dirty_draw = true;
        drop(state);
        mark_activity();
        Ok(())
    }

    /// Pushes live decoder state for one media layer from a verified `DTMR` snapshot.
    ///
    /// # Errors
    /// Returns an error for an invalid snapshot or a layer without media state.
    pub fn update_media_runtime(&self, id: &str, snapshot: &[u8]) -> Result<(), JsValue> {
        let runtime = decode_media_runtime(snapshot).map_err(js_err)?;
        self.state.borrow_mut().update_media_runtime(id, runtime);
        mark_activity();
        Ok(())
    }

    /// Registers a browser-decoded RGBA image under `key` for background or media widgets.
    ///
    /// # Errors
    /// Returns an error if `key` is empty, `width` or `height` is zero, or the RGBA byte length
    /// does not match `width * height * 4`.
    pub fn register_image(
        &self,
        key: &str,
        rgba: Vec<u8>,
        width: u32,
        height: u32,
    ) -> Result<(), JsValue> {
        let mut state = self.state.borrow_mut();
        register_cpu_image_upload(
            self.slot,
            key.to_owned(),
            width,
            height,
            rgba,
            &mut state.pending_images,
        )
        .map_err(js_err)?;
        state.dirty_draw = true;
        drop(state);
        mark_activity();
        Ok(())
    }

    /// Enqueues a zero-copy GPU upload from a decoded `HTMLVideoElement` frame via
    /// `wgpu::Queue::copy_external_image_to_texture`.
    ///
    /// # Errors
    /// Returns an error if `key` is empty, the video has no current frame (`readyState < 2`),
    /// or its dimensions fall outside `1..=4096`.
    pub fn register_external_video(
        &self,
        key: &str,
        video: HtmlVideoElement,
        premultiplied_alpha: bool,
    ) -> Result<(), JsValue> {
        const MAX_EDGE: u32 = 4096;
        if key.trim().is_empty() {
            return Err(js_err("外部视频纹理 key 不能为空"));
        }
        if video.ready_state() < 2 {
            return Err(js_err("视频当前帧未就绪"));
        }
        let width = video.video_width();
        let height = video.video_height();
        if width == 0 || height == 0 || width > MAX_EDGE || height > MAX_EDGE {
            return Err(js_err("外部视频尺寸超出 1..=4096 限制"));
        }
        enqueue_external_upload(
            self.slot,
            key.to_owned(),
            ExternalImageUpload {
                source: wgpu::ExternalImageSource::HTMLVideoElement(video),
                width,
                height,
                premultiplied_alpha,
                flip_y: false,
            },
            &mut self.state.borrow_mut().pending_images,
        );
        mark_activity();
        Ok(())
    }

    /// Enqueues a zero-copy GPU upload directly from an `HTMLCanvasElement` (e.g. PDF page or
    /// filtered canvas) without CPU `getImageData` readback.
    ///
    /// # Errors
    /// Returns an error if `key` is empty or the canvas dimensions fall outside `1..=4096`.
    pub fn register_external_canvas(
        &self,
        key: &str,
        canvas: HtmlCanvasElement,
        premultiplied_alpha: bool,
    ) -> Result<(), JsValue> {
        const MAX_EDGE: u32 = 4096;
        if key.trim().is_empty() {
            return Err(js_err("外部画布纹理 key 不能为空"));
        }
        let width = canvas.width();
        let height = canvas.height();
        if width == 0 || height == 0 || width > MAX_EDGE || height > MAX_EDGE {
            return Err(js_err("外部画布尺寸超出 1..=4096 限制"));
        }
        enqueue_external_upload(
            self.slot,
            key.to_owned(),
            ExternalImageUpload {
                source: wgpu::ExternalImageSource::HTMLCanvasElement(canvas),
                width,
                height,
                premultiplied_alpha,
                flip_y: false,
            },
            &mut self.state.borrow_mut().pending_images,
        );
        mark_activity();
        Ok(())
    }

    /// Enqueues a zero-copy GPU upload from a decoded `ImageBitmap` and closes it after copy.
    ///
    /// # Errors
    /// Returns an error if `key` is empty or the bitmap dimensions fall outside `1..=4096`.
    pub fn register_external_bitmap(
        &self,
        key: &str,
        bitmap: ImageBitmap,
        premultiplied_alpha: bool,
    ) -> Result<(), JsValue> {
        const MAX_EDGE: u32 = 4096;
        let width = bitmap.width();
        let height = bitmap.height();
        if key.trim().is_empty()
            || width == 0
            || height == 0
            || width > MAX_EDGE
            || height > MAX_EDGE
        {
            bitmap.close();
            return Err(js_err("外部位图 key 无效或尺寸超出 1..=4096 限制"));
        }
        enqueue_external_upload(
            self.slot,
            key.to_owned(),
            ExternalImageUpload {
                source: wgpu::ExternalImageSource::ImageBitmap(bitmap),
                width,
                height,
                premultiplied_alpha,
                flip_y: false,
            },
            &mut self.state.borrow_mut().pending_images,
        );
        mark_activity();
        Ok(())
    }

    /// Forwards a pointer-down event in canvas-local CSS pixels.
    pub fn pointer_down(&self, x: f32, y: f32, button: u8, shift: bool, ctrl: bool, space: bool) {
        let [x, y] = self.surface_point(x, y);
        self.state
            .borrow_mut()
            .pointer_down(x, y, button, shift, ctrl, space);
        mark_activity();
    }

    /// Forwards a pointer-move event in canvas-local CSS pixels.
    pub fn pointer_move(&self, x: f32, y: f32, shift: bool, space: bool) {
        let [x, y] = self.surface_point(x, y);
        self.state.borrow_mut().pointer_move(x, y, shift, space);
        mark_activity();
    }

    /// Forwards relative pointer movement deltas (`movementX`, `movementY`) for pointer-locked mouse look.
    pub fn pointer_move_delta(&self, dx: f32, dy: f32) {
        self.state.borrow_mut().pointer_move_delta(dx, dy);
        mark_activity();
    }

    /// Forwards a pointer-up or cancel event.
    pub fn pointer_up(&self, x: f32, y: f32, commit: bool) {
        let [x, y] = self.surface_point(x, y);
        self.state.borrow_mut().pointer_up(x, y, commit);
        mark_activity();
    }

    /// Notifies that the pointer left the canvas element.
    pub fn pointer_leave(&self) {
        self.state.borrow_mut().pointer_leave();
        mark_activity();
    }

    /// Forwards a mouse wheel zoom or pan gesture.
    pub fn wheel(&self, x: f32, y: f32, dx: f32, dy: f32, ctrl: bool, shift: bool) {
        let [x, y] = self.surface_point(x, y);
        self.state.borrow_mut().wheel(x, y, dx, dy, ctrl, shift);
        mark_activity();
    }

    /// Sets explicit zoom mode (`fit` or percentage).
    pub fn set_zoom(&self, fit: bool, percent: f32) {
        self.state.borrow_mut().set_zoom(fit, percent);
        mark_activity();
    }

    /// Recenters the artboard pan offset.
    pub fn center_viewport(&self) {
        self.state.borrow_mut().center_viewport();
        mark_activity();
    }

    /// Sets the active 3D transform gizmo mode (`0=Orbit, 1=Translate, 2=Rotate, 3=Scale`).
    pub fn set_gizmo_mode(&self, mode: u8) {
        if self
            .state
            .borrow_mut()
            .set_gizmo_mode(GizmoMode::from_u8(mode))
        {
            mark_activity();
        }
    }

    /// Sets the active 3D transform gizmo coordinate space (`false=Global, true=Local`).
    pub fn set_gizmo_space(&self, local: bool) {
        if self.state.borrow_mut().set_gizmo_space(if local {
            GizmoSpace::Local
        } else {
            GizmoSpace::Global
        }) {
            mark_activity();
        }
    }

    /// Enables or disables 3D gizmo grid/angle snapping.
    pub fn set_gizmo_snap(&self, enabled: bool) {
        if self.state.borrow_mut().set_gizmo_snap(enabled) {
            mark_activity();
        }
    }

    /// Updates 2D board smart guide visibility and custom ruler guide coordinates (board px).
    pub fn set_2d_guides(&self, visible: bool, vertical: &[f32], horizontal: &[f32]) {
        if self
            .state
            .borrow_mut()
            .set_2d_guides(visible, vertical, horizontal)
        {
            mark_activity();
        }
    }

    /// Frames the currently selected 3D model(s) in the 3D viewport camera.
    pub fn frame_selected(&self) {
        self.state.borrow_mut().frame_selected();
        mark_activity();
    }

    /// Snaps the 3D camera to a standard orientation preset (`0=Persp, 1=+X, 2=-X, 3=+Y, 4=-Y, 5=+Z, 6=-Z`).
    pub fn set_camera_view(&self, preset: u8) {
        self.state
            .borrow_mut()
            .set_camera_view(CameraViewPreset::from_u8(preset));
        mark_activity();
    }

    /// Starts a board carousel transition from a `DTCD` FlatBuffers snapshot.
    ///
    /// # Errors
    /// Returns an error if the previous board payload cannot be decoded.
    pub fn trigger_board_transition(
        &self,
        prev_snapshot: &[u8],
        animation: u8,
        duration_sec: f32,
    ) -> Result<(), JsValue> {
        let prev =
            decode_canvas_document_borrowed(prev_snapshot).map_err(|e| js_err(e.to_string()))?;
        let prev_blobs = decode_blobs(
            &prev.chart_blobs,
            &prev.control_blobs,
            &prev.media_blobs,
            &prev.kit_blobs,
        )?;
        let anim = match animation {
            1 => CarouselAnimation::Fade,
            2 => CarouselAnimation::SlideX,
            3 => CarouselAnimation::SlideY,
            _ => CarouselAnimation::None,
        };
        self.state.borrow_mut().trigger_transition(
            prev.document.active_board,
            prev_blobs.charts,
            prev_blobs.controls,
            prev_blobs.kits,
            anim,
            duration_sec,
        );
        mark_activity();
        Ok(())
    }

    /// Forwards a browser `keydown` (`KeyboardEvent.code`) to the surface input state.
    pub fn key_down(&self, code: &str, ctrl: bool, shift: bool, alt: bool) {
        self.state.borrow_mut().key_down(code, ctrl, shift, alt);
        mark_activity();
    }

    /// Forwards a browser `keyup` (`KeyboardEvent.code`) to the surface input state.
    pub fn key_up(&self, code: &str) {
        self.state.borrow_mut().key_up(code);
        mark_activity();
    }

    /// Updates browser pointer-lock state on the surface.
    pub fn set_pointer_lock(&self, locked: bool) {
        self.state.borrow_mut().set_pointer_lock(locked);
    }

    /// Sets the measured client GPU capability score (`0..=100`) from `gpuCapabilities.ts` (`DEF-TWIN-20`).
    pub fn set_gpu_score(&self, score: u32) {
        let clamped = score.min(100);
        let mut state = self.state.borrow_mut();
        if state.gpu_score_override != Some(clamped) {
            state.gpu_score_override = Some(clamped);
            drop(state);
            mark_activity();
        }
    }

    /// Registers a binary asset payload (`.glb`, `.hdr`, `.3dl`, `.cube`, etc.) under `key`.
    ///
    /// # Errors
    /// Returns an error if `key` is empty or `bytes` exceeds the 128 MiB cap.
    pub fn register_binary_asset(
        &self,
        key: &str,
        mime: &str,
        bytes: Vec<u8>,
    ) -> Result<(), JsValue> {
        if key.trim().is_empty() {
            return Err(js_err("资源 key 不能为空"));
        }
        if bytes.len() > MAX_BINARY_ASSET_BYTES {
            return Err(js_err("二进制资源大小超过 128 MiB 上限"));
        }
        self.state
            .borrow_mut()
            .queue_binary_asset(key.to_owned(), mime.to_owned(), bytes);
        mark_activity();
        Ok(())
    }

    /// Pre-allocates a staged WASM buffer for streaming a binary asset directly from JS chunks,
    /// avoiding holding a second full copy in the JS heap alongside WASM linear memory.
    ///
    /// # Errors
    /// Returns an error if `key` is empty, `expected_bytes` exceeds 128 MiB, or too many uploads are in flight.
    pub fn begin_binary_asset_upload(
        &self,
        key: &str,
        mime: &str,
        expected_bytes: u32,
    ) -> Result<u32, JsValue> {
        self.pending_uploads
            .borrow_mut()
            .begin(key, mime, expected_bytes)
            .map_err(js_err)
    }

    /// Copies a streamed JS `Uint8Array` chunk directly into the pre-allocated WASM staging
    /// buffer without intermediate `wasm-bindgen` heap allocation or double-copying.
    ///
    /// # Errors
    /// Returns an error if `upload_id` is unknown or the accumulated payload exceeds 128 MiB.
    pub fn append_binary_asset_chunk(
        &self,
        upload_id: u32,
        chunk: &Uint8Array,
    ) -> Result<(), JsValue> {
        let chunk_len = chunk.length() as usize;
        self.pending_uploads
            .borrow_mut()
            .append_with(upload_id, chunk_len, |dst| chunk.copy_to(dst))
            .map_err(js_err)
    }

    /// Finalizes a streamed binary asset upload, normalizing any `obj3` header in place and
    /// moving the staged `Vec<u8>` directly into the surface queue without cloning.
    ///
    /// # Errors
    /// Returns an error if `upload_id` is unknown.
    pub fn commit_binary_asset_upload(
        &self,
        upload_id: u32,
        mime_override: Option<String>,
    ) -> Result<(), JsValue> {
        let committed = self
            .pending_uploads
            .borrow_mut()
            .commit(upload_id, mime_override)
            .map_err(js_err)?;
        self.state
            .borrow_mut()
            .queue_binary_asset(committed.key, committed.mime, committed.bytes);
        mark_activity();
        Ok(())
    }

    /// Aborts an in-flight streamed binary asset upload and immediately frees its WASM buffer.
    pub fn abort_binary_asset_upload(&self, upload_id: u32) {
        self.pending_uploads.borrow_mut().abort(upload_id);
    }

    /// Activates the specified camera ID from the active 3D scene's camera list.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the camera ID does not exist.
    pub fn set_active_camera(&self, camera_id: &str) -> Result<(), JsValue> {
        self.state
            .borrow_mut()
            .set_active_camera(camera_id)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Flies the target camera (or active camera when `camera_id` is empty) to `preset_id`.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the camera/preset is missing.
    pub fn fly_to_camera_preset(
        &self,
        camera_id: &str,
        preset_id: &str,
        duration_sec: f32,
    ) -> Result<(), JsValue> {
        let dur = (duration_sec.is_finite() && duration_sec >= 0.0).then_some(duration_sec);
        self.state
            .borrow_mut()
            .fly_to_camera_preset(camera_id, preset_id, dur)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Flies the target camera to `preset_id` with explicit easing (`"none" | "easeIn" | "easeOut" | "easeInOut"`).
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the camera/preset is missing.
    pub fn fly_to_camera_preset_eased(
        &self,
        camera_id: &str,
        preset_id: &str,
        duration_sec: f32,
        easing: &str,
    ) -> Result<(), JsValue> {
        let dur = (duration_sec.is_finite() && duration_sec >= 0.0).then_some(duration_sec);
        let parsed = digitaltwin_scene::FlyToEasing::from_str_opt(Some(easing));
        self.state
            .borrow_mut()
            .fly_to_camera_preset_eased(camera_id, preset_id, dur, parsed)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Starts or restarts spline walk patrol on `camera_id` (or the active camera when empty).
    #[wasm_bindgen(js_name = startWalkPatrol)]
    pub fn start_walk_patrol(&self, camera_id: &str, loop_patrol: bool) {
        self.state
            .borrow_mut()
            .start_walk_patrol(camera_id, loop_patrol);
        mark_activity();
    }

    /// Synchronizes an external CesiumJS camera pose into the active 3D scene camera.
    pub fn set_cesium_camera_pose(
        &self,
        pos_x: f32,
        pos_y: f32,
        pos_z: f32,
        target_x: f32,
        target_y: f32,
        target_z: f32,
    ) {
        self.state
            .borrow_mut()
            .set_cesium_camera_pose([pos_x, pos_y, pos_z], [target_x, target_y, target_z]);
        mark_activity();
    }

    /// Imperatively highlights/selects one or more 3D nodes in-place without rebuilding the scene.
    /// Pass an empty string for `node_ids_csv` to clear selection.
    pub fn select_3d_nodes(&self, slot_id: &str, node_ids_csv: &str) {
        let ids: Vec<String> = node_ids_csv
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        self.state.borrow_mut().set_selected_3d_nodes(slot_id, &ids);
        mark_activity();
    }

    /// Applies O(K) high-frequency partial updates (`position`, `rotation_deg`, `scale`, `visible`,
    /// `opacity`) to existing 3D nodes without re-serializing or re-fingerprinting the full `DTCD` scene.
    ///
    /// `values` uses a stride of 10 `f32` per node: `[px, py, pz, rx, ry, rz, sx, sy, sz, opacity]`.
    ///
    /// # Errors
    /// Returns an error when array lengths mismatch or the target 3D scene slot cannot be resolved.
    pub fn patch_3d_nodes(
        &self,
        slot_id: &str,
        node_ids: Vec<String>,
        flags: &[u32],
        values: &[f32],
    ) -> Result<u32, JsValue> {
        if flags.len() != node_ids.len() {
            return Err(js_err(format!(
                "patch_3d_nodes length mismatch: node_ids={} flags={}",
                node_ids.len(),
                flags.len()
            )));
        }
        let expected_values = node_ids.len().saturating_mul(10);
        if values.len() != expected_values {
            return Err(js_err(format!(
                "patch_3d_nodes values length mismatch: expected {} got {}",
                expected_values,
                values.len()
            )));
        }
        let mut patches = Vec::with_capacity(node_ids.len());
        let mask = NODE_PATCH_POSITION
            | NODE_PATCH_ROTATION_DEG
            | NODE_PATCH_SCALE
            | NODE_PATCH_VISIBLE
            | NODE_PATCH_OPACITY;
        for ((idx, node_id), &raw_flag) in node_ids.into_iter().enumerate().zip(flags.iter()) {
            let base = idx * 10;
            patches.push(NodeLivePatch {
                node_id,
                flags: raw_flag & mask,
                position: [values[base], values[base + 1], values[base + 2]],
                rotation_deg: [values[base + 3], values[base + 4], values[base + 5]],
                scale: [values[base + 6], values[base + 7], values[base + 8]],
                visible: (raw_flag & NODE_PATCH_VISIBLE_VALUE) != 0,
                opacity: values[base + 9],
            });
        }
        self.state
            .borrow_mut()
            .patch_3d_nodes(slot_id, &patches)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Connects the publish-only WASM realtime transport (`web-transport-wasm` with 300ms
    /// automatic fallback to `tokio-tungstenite-wasm` Binary WebSocket `dtdf.v2`).
    ///
    /// `config_json` expects a JSON object:
    /// `{ "wsUrl": string, "wtUrl"?: string, "certSha256Hex"?: string, "slug": string,
    ///    "revision"?: string, "guestToken"?: string, "boardId"?: string,
    ///    "sourceIds"?: string[], "params"?: [string, string][], "remoteRoomId"?: string }`.
    ///
    /// # Errors
    /// Returns an error if `config_json` is invalid or `wsUrl`/`slug` is empty.
    #[cfg(feature = "publish-realtime")]
    pub fn connect_realtime(
        &self,
        config_json: &str,
        on_frame: Option<Function>,
        on_status: Option<Function>,
    ) -> Result<(), JsValue> {
        let parsed: serde_json::Value = serde_json::from_str(config_json)
            .map_err(|err| js_err(format!("invalid realtime config JSON: {err}")))?;
        let obj = parsed
            .as_object()
            .ok_or_else(|| js_err("realtime config must be a JSON object"))?;
        let str_opt = |key: &str| -> Option<String> {
            obj.get(key)
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        };
        let ws_url = str_opt("wsUrl").ok_or_else(|| js_err("wsUrl must be non-empty"))?;
        let slug = str_opt("slug").ok_or_else(|| js_err("slug must be non-empty"))?;
        let source_ids: Vec<String> = obj
            .get("sourceIds")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let params: Vec<(String, String)> = obj
            .get("params")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let pair = item.as_array()?;
                        let k = pair.first()?.as_str()?.trim();
                        let v = match pair.get(1) {
                            Some(serde_json::Value::String(s)) => s.clone(),
                            Some(serde_json::Value::Null) | None => String::new(),
                            Some(other) => other.to_string(),
                        };
                        (!k.is_empty()).then(|| (k.to_owned(), v))
                    })
                    .collect()
            })
            .unwrap_or_default();

        spawn_wasm_realtime(
            Rc::clone(&self.state),
            Rc::clone(&self.realtime_state),
            ConnectRealtimeArgs {
                ws_url,
                wt_url: str_opt("wtUrl"),
                cert_sha256_hex: str_opt("certSha256Hex"),
                slug,
                revision: str_opt("revision"),
                guest_token: str_opt("guestToken"),
                board_id: str_opt("boardId"),
                source_ids,
                params,
                remote_room_id: str_opt("remoteRoomId"),
                on_frame,
                on_status,
            },
        );
        Ok(())
    }

    /// Sends a dynamic `RealtimeSubscribe` update over the active publish-only WASM transport.
    ///
    /// # Errors
    /// Returns an error if `subscribe_json` is invalid or encoding fails.
    #[cfg(feature = "publish-realtime")]
    pub fn send_realtime_subscribe(&self, subscribe_json: &str) -> Result<(), JsValue> {
        let parsed: serde_json::Value = serde_json::from_str(subscribe_json)
            .map_err(|err| js_err(format!("invalid subscribe JSON: {err}")))?;
        let obj = parsed
            .as_object()
            .ok_or_else(|| js_err("subscribe payload must be a JSON object"))?;
        let board_id = obj
            .get("boardId")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        let source_ids = obj
            .get("sourceIds")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            });
        let params = obj
            .get("params")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let pair = item.as_array()?;
                        let k = pair.first()?.as_str()?.trim();
                        let v = match pair.get(1) {
                            Some(serde_json::Value::String(s)) => s.clone(),
                            Some(serde_json::Value::Null) | None => String::new(),
                            Some(other) => other.to_string(),
                        };
                        (!k.is_empty()).then(|| (k.to_owned(), v))
                    })
                    .collect()
            });
        let remote_room_id = obj
            .get("remoteRoomId")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        self.realtime_state
            .borrow_mut()
            .enqueue_subscribe(board_id, source_ids, params, remote_room_id)
            .map_err(js_err)
    }

    /// Sends a `ControlActionRequest` (`"refresh"` / `"writeback"`) over the active publish-only
    /// WASM transport.
    ///
    /// # Errors
    /// Returns an error if `request_id` or `action` is empty or encoding fails.
    #[cfg(feature = "publish-realtime")]
    pub fn send_realtime_control_action(
        &self,
        request_id: &str,
        action: &str,
        source_id: Option<String>,
        target_id: Option<String>,
        payload_json: Option<String>,
    ) -> Result<(), JsValue> {
        if request_id.trim().is_empty() || action.trim().is_empty() {
            return Err(js_err("request_id and action must be non-empty"));
        }
        self.realtime_state
            .borrow_mut()
            .enqueue_control_action(
                request_id.trim(),
                action.trim(),
                source_id.as_deref(),
                target_id.as_deref(),
                payload_json.as_deref(),
            )
            .map_err(js_err)
    }

    /// Sends a `RemoteRoomFrame` over the active publish-only WASM transport.
    ///
    /// # Errors
    /// Returns an error if `room_id` or `role` is empty or encoding fails.
    #[cfg(feature = "publish-realtime")]
    pub fn send_realtime_remote_room(
        &self,
        room_id: &str,
        role: &str,
        payload_json: &str,
    ) -> Result<(), JsValue> {
        if room_id.trim().is_empty() || role.trim().is_empty() {
            return Err(js_err("room_id and role must be non-empty"));
        }
        self.realtime_state
            .borrow_mut()
            .enqueue_remote_room(room_id.trim(), role.trim(), payload_json)
            .map_err(js_err)
    }

    /// Cancels any active publish-only WASM realtime connection owned by this canvas.
    #[cfg(feature = "publish-realtime")]
    pub fn disconnect_realtime(&self) {
        self.realtime_state.borrow_mut().cancel_connection();
    }

    /// Returns `[symbol_nodes, telemetry_frames_applied, telemetry_poses_applied, telemetry_datagrams_rx]`
    /// for publish-page diagnostics and end-to-end verification.
    #[cfg(feature = "publish-realtime")]
    #[must_use]
    pub fn realtime_stats(&self) -> Vec<u32> {
        self.realtime_state.borrow().stats_snapshot()
    }

    /// Sets the Lua telemetry coalescing flush rate in Hz (clamped to `1.0..=10.0`, default `5.0`).
    #[cfg(feature = "publish-realtime")]
    pub fn set_realtime_lua_hz(&self, hz: f64) {
        self.realtime_state.borrow_mut().set_lua_flush_hz(hz);
    }

    /// Registers `u64 -> (slot_id, symbol)` entries from a `DTDF v2` `SymbolDictionaryFrame`
    /// so subsequent [`Self::apply_realtime_telemetry`] frames require zero string allocations.
    ///
    /// # Errors
    /// Returns an error if `dtdf_bytes` is not a valid `DTDF v2` `SymbolDictionaryFrame`.
    #[cfg(feature = "publish-realtime")]
    pub fn register_realtime_symbols(&self, dtdf_bytes: &[u8]) -> Result<u32, JsValue> {
        self.realtime_state
            .borrow_mut()
            .register_symbols_from_dtdf(dtdf_bytes)
            .map_err(js_err)
    }

    /// Zero-copy fast lane applying a `DTDF v2` `TwinTelemetryFrame` directly to
    /// `TwinSurfaceState::patch_3d_nodes` / `switch_node_state` and coalescing metric samples for
    /// 1–10Hz Lua 5.4 dispatch without allocating JS objects or rebuilding `DTCD`.
    ///
    /// # Errors
    /// Returns an error if `dtdf_bytes` is not a valid `DTDF v2` `TwinTelemetryFrame`.
    #[cfg(feature = "publish-realtime")]
    pub fn apply_realtime_telemetry(&self, dtdf_bytes: &[u8]) -> Result<u32, JsValue> {
        let mut state = self.state.borrow_mut();
        self.realtime_state
            .borrow_mut()
            .apply_telemetry_frame(&mut state, dtdf_bytes)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Imperatively selects a 3D marker item and emits `MarkerSelected`/`MarkerDeselected` `DTEV` events.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the marker cannot be resolved.
    pub fn select_marker(&self, slot_id: &str, marker_id: &str) -> Result<(), JsValue> {
        self.state
            .borrow_mut()
            .select_marker(slot_id, marker_id)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Imperatively deselects a 3D marker item (or all markers when `marker_id` is empty).
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the specified marker cannot be resolved.
    pub fn deselect_marker(&self, slot_id: &str, marker_id: &str) -> Result<(), JsValue> {
        self.state
            .borrow_mut()
            .deselect_marker(slot_id, marker_id)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Smoothly flies the active camera to focus on the specified 3D marker.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the marker cannot be resolved.
    pub fn focus_marker_view(
        &self,
        slot_id: &str,
        marker_id: &str,
        duration_sec: f32,
    ) -> Result<(), JsValue> {
        self.state
            .borrow_mut()
            .focus_marker_view(slot_id, marker_id, duration_sec)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Switches the active state of a 3D node or marker item (`node_id` or `"node_id::item_key"`).
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the node is not found.
    pub fn switch_node_state(
        &self,
        slot_id: &str,
        node_id: &str,
        state_name: &str,
    ) -> Result<(), JsValue> {
        self.state
            .borrow_mut()
            .switch_node_state(slot_id, node_id, state_name)
            .map_err(js_err)
            .inspect(|_| mark_activity())
    }

    /// Pick a board layer or nested 3D target without changing the current editor selection.
    pub fn pick_interaction_target(&self, x: f32, y: f32, layers_only: bool) -> Promise {
        let [x, y] = self.surface_point(x, y);
        let promise = Promise::new(&mut |resolve, _| {
            PENDING_PICKS.with_borrow_mut(|pending| {
                pending.push(PendingPick {
                    surface_id: self.id,
                    x,
                    y,
                    layers_only,
                    resolve,
                });
            });
        });
        mark_activity();
        promise
    }

    /// Ray-picks the nearest visible 3D material-capable node under viewport `(x, y)` CSS pixels.
    #[must_use]
    pub fn pick_3d_node_at(&self, x: f32, y: f32, include_non_selectable: bool) -> Option<String> {
        let [x, y] = self.surface_point(x, y);
        self.state
            .borrow()
            .pick_3d_node_at(x, y, include_non_selectable)
    }

    /// Ray-picks the exact 3D terrain mesh surface point `[x, y, z]` under viewport `(x, y)` CSS pixels.
    #[must_use]
    pub fn pick_3d_terrain_point(&self, x: f32, y: f32, include_holes: bool) -> Option<Vec<f32>> {
        let [x, y] = self.surface_point(x, y);
        self.state
            .borrow()
            .pick_3d_terrain_point(x, y, include_holes)
            .map(|p| vec![p[0], p[1], p[2]])
    }

    /// Batch-samples exact 3D terrain surface Y elevations for `[x0, z0, x1, z1, ...]` world pairs.
    #[must_use]
    pub fn sample_3d_terrain_heights(&self, xz_pairs: &[f32], include_holes: bool) -> Vec<f32> {
        self.state
            .borrow()
            .sample_3d_terrain_heights(xz_pairs, include_holes)
    }

    /// Batch-projects `[x0, z0, x1, z1, ...]` world pairs onto active 3D terrains with outward
    /// surface-normal bias (`P + n * normal_bias`), returning 4 floats `[px, py, pz, ground_y]` per pair.
    #[must_use]
    pub fn sample_3d_terrain_surface_points(
        &self,
        xz_pairs: &[f32],
        normal_bias: f32,
        include_holes: bool,
    ) -> Vec<f32> {
        self.state
            .borrow()
            .sample_3d_terrain_surface_points(xz_pairs, normal_bias, include_holes)
    }

    /// Current synced terrain heightfield collider revision for the active surface slot.
    #[must_use]
    pub fn terrain_collider_revision(&self) -> u32 {
        let rev = self.state.borrow().terrain_collider_revision & u64::from(u32::MAX);
        u32::try_from(rev).unwrap_or(0)
    }

    /// Returns decode state code for `key`: `0` unknown, `1` loading/pending, `2` loaded, `3` failed.
    #[must_use]
    pub fn binary_asset_decode_state(&self, key: &str) -> u8 {
        let state = self.state.borrow();
        if state.pending_binary_assets.contains_key(key) {
            return 1;
        }
        match state.asset_decode_states.get(key) {
            Some(digitaltwin_render::AssetDecodeState::Loading) => 1,
            Some(digitaltwin_render::AssetDecodeState::Loaded) => 2,
            Some(digitaltwin_render::AssetDecodeState::Failed) => 3,
            None => 0,
        }
    }

    /// Returns `[loading_including_pending, loaded, failed, total]` decode counts for this surface.
    #[must_use]
    pub fn asset_decode_stats(&self) -> Vec<u32> {
        let state = self.state.borrow();
        let pending = u32::try_from(state.pending_binary_assets.len()).unwrap_or(u32::MAX);
        let summary = state.asset_decode_summary;
        let loading = summary.loading.saturating_add(pending);
        let total = loading
            .saturating_add(summary.loaded)
            .saturating_add(summary.failed);
        vec![loading, summary.loaded, summary.failed, total]
    }

    /// Encodes the current 3D scene node snapshots for `slot_id` into a flat binary `DTLB` v1
    /// `TickBatch` buffer ready for zero-copy Transferable `ArrayBuffer` dispatch to a Wasmoon
    /// Web Worker.
    #[must_use]
    pub fn snapshot_lua_tick_batch(
        &self,
        slot_id: &str,
        tick_seq: u64,
        dt_sec: f32,
        elapsed_sec: f64,
    ) -> Vec<u8> {
        let nodes = extract_node_snapshots_for_slot(&self.state.borrow(), slot_id);
        encode_script_input(&ScriptInput::TickBatch(TickBatchSnapshot {
            tick_seq,
            dt_sec,
            elapsed_sec,
            nodes,
            telemetry: Vec::new(),
            events: Vec::new(),
        }))
    }

    /// Decodes a flat binary `DTLB` v1 `CommandBatch` produced by a Wasmoon Web Worker and applies
    /// all scene-mutating commands (`PatchNodes`, `SwitchNodeState`, `SelectNodes`, camera moves)
    /// directly onto the Bevy surface state through the O(K) zero-rebuild fast path.
    ///
    /// # Errors
    /// Returns an error if `bytes` is not a valid `DTLB` v1 command batch.
    pub fn apply_lua_command_batch(&self, bytes: &[u8]) -> Result<u32, JsValue> {
        let commands = decode_script_commands(bytes).map_err(|err| js_err(err.to_string()))?;
        let outcome = apply_script_commands_to_surface(&mut self.state.borrow_mut(), &commands);
        if outcome.patched_node_count > 0 || outcome.applied_command_count > 0 {
            mark_activity();
        }
        Ok(outcome
            .patched_node_count
            .saturating_add(outcome.applied_command_count))
    }

    /// Attaches a dedicated Wasmoon Lua 5.4 Web Worker directly to this canvas's decoupled
    /// [`ScriptRuntimeHandle`] so Bevy drains binary command batches non-blockingly each frame.
    ///
    /// # Errors
    /// Returns an error if binding worker listeners or sending the initial sandbox policy fails.
    pub fn attach_lua_worker(&self, worker: Worker) -> Result<(), JsValue> {
        let handle = ScriptRuntimeHandle::from_wasm_worker(worker, SandboxPolicy::default())
            .map_err(|err| js_err(err.to_string()))?;
        *self.lua_runtime.borrow_mut() = Some(handle);
        Ok(())
    }

    /// Detaches and cleanly terminates any Wasmoon Lua 5.4 Web Worker attached via
    /// [`TwinCanvas::attach_lua_worker`].
    pub fn detach_lua_worker(&self) {
        *self.lua_runtime.borrow_mut() = None;
    }

    /// Forwards a `DTLB` v1 binary [`ScriptInput`] buffer to the Worker attached via
    /// [`TwinCanvas::attach_lua_worker`].
    ///
    /// # Errors
    /// Returns an error if no Worker is attached, `bytes` is invalid `DTLB`, or posting fails.
    pub fn send_lua_input_batch(&self, bytes: &[u8]) -> Result<(), JsValue> {
        let input = decode_script_input(bytes).map_err(|err| js_err(err.to_string()))?;
        let runtime = self.lua_runtime.borrow();
        let Some(handle) = runtime.as_ref() else {
            return Err(js_err("no Lua 5.4 worker attached"));
        };
        handle
            .try_send(input)
            .map_err(|err| js_err(err.to_string()))
    }

    /// Extracts all Lua 5.4 scripts from the active 3D scene document and ships them to the
    /// Worker attached via [`TwinCanvas::attach_lua_worker`].
    ///
    /// # Errors
    /// Returns an error if no Worker is attached or posting fails.
    pub fn sync_lua_scripts_from_scene(&self, slot_id: &str) -> Result<u32, JsValue> {
        let scripts = extract_lua_scripts_from_state(&self.state.borrow(), slot_id);
        let count = u32::try_from(scripts.len()).unwrap_or(u32::MAX);
        let runtime = self.lua_runtime.borrow();
        let Some(handle) = runtime.as_ref() else {
            return Err(js_err("no Lua 5.4 worker attached"));
        };
        handle
            .try_send(ScriptInput::LoadScripts { scripts })
            .map_err(|err| js_err(err.to_string()))?;
        Ok(count)
    }

    /// Snapshots live 3D node transforms from `TwinSurfaceState` and dispatches a `TickBatch`
    /// zero-copy to the Worker attached via [`TwinCanvas::attach_lua_worker`].
    ///
    /// # Errors
    /// Returns an error if no Worker is attached or posting fails.
    pub fn dispatch_lua_tick_to_worker(
        &self,
        slot_id: &str,
        tick_seq: u64,
        dt_sec: f32,
        elapsed_sec: f64,
    ) -> Result<u32, JsValue> {
        let nodes = extract_node_snapshots_for_slot(&self.state.borrow(), slot_id);
        let count = u32::try_from(nodes.len()).unwrap_or(u32::MAX);
        let runtime = self.lua_runtime.borrow();
        let Some(handle) = runtime.as_ref() else {
            return Err(js_err("no Lua 5.4 worker attached"));
        };
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq,
                dt_sec,
                elapsed_sec,
                nodes,
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .map_err(|err| js_err(err.to_string()))?;
        Ok(count)
    }
}

fn allocate_slot() -> Option<usize> {
    SLOT_MASK.with(|mask| {
        let current = mask.get();
        for slot in 0..MAX_SLOTS {
            let bit = 1_u32 << slot;
            if current & bit == 0 {
                mask.set(current | bit);
                return Some(slot);
            }
        }
        None
    })
}

fn release_slot(slot: usize) {
    if slot < MAX_SLOTS {
        SLOT_MASK.with(|mask| mask.set(mask.get() & !(1_u32 << slot)));
    }
}

fn decode_blobs(
    chart_blobs: &[(&str, &[u8])],
    control_blobs: &[(&str, &[u8])],
    media_blobs: &[(&str, &[u8])],
    kit_blobs: &[(&str, &[u8])],
) -> Result<Blobs, JsValue> {
    let mut charts = FxHashMap::with_capacity_and_hasher(chart_blobs.len(), FxBuildHasher);
    for &(key, bytes) in chart_blobs {
        charts.insert(key.to_owned(), decode_chart(bytes).map_err(js_err)?);
    }
    let mut controls = FxHashMap::with_capacity_and_hasher(control_blobs.len(), FxBuildHasher);
    for &(key, bytes) in control_blobs {
        controls.insert(key.to_owned(), decode_control(bytes).map_err(js_err)?);
    }
    let mut media = FxHashMap::with_capacity_and_hasher(media_blobs.len(), FxBuildHasher);
    for &(key, bytes) in media_blobs {
        media.insert(key.to_owned(), decode_media(bytes).map_err(js_err)?);
    }
    let mut kits = FxHashMap::with_capacity_and_hasher(kit_blobs.len(), FxBuildHasher);
    for &(key, bytes) in kit_blobs {
        kits.insert(key.to_owned(), decode_kit(bytes).map_err(js_err)?);
    }
    Ok(Blobs {
        charts,
        controls,
        media,
        kits,
    })
}

/// Decoded per-layer blobs extracted from a `DTCD` document snapshot.
struct Blobs {
    charts: FxHashMap<String, Chart>,
    controls: FxHashMap<String, Control>,
    media: FxHashMap<String, Media>,
    kits: FxHashMap<String, KitVisual>,
}

fn js_err(message: impl AsRef<str>) -> JsValue {
    JsValue::from_str(message.as_ref())
}

fn start_app(first_canvas_id: &str) -> Result<(), JsValue> {
    if STARTED.with(Cell::get) {
        return Ok(());
    }
    let mut app = App::new();
    let mem_dir = Dir::default();
    let mem_dir_reader = mem_dir.clone();
    app.register_asset_source(
        "mem",
        AssetSourceBuilder::new(move || {
            Box::new(MemoryAssetReader {
                root: mem_dir_reader.clone(),
            })
        }),
    );
    app.insert_resource(MemoryAssetDir(mem_dir));
    let mut plugins = DefaultPlugins
        .set(AssetPlugin {
            meta_check: AssetMetaCheck::Never,
            ..default()
        })
        .set(WindowPlugin {
            primary_window: Some(surface_window(format!("#{first_canvas_id}"))),
            exit_condition: ExitCondition::DontExit,
            ..default()
        });
    if LOG_INITIALIZED.with(|init| init.replace(true)) {
        plugins = plugins.disable::<LogPlugin>();
    }
    app.add_plugins(plugins);
    app.insert_resource(GlobalAmbientLight {
        color: Color::srgb(0.75, 0.85, 1.0),
        brightness: 220.0,
        ..default()
    });
    app.insert_resource(EguiGlobalSettings {
        auto_create_primary_context: false,
        enable_cursor_icon_updates: false,
        enable_ime: false,
        ..default()
    });
    app.add_plugins(FrameTimeDiagnosticsPlugin::default());
    app.add_plugins(EguiPlugin::default());
    app.add_plugins((ChartCompositingPlugin, ChartExportPlugin));
    app.add_plugins(PostFxPlugin);
    app.add_plugins(EnvAtmospherePlugin);
    app.add_plugins(ExternalTextureCopyPlugin);
    app.add_plugins(TwinScene3dPlugin);
    app.insert_resource(WinitSettings {
        focused_mode: UpdateMode::Continuous,
        unfocused_mode: UpdateMode::Continuous,
    });
    // `TwinScene3dPlugin` explicitly registers all glTF/animation/transform reflect types
    // required by `WorldAssetSpawner` without `bevy/reflect_auto_register`.
    app.world_mut().insert_non_send(Surfaces::default());
    app.world_mut().insert_non_send(SyncedRevisions::default());
    app.add_systems(First, sync_surfaces);
    app.add_systems(
        Update,
        (
            sync_3d_scenes
                .before(
                    digitaltwin_render::plotting::markers::step_marker_animations_and_billboards,
                )
                .before(digitaltwin_render::models::poll_pending_instanced_meshes)
                .before(digitaltwin_render::gis::update_monomer_overlays),
            paint_2d_overlays
                .after(sync_3d_scenes)
                .after(digitaltwin_render::fx::path_anim::step_path_animations)
                .after(digitaltwin_render::models::poll_pending_instanced_meshes)
                .after(digitaltwin_render::gis::update_tiles3d_lod_and_lighting)
                .after(digitaltwin_render::plotting::markers::step_marker_auto_select)
                .after(digitaltwin_render::plotting::triggers::step_plotting_triggers)
                .after(digitaltwin_render::plotting::flush_pending_plotting_diagnostics),
            update_adaptive_frame_pacing.after(paint_2d_overlays),
        ),
    );
    app.add_systems(
        PostUpdate,
        sync_post_update_terrain_colliders
            .after(digitaltwin_render::materials::terrain::resolve_pending_terrain_heightmaps),
    );
    app.add_systems(
        PostUpdate,
        resolve_interaction_picks
            .after(TransformSystems::Propagate)
            .after(sync_post_update_terrain_colliders),
    );
    app.sub_app_mut(RenderApp)
        .add_systems(Render, ready_surfaces.after(prepare_windows));
    if let Some(proxy) = app.world().get_resource::<EventLoopProxyWrapper>() {
        WAKE_PROXY.with_borrow_mut(|slot| *slot = Some((**proxy).clone()));
    }
    LAST_ACTIVITY_MS.with(|ts| ts.set(Date::now()));
    app.world_mut()
        .run_system_once(sync_surfaces)
        .map_err(|err| js_err(err.to_string()))?;
    STARTED.with(|started| started.set(true));
    app.run();
    Ok(())
}

fn surface_window(selector: String) -> Window {
    let webgl2 = cfg!(all(feature = "webgl2", not(feature = "webgpu")));
    Window {
        title: "数字孪生画布".into(),
        canvas: Some(selector),
        fit_canvas_to_parent: true,
        prevent_default_event_handling: false,
        focused: false,
        transparent: !webgl2,
        composite_alpha_mode: if webgl2 {
            CompositeAlphaMode::Opaque
        } else {
            CompositeAlphaMode::PreMultiplied
        },
        ..default()
    }
}

#[derive(SystemParam)]
struct SyncSurfacesParams<'w, 's> {
    commands: Commands<'w, 's>,
    surfaces: NonSendMut<'w, Surfaces>,
    revisions: NonSendMut<'w, SyncedRevisions>,
    clock: ResMut<'w, SceneRuntimeClock>,
    visual_registry: ResMut<'w, NodeVisualRegistry>,
    binary_hub: Option<ResMut<'w, BinaryAssetHub>>,
    ao_registry: Option<ResMut<'w, AoRegionRegistry>>,
    shading_state: Option<ResMut<'w, SlotViewportShading>>,
    gis_labels: Option<ResMut<'w, GisVectorLabelRegistry>>,
    primary: Query<'w, 's, (Entity, &'static Window), With<PrimaryWindow>>,
    existing_3d: Query<'w, 's, (Entity, &'static TwinSceneEntity)>,
    light3d_backdrops: Query<'w, 's, (Entity, &'static Light3dBackdropQuad)>,
}

fn close_surface(surface: ActiveSurface, params: &mut SyncSurfacesParams<'_, '_>) {
    clear_slot_uploads(surface.slot);
    params.revisions.remove_slot(surface.slot);
    params.clock.clear_slot(surface.slot);
    params.visual_registry.clear_slot(surface.slot);
    params.visual_registry.clear_slot_interaction(surface.slot);
    params.visual_registry.clear_gis_layer_config(surface.slot);
    params
        .visual_registry
        .clear_slot_transform_targets(surface.slot);
    if let Some(hub) = params.binary_hub.as_deref_mut() {
        hub.clear_slot_texture_intents(surface.slot);
    }
    if params
        .ao_registry
        .as_deref()
        .is_some_and(|ao| !ao.get_slot(surface.slot).is_empty())
        && let Some(ao_reg) = params.ao_registry.as_deref_mut()
    {
        ao_reg.clear_slot(surface.slot);
    }
    if let Some(shading) = params.shading_state.as_deref_mut() {
        shading.clear_slot(surface.slot);
    }
    if let Some(gis_labels) = params.gis_labels.as_deref_mut() {
        gis_labels.clear_slot(surface.slot);
    }
    READY.with_borrow_mut(|ready| {
        ready.remove(&surface.window);
    });
    for (entity, marker) in params.existing_3d.iter() {
        if marker.slot == surface.slot {
            params.commands.entity(entity).try_despawn();
        }
    }
    for (entity, backdrop) in params.light3d_backdrops.iter() {
        if backdrop.slot == surface.slot {
            params.commands.entity(entity).try_despawn();
        }
    }
    for light in surface.lights {
        params.commands.entity(light).try_despawn();
    }
    if let Some(fore_cam2d) = surface.fore_cam2d {
        params.commands.entity(fore_cam2d).try_despawn();
    }
    params.commands.entity(surface.blur_cam2d).try_despawn();
    params.commands.entity(surface.cam2d).try_despawn();
    params.commands.entity(surface.cam3d).try_despawn();
    params.commands.entity(surface.window).try_despawn();
}

fn sync_surfaces(
    mut params: SyncSurfacesParams<'_, '_>,
    mut app_exit: MessageWriter<AppExit>,
    mut idle_frames: Local<u32>,
) {
    let mut aborted_surface = false;
    for op in OPS.with_borrow_mut(std::mem::take) {
        match op {
            CanvasOp::Open {
                id,
                slot,
                canvas,
                state,
                lua_runtime,
                #[cfg(feature = "publish-realtime")]
                realtime_state,
                on_event,
                window_out,
                cancelled,
                is_mobile_browser,
            } => {
                if cancelled.get() || !canvas.is_connected() {
                    aborted_surface = true;
                    continue;
                }
                let selector = format!("#{}", canvas.id());
                let primary_window = params.primary.iter().find_map(|(entity, window)| {
                    (window.canvas.as_deref() == Some(&selector)).then_some(entity)
                });
                let window = primary_window
                    .unwrap_or_else(|| params.commands.spawn(surface_window(selector)).id());

                let render_layer = RenderLayers::layer(slot);
                let (cam_pose, is_3d) = {
                    let s = state.borrow();
                    (
                        s.doc.active_board.camera,
                        s.doc.active_board.view == digitaltwin_scene::SceneView::Scene,
                    )
                };

                let cam3d = params
                    .commands
                    .spawn((
                        Camera3d::default(),
                        Projection::default(),
                        Tonemapping::ReinhardLuminance,
                        Msaa::Off,
                        Camera {
                            order: 0,
                            is_active: is_3d,
                            clear_color: ClearColorConfig::Custom(Color::srgb(0.075, 0.095, 0.125)),
                            ..default()
                        },
                        RenderTarget::Window(WindowRef::Entity(window)),
                        render_layer.clone(),
                        look_at_stable(
                            Vec3::from_array(cam_pose.position),
                            Vec3::from_array(cam_pose.target),
                        ),
                        SurfaceCamera3d(id),
                    ))
                    .id();

                let key_light = params
                    .commands
                    .spawn((
                        DirectionalLight {
                            illuminance: 5_500.0,
                            color: Color::srgb(0.96, 0.98, 1.0),
                            ..default()
                        },
                        Transform::from_rotation(Quat::from_euler(EulerRot::XYZ, -0.82, 0.48, 0.0)),
                        render_layer.clone(),
                    ))
                    .id();

                // WebGL2 caps MAX_DIRECTIONAL_LIGHTS == 1 and sorts `(volumetric, shadow_maps_enabled, entity)`,
                // so spawning a 2nd unshadowed rim DirectionalLight would drop key_light and all shadows.
                let is_webgpu = cfg!(any(feature = "webgpu", not(target_arch = "wasm32")));
                let mut lights = vec![key_light];
                if is_webgpu {
                    let rim_light = params
                        .commands
                        .spawn((
                            DirectionalLight {
                                illuminance: 1_800.0,
                                color: Color::srgb(0.55, 0.78, 1.0),
                                ..default()
                            },
                            Transform::from_rotation(Quat::from_euler(
                                EulerRot::XYZ,
                                -0.45,
                                -2.2,
                                0.0,
                            )),
                            render_layer,
                        ))
                        .id();
                    lights.push(rim_light);
                }

                let mut context = EguiContext::default();
                if let Some(fonts) = FONTS.get() {
                    context.get_mut().set_fonts(fonts.clone());
                }

                let cam2d = params
                    .commands
                    .spawn((
                        Camera2d,
                        Camera {
                            order: 1,
                            clear_color: ClearColorConfig::Custom(Color::NONE),
                            ..default()
                        },
                        RenderTarget::Window(WindowRef::Entity(window)),
                        RenderLayers::none(),
                        Msaa::Off,
                        Tonemapping::None,
                        context,
                        EguiContextSettings {
                            run_manually: true,
                            enable_ime: false,
                            ..default()
                        },
                        SurfaceCamera2d(id),
                    ))
                    .id();

                let blur_cam2d = params
                    .commands
                    .spawn((
                        Camera2d,
                        Camera {
                            order: 2,
                            is_active: false,
                            clear_color: ClearColorConfig::Custom(Color::BLACK),
                            ..default()
                        },
                        RenderTarget::Window(WindowRef::Entity(window)),
                        RenderLayers::none(),
                        Msaa::Off,
                        Tonemapping::None,
                        SurfaceBackdropBlurCamera2d,
                    ))
                    .id();

                window_out.set(Some(window));
                params.surfaces.0.insert(
                    id,
                    ActiveSurface {
                        slot,
                        canvas,
                        window,
                        cam3d,
                        cam2d,
                        blur_cam2d,
                        fore_cam2d: None,
                        backdrop_blur_active: false,
                        underlay_target: None,
                        lights,
                        state,
                        lua_runtime,
                        #[cfg(feature = "publish-realtime")]
                        realtime_state,
                        on_event,
                        cancelled,
                        is_mobile_browser,
                    },
                );
            }
            CanvasOp::Close(id) => {
                if let Some(surface) = params.surfaces.0.remove(&id) {
                    if surface.cancelled.get() || !surface.canvas.is_connected() {
                        aborted_surface = true;
                    }
                    close_surface(surface, &mut params);
                }
            }
        }
    }

    // Reap active surfaces whose DOM `<canvas>` was detached or whose init was cancelled.
    let detached_ids: Vec<u32> = params
        .surfaces
        .0
        .iter()
        .filter_map(|(&id, surface)| {
            (surface.cancelled.get() || !surface.canvas.is_connected()).then_some(id)
        })
        .collect();
    if !detached_ids.is_empty() {
        aborted_surface = true;
        for id in detached_ids {
            if let Some(surface) = params.surfaces.0.remove(&id) {
                close_surface(surface, &mut params);
            }
            PENDING_CREATES.with_borrow(|pending| {
                for entry in pending {
                    if entry.id == id {
                        entry.cancelled.set(true);
                    }
                }
            });
        }
    }

    let has_pending_open = OPS.with_borrow(|ops| {
        ops.iter().any(|op| {
            matches!(op, CanvasOp::Open { canvas, cancelled, .. } if !cancelled.get() && canvas.is_connected())
        })
    });
    let has_live_pending_create = PENDING_CREATES.with_borrow(|pending| {
        pending
            .iter()
            .any(|entry| !entry.cancelled.get() && entry.canvas.is_connected())
    });

    if STARTED.with(Cell::get)
        && params.surfaces.0.is_empty()
        && !has_pending_open
        && !has_live_pending_create
    {
        *idle_frames = idle_frames.saturating_add(1);
        let should_exit =
            aborted_surface || !ANY_READY_EVER.with(Cell::get) || *idle_frames >= IDLE_EXIT_FRAMES;
        if should_exit {
            STARTED.with(|started| started.set(false));
            ANY_READY_EVER.with(|any| any.set(false));
            READY.with_borrow_mut(HashSet::clear);
            WAKE_PROXY.with_borrow_mut(|slot| *slot = None);
            IDLE_THROTTLED.with(|flag| flag.set(false));
            LAST_IDLE_EXIT_MS.with(|ts| ts.set(0.0));
            *idle_frames = 0;
            app_exit.write(AppExit::Success);
        }
    } else {
        *idle_frames = 0;
    }
}

fn update_adaptive_frame_pacing(
    surfaces: NonSend<Surfaces>,
    binary_hub: Option<Res<BinaryAssetHub>>,
    event_loop_proxy: Option<Res<EventLoopProxyWrapper>>,
    mut winit_settings: ResMut<WinitSettings>,
    mut redraw_writer: MessageWriter<RequestRedraw>,
    mut was_active: Local<bool>,
) {
    if let Some(proxy) = event_loop_proxy.as_deref() {
        WAKE_PROXY.with_borrow_mut(|slot| {
            if slot.is_none() {
                *slot = Some((**proxy).clone());
            }
        });
    }
    let now_ms = Date::now();
    let in_startup = !ANY_READY_EVER.with(Cell::get);
    let has_pending_ops = OPS.with_borrow(|ops| !ops.is_empty())
        || PENDING_CREATES.with_borrow(|pending| !pending.is_empty())
        || PENDING_PICKS.with_borrow(|pending| !pending.is_empty());
    let hub_loading = binary_hub
        .as_deref()
        .is_some_and(|hub| hub.decode_summary().loading > 0);
    let in_cooldown = now_ms - LAST_ACTIVITY_MS.with(Cell::get) < FRAME_PACING_COOLDOWN_MS;
    let surface_active = surfaces
        .0
        .values()
        .any(|surface| surface.state.borrow().has_active_frame_activity(now_ms));

    let active = in_startup || has_pending_ops || hub_loading || in_cooldown || surface_active;
    let page_hidden = page_is_hidden();
    let throttled = page_hidden || !active;
    let prev_throttled = IDLE_THROTTLED.with(|flag| flag.replace(throttled));
    if prev_throttled && !throttled {
        LAST_IDLE_EXIT_MS.with(|ts| ts.set(now_ms));
    }
    let (next_focused, next_unfocused) = compute_web_update_modes(active, page_hidden);
    if winit_settings.focused_mode != next_focused
        || winit_settings.unfocused_mode != next_unfocused
    {
        winit_settings.focused_mode = next_focused;
        winit_settings.unfocused_mode = next_unfocused;
    }
    if (!page_hidden && active) || *was_active {
        redraw_writer.write(RequestRedraw);
    }
    *was_active = !page_hidden && active;
}

fn ready_surfaces(_main_thread: NonSendMarker, surfaces: Query<(&MainEntity, &ExtractedWindow)>) {
    READY.with_borrow_mut(|ready| {
        ready.clear();
        ready.extend(surfaces.iter().filter_map(|(entity, window)| {
            window.swap_chain_texture_view.as_ref().map(|_| entity.id())
        }));
        if !ready.is_empty() {
            ANY_READY_EVER.with(|any| any.set(true));
        }
    });
}

fn detect_mobile_browser() -> bool {
    let Some(win) = web_sys::window() else {
        return false;
    };
    let Ok(ua) = win.navigator().user_agent() else {
        return false;
    };
    let search = win.location().search().unwrap_or_default();
    digitaltwin_render::is_mobile_browser_ua(&ua, &search)
}

#[derive(SystemParam)]
struct PostFxSyncParams<'w> {
    lut_registry: ResMut<'w, BinaryLutRegistry>,
    clock: ResMut<'w, SceneRuntimeClock>,
    light3d_state: ResMut<'w, Light3dRuntimeState>,
    prepass_state: ResMut<'w, PrepassRuntimeState>,
    opaque_method: ResMut<'w, DefaultOpaqueRendererMethod>,
    ambient_light: ResMut<'w, GlobalAmbientLight>,
}

#[derive(SystemParam)]
struct Scene3dAssetParams<'w> {
    asset_server: Option<Res<'w, AssetServer>>,
    meshes: ResMut<'w, Assets<Mesh>>,
    materials: ResMut<'w, Assets<StandardMaterial>>,
    images: ResMut<'w, Assets<Image>>,
    binary_hub: ResMut<'w, BinaryAssetHub>,
    visual_registry: ResMut<'w, NodeVisualRegistry>,
    ao_registry: ResMut<'w, AoRegionRegistry>,
    fx_signals: ResMut<'w, FxInteractionSignals>,
    fx_diagnostics: Option<ResMut<'w, digitaltwin_render::fx::FxDiagnostics>>,
    room_culling: Option<Res<'w, RoomCullingState>>,
    marker_runtime: Option<ResMut<'w, MarkerRuntimeState>>,
    shading_state: Option<ResMut<'w, SlotViewportShading>>,
    egui_user_textures: ResMut<'w, EguiUserTextures>,
}

type SurfaceCamera3dQueryData = (
    Entity,
    &'static SurfaceCamera3d,
    &'static mut Camera3d,
    &'static mut Transform,
    &'static mut Camera,
    &'static mut Projection,
);

type SurfaceDirLightFilter = (
    Without<SurfaceCamera3d>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<TwinThirdPersonAvatar>,
    Without<TwinAvatarPart>,
    Without<TwinEditorCameraGizmo>,
    Without<Light3dBackdropQuad>,
);

type SurfaceCamera3dFilter = (
    Without<DirectionalLight>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<TwinThirdPersonAvatar>,
    Without<TwinAvatarPart>,
    Without<TwinEditorCameraGizmo>,
    Without<Light3dBackdropQuad>,
);

type AvatarRootFilter = (
    Without<TwinAvatarPart>,
    Without<TwinEditorCameraGizmo>,
    Without<SurfaceCamera3d>,
    Without<DirectionalLight>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<Light3dBackdropQuad>,
);

type AvatarPartFilter = (
    Without<TwinThirdPersonAvatar>,
    Without<TwinEditorCameraGizmo>,
    Without<SurfaceCamera3d>,
    Without<DirectionalLight>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<Light3dBackdropQuad>,
);

type EditorCameraGizmoFilter = (
    Without<TwinThirdPersonAvatar>,
    Without<TwinAvatarPart>,
    Without<SurfaceCamera3d>,
    Without<DirectionalLight>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<Light3dBackdropQuad>,
);

type Light3dBackdropFilter = (
    Without<SurfaceCamera3d>,
    Without<DirectionalLight>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<TwinThirdPersonAvatar>,
    Without<TwinAvatarPart>,
    Without<TwinEditorCameraGizmo>,
);

const BACKEND_LABEL: &str = if cfg!(all(feature = "webgl2", not(feature = "webgpu"))) {
    "webgl2"
} else {
    "webgpu"
};

fn smoothed_fps(diagnostics: Option<&DiagnosticsStore>) -> Option<f32> {
    diagnostics
        .and_then(|store| store.get(&FrameTimeDiagnosticsPlugin::FPS))
        .and_then(|diag| diag.smoothed())
        .map(|v| v as f32)
}

fn resolve_adapter_tier(adapter_info: Option<&RenderAdapterInfo>) -> (String, bool) {
    match adapter_info {
        Some(info) => classify_gpu_adapter(
            &format!("{:?}", info.device_type),
            &info.name,
            BACKEND_LABEL,
        ),
        None => (format!("unknown ({BACKEND_LABEL})"), false),
    }
}

fn sync_surface_registry_snapshots(
    state: &mut TwinSurfaceState,
    registry: &NodeVisualRegistry,
    slot: usize,
    include_terrain: bool,
) {
    let bounds_rev = registry.bounds_revision(slot);
    if state.node_world_bounds_revision != bounds_rev {
        state.sync_node_world_bounds(registry.slot_bounds_snapshot(slot));
        state.node_world_bounds_revision = bounds_rev;
    }
    if include_terrain {
        let terrain_rev = registry.terrain_collider_revision(slot);
        if state.terrain_collider_revision != terrain_rev {
            state.sync_terrain_colliders(
                terrain_rev,
                registry.slot_terrain_colliders_snapshot(slot),
            );
        }
    }
    let poses_rev = registry.live_poses_revision(slot);
    if state.live_poses_revision != poses_rev {
        state.sync_live_animation_poses(
            registry.slot_live_node_poses_snapshot(slot),
            registry.slot_live_camera_poses_snapshot(slot),
        );
        state.live_poses_revision = poses_rev;
    }
}

// Resolve clicks when the world is available, without duplicating model buffers
// into the surface or testing geometry on every frame.
fn resolve_interaction_picks(
    surfaces: NonSend<Surfaces>,
    registry: Res<NodeVisualRegistry>,
    children: Query<&Children>,
    meshes: Res<Assets<Mesh>>,
    instances: Query<(&Mesh3d, &GlobalTransform, Option<&InheritedVisibility>)>,
) {
    for pick in PENDING_PICKS.take() {
        let target = surfaces.0.get(&pick.surface_id).and_then(|surface| {
            let refine = |id: &str, origin, direction, distance| {
                let Some(root) = registry.get(surface.slot, id).and_then(|v| v.root_entity) else {
                    return Some(distance);
                };
                let mut ray = digitaltwin_render::registry::ModelRaycast::default();
                for entity in std::iter::once(root).chain(children.iter_descendants(root)) {
                    if let Ok((handle, transform, visibility)) = instances.get(entity)
                        && visibility.is_none_or(|v| v.get())
                        && let Some(mesh) = meshes.get(&handle.0)
                    {
                        ray.test(mesh, transform, origin, direction);
                    }
                }
                ray.distance_or_bounds(distance)
            };
            surface.state.borrow().pick_interaction_target(
                pick.x,
                pick.y,
                pick.layers_only,
                &refine,
            )
        });
        let _ = pick
            .resolve
            .call1(&JsValue::UNDEFINED, &JsValue::from(target));
    }
}

fn sync_post_update_terrain_colliders(
    surfaces: NonSend<Surfaces>,
    visual_registry: Res<NodeVisualRegistry>,
) {
    for surface in surfaces.0.values() {
        sync_surface_registry_snapshots(
            &mut surface.state.borrow_mut(),
            &visual_registry,
            surface.slot,
            true,
        );
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct AoSyncKey {
    surface_id: u32,
    scene_revision: u64,
    doc_ptr: Option<usize>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct VolumetricLightCacheKey {
    surface_id: u32,
    scene_revision: u64,
    doc_ptr: usize,
    is_night: bool,
}

#[derive(Clone, Copy)]
struct VolumetricLightCacheEntry {
    key: VolumetricLightCacheKey,
    has_active_light: bool,
}

struct Scene3dSyncCaches {
    sw_rasterizer: Option<(bool, bool)>,
    ao_synced_keys: [Option<AoSyncKey>; MAX_SLOTS],
    texture_intent_keys: [Option<AoSyncKey>; MAX_SLOTS],
    volumetric_light_cache: [Option<VolumetricLightCacheEntry>; MAX_SLOTS],
}

impl Default for Scene3dSyncCaches {
    fn default() -> Self {
        Self {
            sw_rasterizer: None,
            ao_synced_keys: [None; MAX_SLOTS],
            texture_intent_keys: [None; MAX_SLOTS],
            volumetric_light_cache: [None; MAX_SLOTS],
        }
    }
}

#[derive(SystemParam)]
struct Scene3dRuntimeInfo<'w, 's> {
    diagnostics: Option<Res<'w, DiagnosticsStore>>,
    adapter_info: Option<Res<'w, RenderAdapterInfo>>,
    caches: Local<'s, Scene3dSyncCaches>,
}

#[allow(clippy::too_many_arguments)]
fn sync_3d_scenes(
    surfaces: NonSend<Surfaces>,
    windows: Query<&Window>,
    mut runtime_info: Scene3dRuntimeInfo<'_, '_>,
    mut revisions: NonSendMut<SyncedRevisions>,
    mut commands: Commands,
    mut asset_params: Scene3dAssetParams<'_>,
    mut postfx_params: PostFxSyncParams<'_>,
    mut env_params: EnvSyncParams<'_, '_>,
    existing_3d: Query<(Entity, &TwinSceneEntity)>,
    mut dir_lights: Query<(&mut DirectionalLight, &mut Transform), SurfaceDirLightFilter>,
    mut cameras_3d: Query<SurfaceCamera3dQueryData, SurfaceCamera3dFilter>,
    mut avatar_roots: Query<
        (
            Entity,
            &TwinThirdPersonAvatar,
            &mut Transform,
            &mut Visibility,
        ),
        AvatarRootFilter,
    >,
    mut avatar_parts: Query<(&TwinAvatarPart, &mut Transform), AvatarPartFilter>,
    mut cam_gizmos: Query<
        (
            Entity,
            &TwinEditorCameraGizmo,
            &mut Transform,
            &mut Visibility,
        ),
        EditorCameraGizmoFilter,
    >,
    mut light3d_backdrops: Query<
        (
            Entity,
            &mut Light3dBackdropQuad,
            &mut Transform,
            &mut Visibility,
        ),
        Light3dBackdropFilter,
    >,
    mut monomers: Query<&mut MonomerZoneEntity>,
) {
    let now_ms = Date::now();
    let unix_sec = now_ms / 1000.0;
    let fps_override = smoothed_fps(runtime_info.diagnostics.as_deref());
    let has_adapter_info = runtime_info.adapter_info.is_some();
    let software_rasterizer = if let Some((had_info, cached_sw)) = runtime_info.caches.sw_rasterizer
        && had_info == has_adapter_info
    {
        cached_sw
    } else {
        let (_, is_sw) = resolve_adapter_tier(runtime_info.adapter_info.as_deref());
        runtime_info.caches.sw_rasterizer = Some((has_adapter_info, is_sw));
        is_sw
    };
    let fallback_gpu_score: u32 = if software_rasterizer { 20 } else { 90 };

    asset_params
        .binary_hub
        .ensure_builtin_textures(&mut asset_params.images);

    for (cam_entity, marker, mut cam3d, mut transform, mut camera, mut projection) in
        &mut cameras_3d
    {
        let Some(surface) = surfaces.0.get(&marker.0) else {
            continue;
        };
        let Ok(window) = windows.get(surface.window) else {
            continue;
        };
        let window_logical = Vec2::new(window.width().max(1.0), window.height().max(1.0));
        let dt_sec = {
            let mut state = surface.state.borrow_mut();
            {
                let active_twin = state.active_twin_settings();
                let intent_key = AoSyncKey {
                    surface_id: marker.0,
                    scene_revision: state.scene_revision,
                    doc_ptr: active_twin.map(|doc| std::ptr::from_ref(doc) as usize),
                };
                let intent_cache_hit = runtime_info
                    .caches
                    .texture_intent_keys
                    .get(surface.slot)
                    .copied()
                    .flatten()
                    == Some(intent_key);
                if !intent_cache_hit {
                    if let Some(doc) = active_twin {
                        asset_params
                            .binary_hub
                            .sync_scene_texture_intents(surface.slot, doc);
                    } else {
                        asset_params
                            .binary_hub
                            .clear_slot_texture_intents(surface.slot);
                    }
                    if let Some(entry) = runtime_info
                        .caches
                        .texture_intent_keys
                        .get_mut(surface.slot)
                    {
                        *entry = Some(intent_key);
                    }
                }
            }
            if !state.pending_binary_assets.is_empty() || !state.pending_images.is_empty() {
                let candidate_keys: Vec<String> =
                    state.pending_binary_assets.keys().cloned().collect();
                postfx_params.lut_registry.ingest_pending_luts(
                    &mut state.pending_binary_assets,
                    &mut asset_params.images,
                );
                env_params.hdr_registry.ingest_pending_hdrs(
                    &mut state.pending_binary_assets,
                    &mut asset_params.images,
                );
                for key in candidate_keys {
                    if !state.pending_binary_assets.contains_key(&key) {
                        if postfx_params.lut_registry.has_key(&key)
                            || env_params.hdr_registry.has_key(&key)
                        {
                            asset_params.binary_hub.mark_loaded(&key);
                        } else {
                            asset_params.binary_hub.mark_failed(&key);
                        }
                    }
                }
                let pending_rgba = std::mem::take(&mut state.pending_images);
                let mut opaque_srgb_owned: Vec<(String, u32, u32, Vec<u8>)> = Vec::new();
                let mut other_pending_rgba: HashMap<String, (u32, u32, Vec<u8>)> =
                    HashMap::with_capacity(pending_rgba.len());
                for (key, (w, h, rgba)) in pending_rgba {
                    let expected_len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
                    let valid_rgba = w > 0 && h > 0 && rgba.len() == expected_len;
                    if valid_rgba
                        && let Some(existing_srgb) =
                            asset_params.binary_hub.resolve_srgb_rgba_handle(&key)
                    {
                        cancel_render_copies(existing_srgb.id());
                    }
                    if valid_rgba
                        && !is_3d_only_map_rgba_key(&key)
                        && rgba.as_chunks::<4>().0.iter().all(|px| px[3] == 255)
                        && asset_params.binary_hub.will_store_srgb_rgba(&key)
                    {
                        opaque_srgb_owned.push((key, w, h, rgba));
                        continue;
                    }
                    other_pending_rgba.insert(key, (w, h, rgba));
                }
                asset_params.binary_hub.ingest_pending_assets_owned(
                    &mut state.pending_binary_assets,
                    &mut other_pending_rgba,
                    asset_params.asset_server.as_deref(),
                    &mut asset_params.images,
                );
                for (key, w, h, rgba) in opaque_srgb_owned {
                    asset_params.binary_hub.ingest_rgba_owned(
                        key.clone(),
                        w,
                        h,
                        rgba,
                        &mut asset_params.images,
                    );
                    if let Some(handle) = asset_params.binary_hub.resolve_srgb_rgba_handle(&key) {
                        // Share the GPU texture directly with egui (opaque RGBA matches premultiplied alpha).
                        let tex_id = asset_params
                            .egui_user_textures
                            .add_image(EguiTextureHandle::Weak(handle.id()));
                        state
                            .textures
                            .insert(key.clone(), (tex_id, [w as f32, h as f32]));
                        state.owned_egui_textures.remove(&key);
                        state.managed_egui_sources.remove(&key);
                        state.fore_owned_egui_textures.remove(&key);
                        state.dirty_draw = true;
                    }
                }
                for (key, entry) in other_pending_rgba {
                    state.pending_images.insert(key, entry);
                }
            }
            for (key, upload) in drain_slot_uploads(surface.slot) {
                let w = upload.width;
                let h = upload.height;
                let bind_egui = upload.premultiplied_alpha && !is_3d_only_map_rgba_key(&key);
                let handle = asset_params.binary_hub.upsert_external_gpu_image(
                    &key,
                    w,
                    h,
                    &mut asset_params.images,
                );
                state.pending_images.remove(&key);
                if bind_egui {
                    let tex_id = asset_params
                        .egui_user_textures
                        .add_image(EguiTextureHandle::Weak(handle.id()));
                    state
                        .textures
                        .insert(key.clone(), (tex_id, [w as f32, h as f32]));
                    state.owned_egui_textures.remove(&key);
                    state.managed_egui_sources.remove(&key);
                    state.fore_owned_egui_textures.remove(&key);
                    state.dirty_draw = true;
                } else if !state.owned_egui_textures.contains_key(&key)
                    && state.textures.remove(&key).is_some()
                {
                    state.dirty_draw = true;
                }
                schedule_render_copy(handle.id(), upload);
            }
            let current_fps = fps_override.unwrap_or(state.current_fps);
            let default_l3d = TwinLight3dSettings::default();
            let active_cam_id = state
                .active_camera_id
                .as_deref()
                .or(state.camera_solver.active_camera_id.as_deref());
            let has_valid_snapshot = state.active_twin_settings().is_some_and(|t| {
                digitaltwin_scene::twin_doc_has_valid_light3d_snapshot(t, active_cam_id)
            });
            let l3d_cfg = state
                .active_twin_settings()
                .map_or(&default_l3d, |t| &t.scene_settings.light3d);
            let effective_gpu_score = state.gpu_score_override.unwrap_or(fallback_gpu_score);
            let eval_fps = if is_low_fps_suppressed(now_ms) {
                0.0
            } else {
                current_fps
            };
            let slot_light3d = postfx_params.light3d_state.evaluate_slot(
                surface.slot,
                l3d_cfg,
                Light3dEvalContext {
                    software_rasterizer,
                    is_mobile_browser: surface.is_mobile_browser,
                    current_fps: eval_fps,
                    gpu_score: effective_gpu_score,
                    has_valid_snapshot,
                },
            );
            asset_params.binary_hub.set_light3d_cache_budget(
                postfx_params.light3d_state.cache_budget_bytes(surface.slot),
            );
            state.light3d_active = slot_light3d;
            if let Some(lua_handle) = surface.lua_runtime.borrow().as_ref() {
                #[cfg(feature = "publish-realtime")]
                surface
                    .realtime_state
                    .borrow_mut()
                    .flush_telemetry_if_due(lua_handle, now_ms);
                let mut drained: Vec<ScriptCommand> = Vec::new();
                if lua_handle.drain_commands(1_024, &mut drained) > 0 {
                    let outcome = apply_script_commands_to_surface(&mut state, &drained);
                    if outcome.patched_node_count > 0 || outcome.applied_command_count > 0 {
                        mark_activity();
                    }
                }
            }
            let dt = ((now_ms - state.last_tick_ms) / 1000.0).clamp(0.0, 0.25) as f32;
            state.step_camera_frame(dt, [window_logical.x, window_logical.y]);
            asset_params.fx_signals.clear_slot(surface.slot);
            for (button, target) in state.pending_fx_clicks.drain(..) {
                if button == 2 {
                    asset_params.fx_signals.push_right_click(surface.slot);
                } else if button == 0 {
                    asset_params
                        .fx_signals
                        .push_left_click(surface.slot, target);
                }
            }
            dt
        };

        let state = surface.state.borrow();
        let active_cam_ctx = state.active_3d_board_and_camera_context();
        let active_3d_board = active_cam_ctx.map(|(board, _, _)| board);
        let active_twin = active_3d_board.and_then(|board| board.twin_scene_doc.as_ref());
        if let Some(shading) = asset_params.shading_state.as_deref_mut() {
            let mode = active_twin.map_or(TwinViewportShading::Rendered, |doc| {
                doc.scene_settings.viewport_shading
            });
            shading.set_slot_mode(surface.slot, mode);
        }
        let ao_key = AoSyncKey {
            surface_id: marker.0,
            scene_revision: state.scene_revision,
            doc_ptr: active_twin.map(|doc| std::ptr::from_ref(doc) as usize),
        };
        let ao_cache_hit = runtime_info
            .caches
            .ao_synced_keys
            .get(surface.slot)
            .copied()
            .flatten()
            == Some(ao_key);
        if !ao_cache_hit {
            if let Some(doc) = active_twin {
                let next_volumes = AoRegionRegistry::collect_from_scene(&doc.materials, &doc.nodes);
                if asset_params.ao_registry.get_slot(surface.slot) != next_volumes.as_slice() {
                    asset_params
                        .ao_registry
                        .set_slot_volumes(surface.slot, next_volumes);
                }
            } else if !asset_params.ao_registry.get_slot(surface.slot).is_empty() {
                asset_params.ao_registry.clear_slot(surface.slot);
            }
            if let Some(entry) = runtime_info.caches.ao_synced_keys.get_mut(surface.slot) {
                *entry = Some(ao_key);
            }
        }
        if let Some(marker_rt) = asset_params.marker_runtime.as_deref_mut() {
            digitaltwin_render::plotting::markers::sync_slot_selected_markers(
                surface.slot,
                &state.selected_markers,
                state.selected_markers_revision,
                marker_rt,
            );
            digitaltwin_render::plotting::markers::sync_slot_hovered_marker(
                surface.slot,
                state.hovered_marker.as_ref(),
                marker_rt,
            );
        }
        let (sel_mono, hov_mono) = state.active_monomer_selection_and_hover();
        for mut mono in &mut monomers {
            if mono.slot == surface.slot {
                let next_sel = sel_mono.as_deref() == Some(mono.monomer_id.as_str());
                let next_hov = hov_mono.as_deref() == Some(mono.monomer_id.as_str());
                if mono.selected != next_sel {
                    mono.selected = next_sel;
                }
                if mono.hovered != next_hov {
                    mono.hovered = next_hov;
                }
            }
        }
        let default_sky = TwinSkySettings::default();
        let sky_cfg = active_twin.map_or(&default_sky, |t| &t.sky);

        if let (Some(board), Some(twin)) = (active_3d_board, active_twin) {
            postfx_params.clock.set_slot_board(surface.slot, &board.id);
            postfx_params.clock.update_slot(
                surface.slot,
                &twin.scene_settings.day_night,
                dt_sec,
                unix_sec,
            );
        } else {
            postfx_params.clock.clear_slot(surface.slot);
        }
        let weather_mods = env_params.weather_state.step_slot(
            surface.slot,
            &sky_cfg.weather,
            &sky_cfg.birds,
            dt_sec,
        );

        let window_phys = UVec2::new(window.physical_width(), window.physical_height());
        sync_slot_3d_with_context(Scene3dSyncContext {
            slot: surface.slot,
            state: &state,
            window_logical_size: Vec2::new(window.width(), window.height()),
            window_phys_size: window_phys,
            scale_factor: window.scale_factor(),
            clock: &postfx_params.clock,
            light3d: &postfx_params.light3d_state,
            weather_mods,
            revisions: &mut revisions,
            commands: &mut commands,
            meshes: &mut asset_params.meshes,
            materials: &mut asset_params.materials,
            local_cloud_materials: &mut env_params.local_cloud_materials,
            existing: &existing_3d,
            binary_hub: Some(&asset_params.binary_hub),
            visual_registry: Some(&mut asset_params.visual_registry),
            fx_diagnostics: asset_params.fx_diagnostics.as_deref_mut(),
            cam_transform: &mut transform,
            cam_component: &mut camera,
        });

        let viewport_phys = camera
            .viewport
            .as_ref()
            .map_or(window_phys, |vp| vp.physical_size);
        let scale_factor = window.scale_factor().max(0.1);
        let proj_params = state.active_projection_params([
            viewport_phys.x.max(1) as f32 / scale_factor,
            viewport_phys.y.max(1) as f32 / scale_factor,
        ]);
        sync_camera_projection(&mut camera, &mut projection, &proj_params, viewport_phys);
        sync_slot_light3d_backdrop(
            Light3dBackdropSyncInput {
                slot: surface.slot,
                active_3d: camera.is_active,
                light3d_active: postfx_params.light3d_state.is_active(surface.slot),
                twin_doc: active_twin,
                active_camera_id: state.active_camera_id.as_deref(),
                cam_transform: &transform,
                projection: &projection,
                binary_hub: Some(&asset_params.binary_hub),
            },
            &mut commands,
            &mut asset_params.meshes,
            &mut asset_params.materials,
            &mut light3d_backdrops,
        );

        let elapsed_time_sec = ((now_ms - state.started_at_ms) / 1000.0).max(0.0) as f32;
        let msaa_off = active_twin.is_none_or(|doc| {
            let caps = BackendCapabilities {
                is_night: postfx_params.clock.is_night(surface.slot),
                ..BackendCapabilities::default()
            };
            resolve_quality_profile(doc, viewport_phys, caps).msaa == Msaa::Off
        });
        let cloud_map_image = sky_cfg
            .clouds
            .density_map_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .map(|url| {
                if let Some(hub_handle) = asset_params
                    .binary_hub
                    .resolve_image(url, false)
                    .or_else(|| asset_params.binary_hub.resolve_image(url, true))
                {
                    if env_params
                        .atmo_state
                        .cloud_maps
                        .get(url)
                        .is_none_or(|cached| cached.id() != hub_handle.id())
                    {
                        env_params
                            .atmo_state
                            .cloud_maps
                            .insert(url.to_owned(), hub_handle.clone());
                    }
                    return hub_handle;
                }
                if let Some(existing) = env_params.atmo_state.cloud_maps.get(url)
                    && asset_params.images.get(existing).is_some()
                {
                    return existing.clone();
                }
                Handle::default()
            })
            .unwrap_or_default();
        let cam_far = match &*projection {
            Projection::Perspective(p) => p.far,
            Projection::Orthographic(o) => o.far,
            _ => 10_000.0,
        };
        let disable_prepass =
            active_twin.is_some_and(|doc| doc.scene_settings.quality.disable_prepass);

        let empty_board = BoardLayerStack::default();
        let live_focus_distance = active_cam_ctx.map(|(board, _, _)| {
            Vec3::from_array(board.camera.position).distance(Vec3::from_array(board.camera.target))
        });
        let (cam_board, active_cam_override, is_3d_editor) =
            active_cam_ctx.unwrap_or((&empty_board, None, false));

        let warmup_file_loaded = active_twin
            .and_then(|doc| doc.scene_settings.quality.warmup_file.as_deref())
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .is_some_and(|u| {
                asset_params.binary_hub.mem_asset_byte_len(u).is_some()
                    || asset_params.binary_hub.get_json_blob(u).is_some()
                    || asset_params.binary_hub.get_geometry_blob(u).is_some()
            });

        sync_camera_postfx_and_quality(
            CameraPostFxSyncInput {
                slot: surface.slot,
                twin_doc: active_twin,
                viewport_phys,
                screen_phys: Some(window_phys),
                time_sec: elapsed_time_sec,
                is_perspective: is_projection_perspective(Some(&*projection)),
                cam_entity,
                live_focus_distance,
                warmup_file_loaded,
            },
            &mut commands,
            &mut cam3d,
            &mut postfx_params.opaque_method,
            &postfx_params.clock,
            &postfx_params.lut_registry,
            &mut postfx_params.prepass_state,
        );
        sync_scene_cameras_and_avatars_with_live(
            surface.slot,
            camera.is_active,
            is_3d_editor,
            cam_board,
            active_cam_override,
            state.active_avatar_rig(),
            transform.translation,
            elapsed_time_sec,
            Some(state.camera_solver.live_target_poses()),
            &RenderLayers::layer(surface.slot),
            &mut commands,
            &mut asset_params.meshes,
            &mut asset_params.materials,
            &mut asset_params.images,
            &mut avatar_roots,
            &mut avatar_parts,
            &mut cam_gizmos,
        );

        let is_night = postfx_params.clock.is_night(surface.slot);
        let has_volumetric_light = match active_twin {
            Some(doc) => {
                let vol_key = VolumetricLightCacheKey {
                    surface_id: marker.0,
                    scene_revision: state.scene_revision,
                    doc_ptr: std::ptr::from_ref(doc) as usize,
                    is_night,
                };
                if let Some(cached) = runtime_info
                    .caches
                    .volumetric_light_cache
                    .get(surface.slot)
                    .copied()
                    .flatten()
                    && cached.key == vol_key
                {
                    cached.has_active_light
                } else {
                    let has_active_light = slot_has_active_volumetric_light(doc, is_night);
                    if let Some(entry) = runtime_info
                        .caches
                        .volumetric_light_cache
                        .get_mut(surface.slot)
                    {
                        *entry = Some(VolumetricLightCacheEntry {
                            key: vol_key,
                            has_active_light,
                        });
                    }
                    has_active_light
                }
            }
            None => {
                if let Some(entry) = runtime_info
                    .caches
                    .volumetric_light_cache
                    .get_mut(surface.slot)
                {
                    *entry = None;
                }
                false
            }
        };
        let sky_culled = asset_params
            .room_culling
            .as_deref()
            .is_some_and(|rc| rc.sky_culled_slots.contains(&surface.slot));

        let exposure_mode = active_twin.map_or(TwinExposureMode::Manual, |doc| {
            doc.scene_settings.post_process.exposure.mode
        });

        sync_slot_env(
            SlotEnvSyncInput {
                slot: surface.slot,
                sky: sky_cfg,
                twin_doc: active_twin,
                exposure_mode,
                active_3d: camera.is_active,
                is_embedded_viewport: camera.viewport.is_some(),
                has_volumetric_light,
                sky_culled,
                disable_prepass,
                msaa_off,
                cam_entity,
                cam_pos: transform.translation,
                cam_forward: transform.forward().as_vec3(),
                cam_far,
                key_light: surface.lights.first().copied(),
                rim_light: surface.lights.get(1).copied(),
                cloud_map_image,
                binary_hub: Some(&asset_params.binary_hub),
                dt_sec: 0.0,
                time_sec: elapsed_time_sec,
            },
            &postfx_params.clock,
            &postfx_params.light3d_state,
            &mut postfx_params.ambient_light,
            &mut commands,
            &mut asset_params.meshes,
            &mut asset_params.materials,
            &mut asset_params.images,
            &mut dir_lights,
            &mut env_params,
        );
        drop(state);
        sync_surface_registry_snapshots(
            &mut surface.state.borrow_mut(),
            &asset_params.visual_registry,
            surface.slot,
            false,
        );
    }
}

#[derive(SystemParam)]
struct Paint2dAssetParams<'w> {
    meshes: Res<'w, Assets<Mesh>>,
    images: ResMut<'w, Assets<Image>>,
    visual_registry: Res<'w, NodeVisualRegistry>,
    pending_3d_events: ResMut<'w, Pending3dEvents>,
    fx_diagnostics: Option<ResMut<'w, digitaltwin_render::fx::FxDiagnostics>>,
    carousel_focus: Option<ResMut<'w, digitaltwin_render::fx::CarouselFocusQueue>>,
    gis_labels: Option<Res<'w, GisVectorLabelRegistry>>,
    egui_managed_textures: Option<Res<'w, bevy_egui::EguiManagedTextures>>,
    binary_hub: Option<Res<'w, BinaryAssetHub>>,
}

type BlurCamFilter = (
    With<SurfaceBackdropBlurCamera2d>,
    Without<SurfaceCamera3d>,
    Without<SurfaceCamera2d>,
    Without<SurfaceForeboardCamera2d>,
);

type ForeCamFilter = (
    With<SurfaceForeboardCamera2d>,
    Without<SurfaceCamera3d>,
    Without<SurfaceCamera2d>,
    Without<SurfaceBackdropBlurCamera2d>,
);

type PrimaryCam2dFilter = (
    Without<SurfaceCamera3d>,
    Without<SurfaceBackdropBlurCamera2d>,
    Without<SurfaceForeboardCamera2d>,
);

#[derive(SystemParam)]
struct ForeboardBlurPassParams<'w, 's> {
    commands: Commands<'w, 's>,
    blur_cameras: Query<'w, 's, &'static mut Camera, BlurCamFilter>,
    fore_cameras: Query<
        'w,
        's,
        (
            &'static mut Camera,
            &'static mut EguiContext,
            &'static mut EguiFullOutput,
        ),
        ForeCamFilter,
    >,
}

fn to_proto_fx_diag_code(
    code: digitaltwin_render::fx::FxDiagnosticCode,
) -> digitaltwin_protocol::FxDiagnosticCode {
    match code {
        digitaltwin_render::fx::FxDiagnosticCode::GltfAnimMissingClip => {
            digitaltwin_protocol::FxDiagnosticCode::GltfAnimMissingClip
        }
        digitaltwin_render::fx::FxDiagnosticCode::GltfAnimInvalidRange => {
            digitaltwin_protocol::FxDiagnosticCode::GltfAnimInvalidRange
        }
        digitaltwin_render::fx::FxDiagnosticCode::ExplodeAnimZeroPivots => {
            digitaltwin_protocol::FxDiagnosticCode::ExplodeAnimZeroPivots
        }
        digitaltwin_render::fx::FxDiagnosticCode::PathAnimInsufficientWaypoints => {
            digitaltwin_protocol::FxDiagnosticCode::PathAnimInsufficientWaypoints
        }
        digitaltwin_render::fx::FxDiagnosticCode::BuildingAnimNoFloors => {
            digitaltwin_protocol::FxDiagnosticCode::BuildingAnimNoFloors
        }
        digitaltwin_render::fx::FxDiagnosticCode::ParticleInvalidCapacity => {
            digitaltwin_protocol::FxDiagnosticCode::ParticleInvalidCapacity
        }
        digitaltwin_render::fx::FxDiagnosticCode::LightInvalidRange => {
            digitaltwin_protocol::FxDiagnosticCode::LightInvalidRange
        }
        digitaltwin_render::fx::FxDiagnosticCode::GltfLoadFailed => {
            digitaltwin_protocol::FxDiagnosticCode::GltfLoadFailed
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_2d_overlays(
    mut surfaces: NonSendMut<Surfaces>,
    windows: Query<&Window>,
    diagnostics: Option<Res<DiagnosticsStore>>,
    adapter_info: Option<Res<RenderAdapterInfo>>,
    light3d_state: Res<Light3dRuntimeState>,
    prepass_state: Res<PrepassRuntimeState>,
    mut assets: Paint2dAssetParams<'_>,
    telemetry_q: SlotDrawTelemetryQueries<'_, '_>,
    cameras_3d: Query<(&Camera, &GlobalTransform), With<SurfaceCamera3d>>,
    mut cameras_2d: Query<
        (
            &SurfaceCamera2d,
            &mut Camera,
            &mut EguiContext,
            &mut EguiFullOutput,
        ),
        PrimaryCam2dFilter,
    >,
    mut foreboard_blur: ForeboardBlurPassParams<'_, '_>,
) {
    let now_ms = Date::now();
    let unix_sec = now_ms / 1000.0;
    let fps_override = smoothed_fps(diagnostics.as_deref());
    let idle_throttled = is_low_fps_suppressed(now_ms);
    let mut cached_global_telemetry: Option<(u32, usize, String, bool)> = None;
    let is_webgpu = cfg!(any(feature = "webgpu", not(target_arch = "wasm32")));

    for (marker, mut cam2d, mut egui_ctx, mut egui_output) in &mut cameras_2d {
        let Some(surface) = surfaces.0.get_mut(&marker.0) else {
            continue;
        };
        let Ok(window) = windows.get(surface.window) else {
            continue;
        };
        let emit_telemetry = surface.state.borrow().should_emit_telemetry(now_ms);
        let telemetry_input = if emit_telemetry {
            let (global_max_texture_px, global_image_bytes, gpu_tier, software_rasterizer) =
                cached_global_telemetry.get_or_insert_with(|| {
                    let (tier, is_sw) = resolve_adapter_tier(adapter_info.as_deref());
                    let (max_px, img_bytes) = compute_scene_image_telemetry_stats(
                        &assets.images,
                        assets.egui_managed_textures.as_deref(),
                        assets.binary_hub.as_deref(),
                    );
                    (max_px, img_bytes, tier, is_sw)
                });
            let (slot_draw_calls, slot_vertices, slot_mesh_bytes) =
                compute_slot_draw_telemetry(surface.slot, &assets.meshes, &telemetry_q);
            FrameTelemetryInput {
                fps_override,
                draw_calls: slot_draw_calls,
                vertices: slot_vertices,
                max_texture_px: *global_max_texture_px,
                memory_mb: (global_image_bytes.saturating_add(slot_mesh_bytes)) as f32
                    / (1024.0 * 1024.0),
                gpu_tier: gpu_tier.clone(),
                software_rasterizer: *software_rasterizer,
                light3d_active: light3d_state.is_active(surface.slot),
                prepass_active_override: prepass_state
                    .slots
                    .get(&surface.slot)
                    .map(|status| status.prepass_active),
                idle_throttled,
            }
        } else {
            FrameTelemetryInput {
                fps_override,
                idle_throttled,
                ..FrameTelemetryInput::default()
            }
        };
        let (projected_boxes, projected_gizmo) = {
            // Pull current-frame animated world bounds (e.g. path animations) right before
            // 3D->2D Plan B overlay projection so floating popups stay frame-locked with zero lag.
            sync_surface_registry_snapshots(
                &mut surface.state.borrow_mut(),
                &assets.visual_registry,
                surface.slot,
                true,
            );
            if let Ok((cam3d, cam3d_gt)) = cameras_3d.get(surface.cam3d) {
                let state = surface.state.borrow();
                (
                    project_selected_3d_boxes(&state, cam3d, cam3d_gt),
                    project_3d_gizmo(&state, cam3d, cam3d_gt),
                )
            } else {
                (Vec::new(), None)
            }
        };

        let events_to_send = {
            let mut state = surface.state.borrow_mut();
            if let Some(label_reg) = assets.gis_labels.as_deref() {
                let gis_rev = label_reg.slot_revision(surface.slot);
                if state.gis_vector_labels_revision != gis_rev {
                    state.gis_vector_labels = label_reg.slot_labels_snapshot(surface.slot);
                    state.gis_vector_labels_revision = gis_rev;
                }
            } else if !state.gis_vector_labels.is_empty() {
                state.gis_vector_labels.clear();
                state.gis_vector_labels_revision = 0;
            }
            let extra_3d = assets.pending_3d_events.drain_for_slot(surface.slot);
            let extra_fx = assets
                .fx_diagnostics
                .as_deref_mut()
                .map(|diag| diag.drain_pending_for_slot(surface.slot))
                .unwrap_or_default();
            if let Some(focus_q) = assets.carousel_focus.as_deref_mut() {
                for req in focus_q.drain_for_slot(surface.slot) {
                    let _ = state.apply_carousel_focus_request(&req);
                }
            }
            if !extra_3d.is_empty() {
                state.sync_marker_events_from_3d(&extra_3d);
            }
            state.step_frame_with_telemetry(now_ms, telemetry_input);
            let pending_bin = u32::try_from(state.pending_binary_assets.len()).unwrap_or(u32::MAX);
            if let Some(hub) = assets.binary_hub.as_deref() {
                let summary = hub.decode_summary();
                if summary.revision != state.synced_asset_decode_revision
                    || pending_bin != state.synced_pending_binary_count
                {
                    if summary.revision != state.synced_asset_decode_revision {
                        state.asset_decode_states = hub.key_decode_states().clone();
                        state.synced_asset_decode_revision = summary.revision;
                    }
                    state.synced_pending_binary_count = pending_bin;
                    state.asset_decode_summary = summary;
                    let next_loading = summary.loading.saturating_add(pending_bin);
                    state.outgoing_events.push(
                        digitaltwin_protocol::CanvasEvent::AssetLoadProgress {
                            loading: next_loading,
                            loaded: summary.loaded,
                            failed: summary.failed,
                            revision: summary.revision,
                        },
                    );
                }
            }
            let scale_factor = window.scale_factor().max(0.1);
            let map2d_edit_isolating = state.doc.mode == digitaltwin_scene::RenderMode::Editor
                && state.map2d_editing_layer_id.is_some();
            let blur_uniform = if is_webgpu && !map2d_edit_isolating {
                resolve_foreboard_backdrop_blur(
                    &state.doc,
                    [window.width().max(1.0), window.height().max(1.0)],
                    scale_factor,
                )
            } else {
                Default::default()
            };
            let want_gpu_blur = is_webgpu && blur_uniform.is_active();
            if want_gpu_blur {
                if surface.fore_cam2d.is_none() {
                    let mut fore_context = EguiContext::default();
                    if let Some(fonts) = FONTS.get() {
                        fore_context.get_mut().set_fonts(fonts.clone());
                    }
                    let init_out = {
                        let fctx = fore_context.get_mut();
                        fctx.begin_pass(egui::RawInput::default());
                        fctx.end_pass()
                    };
                    let fore_e = foreboard_blur
                        .commands
                        .spawn((
                            Camera2d,
                            Camera {
                                order: 3,
                                is_active: false,
                                clear_color: ClearColorConfig::Custom(Color::NONE),
                                ..default()
                            },
                            RenderTarget::Window(WindowRef::Entity(surface.window)),
                            RenderLayers::none(),
                            Msaa::Off,
                            Tonemapping::None,
                            fore_context,
                            EguiContextSettings {
                                run_manually: true,
                                enable_ime: false,
                                ..default()
                            },
                            EguiFullOutput(Some(init_out)),
                            SurfaceForeboardCamera2d,
                        ))
                        .id();
                    surface.fore_cam2d = Some(fore_e);
                    state.dirty_draw = true;
                }
                if let Some(fore_e) = surface.fore_cam2d
                    && let Ok((mut fore_cam, mut fore_ctx, mut fore_out)) =
                        foreboard_blur.fore_cameras.get_mut(fore_e)
                {
                    let phys_size = UVec2::new(
                        window.physical_width().max(1),
                        window.physical_height().max(1),
                    );
                    let mut need_rebind = !surface.backdrop_blur_active;
                    let underlay_handle = match surface.underlay_target.as_ref() {
                        Some((sz, sf, handle))
                            if *sz == phys_size && (*sf - scale_factor).abs() < 1e-4 =>
                        {
                            handle.clone()
                        }
                        _ => {
                            let mut img = Image::new_target_texture(
                                phys_size.x,
                                phys_size.y,
                                TextureFormat::Rgba8UnormSrgb,
                                None,
                            );
                            img.texture_descriptor.usage |=
                                TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
                            let handle = assets.images.add(img);
                            surface.underlay_target =
                                Some((phys_size, scale_factor, handle.clone()));
                            need_rebind = true;
                            handle
                        }
                    };
                    if need_rebind {
                        let img_target = RenderTarget::Image(ImageRenderTarget {
                            handle: underlay_handle.clone(),
                            scale_factor,
                        });
                        foreboard_blur
                            .commands
                            .entity(surface.cam3d)
                            .insert(img_target.clone());
                        foreboard_blur
                            .commands
                            .entity(surface.cam2d)
                            .insert(img_target);
                        surface.backdrop_blur_active = true;
                    }
                    if let Ok(mut blur_cam) =
                        foreboard_blur.blur_cameras.get_mut(surface.blur_cam2d)
                    {
                        blur_cam.is_active = true;
                    }
                    foreboard_blur.commands.entity(surface.blur_cam2d).insert(
                        ForeboardBackdropBlurSettings {
                            uniform: blur_uniform,
                            underlay_image: underlay_handle,
                        },
                    );
                    fore_cam.is_active = true;
                    paint_surface_2d_split(
                        &mut state,
                        window.width(),
                        window.height(),
                        scale_factor,
                        now_ms,
                        unix_sec,
                        &projected_boxes,
                        projected_gizmo.as_ref(),
                        &mut cam2d,
                        &mut egui_ctx,
                        &mut egui_output,
                        Some((&mut fore_cam, &mut fore_ctx, &mut fore_out)),
                    );
                } else {
                    paint_surface_2d_split(
                        &mut state,
                        window.width(),
                        window.height(),
                        scale_factor,
                        now_ms,
                        unix_sec,
                        &projected_boxes,
                        projected_gizmo.as_ref(),
                        &mut cam2d,
                        &mut egui_ctx,
                        &mut egui_output,
                        None,
                    );
                }
            } else {
                if surface.backdrop_blur_active {
                    let win_target = RenderTarget::Window(WindowRef::Entity(surface.window));
                    foreboard_blur
                        .commands
                        .entity(surface.cam3d)
                        .insert(win_target.clone());
                    foreboard_blur
                        .commands
                        .entity(surface.cam2d)
                        .insert(win_target);
                    foreboard_blur
                        .commands
                        .entity(surface.blur_cam2d)
                        .remove::<ForeboardBackdropBlurSettings>();
                    surface.backdrop_blur_active = false;
                    surface.underlay_target = None;
                }
                if let Some(fore_e) = surface.fore_cam2d.take() {
                    foreboard_blur.commands.entity(fore_e).try_despawn();
                }
                if let Ok(mut blur_cam) = foreboard_blur.blur_cameras.get_mut(surface.blur_cam2d) {
                    blur_cam.is_active = false;
                }
                paint_surface_2d_split(
                    &mut state,
                    window.width(),
                    window.height(),
                    scale_factor,
                    now_ms,
                    unix_sec,
                    &projected_boxes,
                    projected_gizmo.as_ref(),
                    &mut cam2d,
                    &mut egui_ctx,
                    &mut egui_output,
                    None,
                );
            }
            if !extra_3d.is_empty() || !extra_fx.is_empty() {
                let emb_layer_id =
                    if state.doc.active_board.view == digitaltwin_scene::SceneView::Board {
                        let rect = egui::Rect::from_min_size(
                            egui::Pos2::ZERO,
                            egui::vec2(window.width().max(1.0), window.height().max(1.0)),
                        );
                        digitaltwin_widgets::artboard::find_embedded_twin(
                            &state.doc,
                            rect,
                            state.last_transform,
                        )
                        .map(|(layer, _, _)| layer.id.clone())
                    } else {
                        None
                    };
                for mut evt in extra_3d {
                    if let Some(emb) = emb_layer_id.as_deref() {
                        match &mut evt {
                            digitaltwin_protocol::CanvasEvent::PlottingDiagnostic {
                                layer_id,
                                ..
                            }
                            | digitaltwin_protocol::CanvasEvent::FrustumEnter {
                                layer_id, ..
                            }
                            | digitaltwin_protocol::CanvasEvent::FrustumExit { layer_id, .. }
                            | digitaltwin_protocol::CanvasEvent::DistanceNear {
                                layer_id, ..
                            }
                            | digitaltwin_protocol::CanvasEvent::DistanceFar { layer_id, .. }
                                if layer_id.is_empty() =>
                            {
                                *layer_id = emb.to_owned();
                            }
                            _ => {}
                        }
                    }
                    state.outgoing_events.push(evt);
                }
                for diag in extra_fx {
                    state
                        .outgoing_events
                        .push(digitaltwin_protocol::CanvasEvent::FxDiagnostic {
                            layer_id: emb_layer_id.clone().unwrap_or_default(),
                            node_id: diag.node_id,
                            code: to_proto_fx_diag_code(diag.code),
                            message: diag.message,
                        });
                }
            }
            std::mem::take(&mut state.outgoing_events)
        };

        for evt in events_to_send {
            let bytes = encode_canvas_event(&evt);
            let payload = Uint8Array::from(bytes.as_slice());
            let _ = surface.on_event.call1(&JsValue::UNDEFINED, &payload);
        }
    }
}
