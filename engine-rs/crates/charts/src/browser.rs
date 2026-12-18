use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    rc::Rc,
    sync::OnceLock,
};

use bevy::{
    app::PanicHandlerPlugin,
    asset::{AssetMetaCheck, AssetPlugin, RenderAssetUsages},
    camera::RenderTarget,
    core_pipeline::tonemapping::Tonemapping,
    ecs::{
        self as bevy_ecs,
        system::{NonSendMarker, RunSystemOnce},
    },
    image::{ImageSampler, ImageSamplerDescriptor},
    prelude::*,
    render::{
        Render, RenderApp,
        render_resource::{Extent3d, TextureDimension, TextureFormat},
        sync_world::MainEntity,
        view::window::{ExtractedWindow, prepare_windows},
    },
    window::{CompositeAlphaMode, ExitCondition, PrimaryWindow, WindowRef},
};
use bevy_egui::{
    EguiContext, EguiContextSettings, EguiFullOutput, EguiGlobalSettings, EguiPlugin,
    EguiTextureHandle, EguiUserTextures, egui,
};
use js_sys::{Date, Promise};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use web_sys::HtmlCanvasElement;

use crate::{Chart, decode_chart, paint};
use digitaltwin_controls::{Control, decode_control};

static FONTS: OnceLock<egui::FontDefinitions> = OnceLock::new();
const STARTUP_TIMEOUT_MS: f64 = 8000.0;
type State = Rc<RefCell<Surface>>;

thread_local! {
    static STARTED: Cell<bool> = const { Cell::new(false) };
    static NEXT_ID: Cell<u32> = const { Cell::new(1) };
    static OPS: RefCell<Vec<CanvasOp>> = const { RefCell::new(Vec::new()) };
    static READY: RefCell<HashSet<Entity>> = RefCell::new(HashSet::new());
}

enum CanvasOp {
    Open {
        id: u32,
        canvas: HtmlCanvasElement,
        state: State,
    },
    Close(u32),
}

struct Surface {
    content: Content,
    window: Option<Entity>,
    pointer: Option<egui::Pos2>,
    clicked: bool,
    interaction: paint::ChartInteraction,
    press_origin: Option<egui::Pos2>,
    press_released: bool,
    started_at: f64,
    dirty: bool,
    last_frame: f64,
    size: (f32, f32, f32),
    shapes: Vec<egui::epaint::ClippedShape>,
    pending_images: HashMap<String, (u32, u32, Vec<u8>)>,
    textures: HashMap<String, (egui::TextureId, [f32; 2])>,
    owned_egui_textures: HashMap<String, egui::TextureHandle>,
    owned_user_images: HashMap<String, Handle<Image>>,
}

enum Content {
    Chart(Box<Chart>),
    Control(Control),
}

#[derive(Component)]
struct ChartCamera(u32);

#[derive(Default)]
struct Windows(HashMap<u32, (Entity, Entity, State)>);

/// Registers one independently editable chart on the page's Bevy device.
#[wasm_bindgen]
pub struct ChartCanvas {
    id: u32,
    state: State,
    canvas: HtmlCanvasElement,
    original_id: String,
}

impl Drop for ChartCanvas {
    fn drop(&mut self) {
        OPS.with_borrow_mut(|ops| ops.push(CanvasOp::Close(self.id)));
        self.canvas.set_id(&self.original_id);
    }
}

#[wasm_bindgen]
impl ChartCanvas {
    /// Provide the workspace's CJK font before creating chart canvases.
    ///
    /// # Errors
    /// Returns an error if the supplied data is not an OpenType font.
    pub fn register_font(bytes: Vec<u8>) -> Result<(), JsValue> {
        if bytes.len() < 12 || !bytes.starts_with(b"OTTO") {
            return Err(error("无效的图表字体"));
        }
        FONTS.get_or_init(|| crate::canvas_fonts(bytes));
        Ok(())
    }

    /// Attach a chart to an existing HTML canvas and wait for its Bevy surface.
    ///
    /// # Errors
    /// Returns an error for an invalid snapshot, a detached canvas, or GPU startup failure.
    pub async fn create(canvas: HtmlCanvasElement, bytes: Vec<u8>) -> Result<ChartCanvas, JsValue> {
        let model = decode_chart(&bytes).map_err(error)?;
        Self::create_surface(canvas, Content::Chart(Box::new(model))).await
    }

    /// Attach a control to the same Bevy device used by charts.
    ///
    /// # Errors
    /// Returns an error for an invalid snapshot, a detached canvas, or GPU startup failure.
    pub async fn create_control(
        canvas: HtmlCanvasElement,
        bytes: Vec<u8>,
    ) -> Result<ChartCanvas, JsValue> {
        let model = decode_control(&bytes).map_err(error)?;
        Self::create_surface(canvas, Content::Control(model)).await
    }

    /// Replace a chart snapshot without affecting other chart canvases.
    ///
    /// # Errors
    /// Returns an error if the incoming snapshot fails verification.
    pub fn update(&self, bytes: Vec<u8>) -> Result<(), JsValue> {
        let next = decode_chart(&bytes).map_err(error)?;
        let mut state = self.state.borrow_mut();
        let reset = match &state.content {
            Content::Chart(chart) => {
                next.layout != chart.layout
                    || !chart.is_animated() && next.is_animated()
                    || chart.sankey_entrance_changed(&next)
                    || chart.river_entrance_changed(&next)
                    || next.style.racing_play_revision != chart.style.racing_play_revision
            }
            Content::Control(_) => true,
        };
        if reset {
            state.interaction = paint::ChartInteraction::default();
            state.started_at = Date::now();
        }
        state.content = Content::Chart(Box::new(next));
        state.dirty = true;
        Ok(())
    }

    /// Registers an RGBA image decoded by the browser for this chart surface.
    ///
    /// Takes ownership of `rgba` directly across the WASM boundary so opaque images move into
    /// GPU-only `Assets<Image>` without extra copies or `ColorImage` premultiplication buffers.
    ///
    /// # Errors
    /// Returns an error if the dimensions do not match the RGBA bytes.
    pub fn register_image(
        &self,
        key: String,
        rgba: Vec<u8>,
        width: usize,
        height: usize,
    ) -> Result<(), JsValue> {
        let expected = width.checked_mul(height).and_then(|px| px.checked_mul(4));
        let (Ok(w), Ok(h)) = (u32::try_from(width), u32::try_from(height)) else {
            return Err(error("RGBA 尺寸超出范围"));
        };
        if w == 0 || h == 0 || expected != Some(rgba.len()) {
            return Err(error("RGBA 字节长度与尺寸不匹配"));
        }
        let mut surface = self.state.borrow_mut();
        surface.pending_images.insert(key, (w, h, rgba));
        surface.dirty = true;
        Ok(())
    }

    /// Replace the control snapshot while retaining its Bevy surface.
    ///
    /// # Errors
    /// Returns an error if the incoming snapshot fails verification.
    pub fn update_control(&self, bytes: Vec<u8>) -> Result<(), JsValue> {
        let next = decode_control(&bytes).map_err(error)?;
        let mut state = self.state.borrow_mut();
        state.content = Content::Control(next);
        state.dirty = true;
        Ok(())
    }

    /// Forward pointer input from the chart's existing hit target.
    pub fn pointer(&self, x: f32, y: f32, click: bool) {
        let mut surface = self.state.borrow_mut();
        surface.pointer = (x.is_finite() && y.is_finite()).then(|| egui::pos2(x, y));
        surface.clicked |= click;
        surface.dirty = true;
    }

    /// Forward an interactive pointer press, move, or release from the host canvas.
    pub fn drag_pointer(&self, x: f32, y: f32, pressed: bool, held: bool) {
        let mut surface = self.state.borrow_mut();
        let position = (x.is_finite() && y.is_finite()).then(|| egui::pos2(x, y));
        if pressed {
            surface.press_origin = position;
            surface.press_released = false;
        } else if !held && surface.press_origin.is_some() {
            if position.is_some() {
                surface.press_released = true;
            } else if !surface.press_released {
                surface.press_origin = None;
            }
        }
        if position.is_some() || !surface.press_released {
            surface.pointer = position;
        }
        surface.clicked |= pressed;
        surface.dirty = true;
    }
}

impl ChartCanvas {
    async fn create_surface(
        canvas: HtmlCanvasElement,
        content: Content,
    ) -> Result<ChartCanvas, JsValue> {
        console_error_panic_hook::set_once();
        let window = web_sys::window().ok_or_else(|| error("浏览器窗口不可用"))?;
        if !canvas.is_connected() || FONTS.get().is_none() {
            return Err(error("图表画布或字体未就绪"));
        }
        let id = NEXT_ID.with(|next| {
            let id = next.get();
            next.set(id.wrapping_add(1));
            id
        });
        let original_id = canvas.id();
        canvas.set_id(&format!("digitaltwin-chart-{id}"));
        let created = Date::now();
        let state = Rc::new(RefCell::new(Surface {
            content,
            window: None,
            pointer: None,
            clicked: false,
            interaction: paint::ChartInteraction::default(),
            press_origin: None,
            press_released: false,
            started_at: created,
            dirty: true,
            last_frame: 0.0,
            size: (0.0, 0.0, 1.0),
            shapes: Vec::new(),
            pending_images: HashMap::new(),
            textures: HashMap::new(),
            owned_egui_textures: HashMap::new(),
            owned_user_images: HashMap::new(),
        }));
        let chart = Self {
            id,
            state,
            canvas,
            original_id,
        };
        OPS.with_borrow_mut(|ops| {
            ops.push(CanvasOp::Open {
                id,
                canvas: chart.canvas.clone(),
                state: Rc::clone(&chart.state),
            })
        });
        start(&chart.canvas.id())?;

        loop {
            if chart
                .state
                .borrow()
                .window
                .is_some_and(|entity| READY.with_borrow(|ready| ready.contains(&entity)))
            {
                chart.canvas.set_tab_index(-1);
                return Ok(chart);
            }
            if !chart.canvas.is_connected() || Date::now() - created > STARTUP_TIMEOUT_MS {
                return Err(error("图表画布初始化超时"));
            }
            let next = Promise::new(&mut |resolve, reject| {
                if let Err(reason) = window.request_animation_frame(&resolve) {
                    let _ = reject.call1(&JsValue::UNDEFINED, &reason);
                }
            });
            JsFuture::from(next).await?;
        }
    }
}

fn error(message: impl AsRef<str>) -> JsValue {
    JsValue::from_str(message.as_ref())
}

fn start(first_canvas: &str) -> Result<(), JsValue> {
    if STARTED.with(Cell::get) {
        return Ok(());
    }
    let mut app = App::new();
    app.add_plugins(
        DefaultPlugins
            .set(AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            })
            .set(WindowPlugin {
                primary_window: Some(chart_window(format!("#{first_canvas}"))),
                exit_condition: ExitCondition::DontExit,
                ..default()
            })
            .disable::<PanicHandlerPlugin>(),
    );
    app.insert_resource(EguiGlobalSettings {
        auto_create_primary_context: false,
        enable_cursor_icon_updates: false,
        enable_ime: false,
        ..default()
    });
    app.add_plugins(EguiPlugin::default());
    app.add_plugins((crate::ChartCompositingPlugin, crate::ChartExportPlugin));
    app.world_mut().insert_non_send(Windows::default());
    app.add_systems(First, bind_canvases);
    app.add_systems(Update, paint_canvases);
    app.sub_app_mut(RenderApp)
        .add_systems(Render, ready_surfaces.after(prepare_windows));
    app.world_mut()
        .run_system_once(bind_canvases)
        .map_err(|reason| error(reason.to_string()))?;
    STARTED.with(|started| started.set(true));
    app.run();
    Ok(())
}

fn chart_window(selector: String) -> Window {
    let webgl2 = cfg!(all(feature = "webgl2", not(feature = "webgpu")));
    Window {
        title: "图表".into(),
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

fn bind_canvases(
    mut commands: Commands,
    mut windows: NonSendMut<Windows>,
    mut egui_user_textures: ResMut<EguiUserTextures>,
    primary: Query<(Entity, &Window), With<PrimaryWindow>>,
) {
    for op in OPS.with_borrow_mut(std::mem::take) {
        match op {
            CanvasOp::Open { id, canvas, state } => {
                if !canvas.is_connected() {
                    continue;
                }
                let selector = format!("#{}", canvas.id());
                let primary_window = primary.iter().find_map(|(entity, window)| {
                    (window.canvas.as_deref() == Some(&selector)).then_some(entity)
                });
                let window =
                    primary_window.unwrap_or_else(|| commands.spawn(chart_window(selector)).id());
                let mut context = EguiContext::default();
                if let Some(fonts) = FONTS.get() {
                    context.get_mut().set_fonts(fonts.clone());
                }
                let camera = commands
                    .spawn((
                        Camera2d,
                        Camera {
                            clear_color: ClearColorConfig::Custom(Color::NONE),
                            ..default()
                        },
                        RenderTarget::Window(WindowRef::Entity(window)),
                        Msaa::Off,
                        Tonemapping::None,
                        context,
                        EguiContextSettings {
                            run_manually: true,
                            enable_ime: false,
                            ..default()
                        },
                        ChartCamera(id),
                    ))
                    .id();
                state.borrow_mut().window = Some(window);
                windows.0.insert(id, (window, camera, state));
            }
            CanvasOp::Close(id) => {
                if let Some((window, camera, state)) = windows.0.remove(&id) {
                    let owned_handles = std::mem::take(&mut state.borrow_mut().owned_user_images);
                    for handle in owned_handles.into_values() {
                        egui_user_textures.remove_image(handle.id());
                    }
                    commands.entity(camera).despawn();
                    commands.entity(window).despawn();
                }
            }
        }
    }
}

fn ready_surfaces(_main_thread: NonSendMarker, surfaces: Query<(&MainEntity, &ExtractedWindow)>) {
    READY.with_borrow_mut(|ready| {
        ready.clear();
        ready.extend(surfaces.iter().filter_map(|(entity, window)| {
            window.swap_chain_texture_view.as_ref().map(|_| entity.id())
        }));
    });
}

fn paint_canvases(
    charts: NonSend<Windows>,
    windows: Query<&Window>,
    mut images: ResMut<Assets<Image>>,
    mut egui_user_textures: ResMut<EguiUserTextures>,
    mut cameras: Query<(&ChartCamera, &mut EguiContext, &mut EguiFullOutput)>,
) {
    let now = Date::now();
    for (camera, mut context, mut output) in &mut cameras {
        let Some((window, _, state)) = charts.0.get(&camera.0) else {
            continue;
        };
        let Ok(window) = windows.get(*window) else {
            continue;
        };
        let mut surface = state.borrow_mut();
        let size = (
            window.width().max(1.0),
            window.height().max(1.0),
            window.scale_factor(),
        );
        let animated = (matches!(&surface.content, Content::Chart(chart) if chart.is_animated())
            || surface.interaction.is_animating())
            && now - surface.last_frame >= 30.0;
        if !surface.dirty && !animated && surface.size == size {
            output.0 = Some(egui::FullOutput {
                shapes: surface.shapes.clone(),
                pixels_per_point: size.2,
                ..default()
            });
            continue;
        }

        let rect = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(size.0, size.1));
        let mut input = egui::RawInput {
            screen_rect: Some(rect),
            time: Some(now / 1000.0),
            ..default()
        };
        input
            .viewports
            .entry(egui::ViewportId::ROOT)
            .or_default()
            .native_pixels_per_point = Some(size.2);
        let pointer = surface
            .pointer
            .map(|p| egui::pos2(p.x * size.0, p.y * size.1));
        let clicked = std::mem::take(&mut surface.clicked);
        let elapsed = (now - surface.started_at) / 1000.0;
        let mut interaction = surface.interaction.clone();
        let elapsed = match &surface.content {
            Content::Chart(chart) if chart.layout == crate::ChartLayout::Stream => {
                interaction.animation_elapsed(chart, elapsed)
            }
            _ => elapsed,
        };
        let input_state = paint::ChartPointer {
            position: pointer,
            pressed: clicked,
            origin: surface
                .press_origin
                .map(|p| egui::pos2(p.x * size.0, p.y * size.1)),
            held: surface.press_origin.is_some(),
        };
        if std::mem::take(&mut surface.press_released) {
            surface.press_origin = None;
        }
        let ctx = context.get_mut();
        for (key, (width, height, rgba)) in std::mem::take(&mut surface.pending_images) {
            let tex_size = [width as f32, height as f32];
            if rgba.as_chunks::<4>().0.iter().all(|px| px[3] == 255) {
                let mut img = Image::new(
                    Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    TextureDimension::D2,
                    rgba,
                    TextureFormat::Rgba8UnormSrgb,
                    RenderAssetUsages::RENDER_WORLD,
                );
                img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor::linear());
                let handle = images.add(img);
                let tex_id = egui_user_textures.add_image(EguiTextureHandle::Weak(handle.id()));
                if let Some(prev) = surface.owned_user_images.insert(key.clone(), handle) {
                    egui_user_textures.remove_image(prev.id());
                }
                surface.owned_egui_textures.remove(&key);
                surface.textures.insert(key, (tex_id, tex_size));
            } else {
                if let Some(prev) = surface.owned_user_images.remove(&key) {
                    egui_user_textures.remove_image(prev.id());
                }
                let color_image = egui::ColorImage::from_rgba_unmultiplied(
                    [width as usize, height as usize],
                    &rgba,
                );
                let handle = ctx.load_texture(&key, color_image, egui::TextureOptions::LINEAR);
                let tex_id = handle.id();
                surface.textures.insert(key.clone(), (tex_id, tex_size));
                surface.owned_egui_textures.insert(key, handle);
            }
        }
        crate::compositing::set_transparent_surface(ctx);
        ctx.begin_pass(input);
        match &surface.content {
            Content::Chart(chart) => paint::draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                chart,
                rect,
                input_state,
                &mut interaction,
                paint::ChartTime {
                    elapsed,
                    unix_seconds: now / 1000.0,
                },
                Some(&surface.textures),
            ),
            Content::Control(control) => digitaltwin_controls::paint::draw(ctx, control, rect),
        }
        let frame = ctx.end_pass();
        surface.shapes.clone_from(&frame.shapes);
        surface.interaction = interaction;
        surface.size = size;
        surface.dirty = false;
        surface.last_frame = now;
        output.0 = Some(frame);
    }
}
