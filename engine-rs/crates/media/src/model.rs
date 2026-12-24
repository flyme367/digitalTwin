//! Typed media snapshot and runtime state decoded from `DTMD` / `DTMR` FlatBuffers.

use flatbuffers::VerifierOptions;

use crate::media_generated::{self as wire, MediaFit, MediaKind};

const MAX_BYTES: usize = 1024 * 1024;
const MAX_URLS: usize = 128;
const MAX_TEXT: usize = 4096;

/// 山海鲸「后期」滤镜参数；像素处理在解码上传时由前端完成。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PostProcess {
    pub contrast: f32,
    pub saturate: f32,
    pub brightness: f32,
    pub hue: f32,
    pub blur: f32,
}

impl Default for PostProcess {
    fn default() -> Self {
        Self {
            contrast: 1.0,
            saturate: 1.0,
            brightness: 1.0,
            hue: 0.0,
            blur: 0.0,
        }
    }
}

/// 图片展示动画类型（None/旋转/闪烁）；轮播切换过渡用 Slide/Flip。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum AnimKind {
    #[default]
    None,
    Clockwise,
    CounterClockwise,
    Blink,
    Slide,
    Flip,
}

/// 轮播切换箭头显隐策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Arrows {
    Always,
    Hover,
    #[default]
    Never,
}

/// 切换按钮相对容器的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ButtonPosition {
    #[default]
    Inside,
    Outside,
}

/// 播放结束后再次触发播放的行为。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PlayMode {
    #[default]
    PauseResume,
    Restart,
}

/// 媒体边框样式（虚线/点状由引擎逐段绘制）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BorderStyle {
    #[default]
    Solid,
    Dashed,
    Dotted,
    None,
}

/// 监控流媒体协议。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MonitorProtocol {
    #[default]
    Hls,
    Rtsp,
    Rtmp,
    Flv,
}

/// RTSP 底层传输协议。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RtspTransport {
    Udp,
    #[default]
    Tcp,
    UdpMulticast,
    Http,
}

/// PDF 翻页按钮字体。
#[derive(Debug, Clone, PartialEq)]
pub struct PdfButtonFontSpec {
    pub family: String,
    pub size: f32,
    pub color: u32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
}

impl Default for PdfButtonFontSpec {
    fn default() -> Self {
        Self {
            family: String::new(),
            size: 30.0,
            color: 0xffff_ffff,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
        }
    }
}

/// 静态配置快照；瞬态由 [`MediaRuntime`] 低频推送。
#[derive(Debug, Clone)]
pub struct Media {
    pub kind: MediaKind,
    pub fit: MediaFit,
    pub src_urls: Vec<String>,
    pub selected_url: String,
    pub selected_fit: MediaFit,
    pub post_process: PostProcess,
    pub transparent_black: bool,
    pub autoplay: bool,
    pub loop_playback: bool,
    pub loop_start: f32,
    pub start_time: f32,
    pub volume: f32,
    pub playback_rate: f32,
    pub muted: bool,
    pub hide_controls: bool,
    pub play_mode: PlayMode,
    pub allow_zoom: bool,
    pub original_size: bool,
    pub show_selected: bool,
    pub play_animation: bool,
    pub anim_kind: AnimKind,
    /// Index into the shared easing table (see `paint::media_ease`).
    pub easing: usize,
    pub anim_delay: f32,
    pub anim_duration: f32,
    pub anim_loop: bool,
    pub anim_interval: f32,
    /// 0 = plain stack, 1 = card stack.
    pub card_style: bool,
    /// 0 = horizontal, 1 = vertical.
    pub vertical: bool,
    pub side_opacity: f32,
    pub indicator_enabled: bool,
    pub button_position: ButtonPosition,
    pub button_width: f32,
    pub button_height: f32,
    pub button_color: u32,
    pub button_radius: f32,
    pub arrows: Arrows,
    pub prev_arrow_url: String,
    pub next_arrow_url: String,
    pub playing: bool,
    pub current_sec: f32,
    pub duration_sec: f32,
    pub index: usize,
    pub count: usize,
    // ---- 监控 ----
    pub protocol: MonitorProtocol,
    pub rtsp_transport: RtspTransport,
    pub h265: bool,
    pub limit_resolution: bool,
    pub monitor_scale_w: f32,
    pub monitor_scale_h: f32,
    pub no_buffer: bool,
    pub show_controls: bool,
    pub destroy_delay: f32,
    pub keep_stream_when_hidden: bool,
    pub load_timeout: f32,
    pub auto_size: bool,
    // ---- 基础 PDF ----
    pub loading_color: u32,
    pub pdf_button_size: f32,
    pub button_font: Option<PdfButtonFontSpec>,
    pub click_next: bool,
    // ---- 边框/背景/响应式 ----
    pub border_style: BorderStyle,
    pub background_url: String,
    /// 背景图填充：0 拉伸 1 平铺 2 不填充。
    pub background_fit: u8,
    pub background_blur: f32,
    /// 响应式布局（存储字段，引擎不消费）。
    pub responsive_x: u8,
    pub responsive_y: u8,
    pub show_border: bool,
    pub show_background: bool,
    pub use_nine_patch: bool,
    /// `[top, right, bottom, left]` 点九切分边距（px）。
    pub nine_patch: [f32; 4],
}

impl Default for Media {
    fn default() -> Self {
        Self {
            kind: MediaKind::Image,
            fit: MediaFit::Stretch,
            src_urls: Vec::new(),
            selected_url: String::new(),
            selected_fit: MediaFit::Stretch,
            post_process: PostProcess::default(),
            transparent_black: false,
            autoplay: true,
            loop_playback: true,
            loop_start: 0.0,
            start_time: 0.0,
            volume: 100.0,
            playback_rate: 1.0,
            muted: true,
            hide_controls: false,
            play_mode: PlayMode::PauseResume,
            allow_zoom: false,
            original_size: false,
            show_selected: false,
            play_animation: false,
            anim_kind: AnimKind::None,
            easing: 0,
            anim_delay: 1.0,
            anim_duration: 1.0,
            anim_loop: false,
            anim_interval: 0.0,
            card_style: false,
            vertical: false,
            side_opacity: 100.0,
            indicator_enabled: true,
            button_position: ButtonPosition::Inside,
            button_width: 30.0,
            button_height: 10.0,
            button_color: 0xffff_ffff,
            button_radius: 0.0,
            arrows: Arrows::Never,
            prev_arrow_url: String::new(),
            next_arrow_url: String::new(),
            playing: false,
            current_sec: 0.0,
            duration_sec: 0.0,
            index: 0,
            count: 0,
            protocol: MonitorProtocol::Hls,
            rtsp_transport: RtspTransport::Tcp,
            h265: false,
            limit_resolution: false,
            monitor_scale_w: 1920.0,
            monitor_scale_h: -1.0,
            no_buffer: true,
            show_controls: false,
            destroy_delay: 20.0,
            keep_stream_when_hidden: false,
            load_timeout: 5.0,
            auto_size: false,
            loading_color: 0x3333_33ff,
            pdf_button_size: 30.0,
            button_font: None,
            click_next: false,
            border_style: BorderStyle::Solid,
            background_url: String::new(),
            background_fit: 1,
            background_blur: 0.0,
            responsive_x: 0,
            responsive_y: 0,
            show_border: false,
            show_background: false,
            use_nine_patch: false,
            nine_patch: [10.0, 10.0, 10.0, 10.0],
        }
    }
}

/// 解码器低频推送的实时状态（播放进度、轮播页码、过渡进度、图片缩放平移）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MediaRuntime {
    pub playing: bool,
    pub current_sec: f32,
    pub duration_sec: f32,
    pub muted: bool,
    pub volume: f32,
    pub index: usize,
    pub from_index: usize,
    /// 0..1 过渡进度；负值表示无过渡。
    pub transition: f32,
    pub zoom: f32,
    pub pan_x: f32,
    pub pan_y: f32,
    pub selected: bool,
    /// PDF 当前页 / 总页数。
    pub page: usize,
    pub pages: usize,
}

impl Default for MediaRuntime {
    fn default() -> Self {
        Self {
            playing: false,
            current_sec: 0.0,
            duration_sec: 0.0,
            muted: false,
            volume: 100.0,
            index: 0,
            from_index: 0,
            transition: -1.0,
            zoom: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            selected: false,
            page: 1,
            pages: 0,
        }
    }
}

fn text(value: Option<&str>) -> String {
    value.unwrap_or_default().chars().take(MAX_TEXT).collect()
}

fn finite(value: f32, fallback: f32) -> f32 {
    if value.is_finite() { value } else { fallback }
}

/// Verify and decode a bounded `DTMD` FlatBuffers media snapshot.
///
/// # Errors
/// Returns an error when the buffer or its media kind is invalid.
pub fn decode_media(bytes: &[u8]) -> Result<Media, String> {
    if !(8..=MAX_BYTES).contains(&bytes.len()) || !wire::media_snapshot_buffer_has_identifier(bytes)
    {
        return Err("无效的 DTMD 媒体快照".into());
    }
    digitaltwin_protocol::validate_dtmd_blob(bytes).map_err(|err| err.to_string())?;
    let options = VerifierOptions {
        max_depth: 8,
        max_tables: MAX_URLS + 1,
        max_apparent_size: MAX_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = wire::root_as_media_snapshot_with_opts(&options, bytes)
        .map_err(|error| format!("无效的媒体数据：{error}"))?;
    if snapshot.kind().variant_name().is_none() {
        return Err("无法识别媒体类型".into());
    }

    let default = Media::default();
    let post = snapshot.post_process();
    let post_process = post.map_or(default.post_process, |p| {
        let non_negative = |value: f32, fallback: f32| {
            if value.is_finite() && value >= 0.0 {
                value
            } else {
                fallback
            }
        };
        PostProcess {
            contrast: non_negative(p.contrast(), 1.0).clamp(0.0, 10.0),
            saturate: non_negative(p.saturate(), 1.0).clamp(0.0, 100.0),
            brightness: non_negative(p.brightness(), 1.0).clamp(0.0, 100.0),
            hue: finite(p.hue(), 0.0).clamp(-360.0, 360.0),
            blur: finite(p.blur(), 0.0).clamp(0.0, 100.0),
        }
    });

    let fit = match snapshot.fit() {
        MediaFit::Contain => MediaFit::Contain,
        MediaFit::Cover => MediaFit::Cover,
        MediaFit::Tile => MediaFit::Tile,
        _ => MediaFit::Stretch,
    };
    let anim_kind = match snapshot.anim_type() {
        wire::MediaAnim::Clockwise => AnimKind::Clockwise,
        wire::MediaAnim::CounterClockwise => AnimKind::CounterClockwise,
        wire::MediaAnim::Blink => AnimKind::Blink,
        wire::MediaAnim::Slide => AnimKind::Slide,
        wire::MediaAnim::Flip => AnimKind::Flip,
        _ => AnimKind::None,
    };

    Ok(Media {
        kind: snapshot.kind(),
        fit,
        src_urls: snapshot
            .src_urls()
            .into_iter()
            .flatten()
            .take(MAX_URLS)
            .map(|url| text(Some(url)))
            .filter(|url| !url.is_empty())
            .collect(),
        selected_url: text(snapshot.selected_url()),
        selected_fit: match snapshot.selected_fit() {
            MediaFit::Contain => MediaFit::Contain,
            MediaFit::Cover => MediaFit::Cover,
            _ => MediaFit::Stretch,
        },
        post_process,
        transparent_black: snapshot.transparent_black(),
        autoplay: snapshot.autoplay(),
        loop_playback: snapshot.loop_playback(),
        loop_start: finite(snapshot.loop_start(), 0.0).clamp(0.0, 36_000.0),
        start_time: finite(snapshot.start_time(), 0.0).clamp(0.0, 36_000.0),
        volume: finite(snapshot.volume(), 100.0).clamp(0.0, 100.0),
        playback_rate: finite(snapshot.playback_rate(), 1.0).clamp(0.25, 4.0),
        muted: snapshot.muted(),
        hide_controls: snapshot.hide_controls(),
        play_mode: match snapshot.play_mode() {
            wire::PlayMode::Restart => PlayMode::Restart,
            _ => PlayMode::PauseResume,
        },
        allow_zoom: snapshot.allow_zoom(),
        original_size: snapshot.original_size(),
        show_selected: snapshot.show_selected(),
        play_animation: snapshot.play_animation(),
        anim_kind,
        easing: (snapshot.easing() as usize).min(9),
        anim_delay: finite(snapshot.anim_delay(), 1.0).clamp(0.0, 60.0),
        anim_duration: finite(snapshot.anim_duration(), 1.0).clamp(0.1, 60.0),
        anim_loop: snapshot.anim_loop(),
        anim_interval: finite(snapshot.anim_interval(), 0.0).clamp(0.0, 60.0),
        card_style: snapshot.display_style() == 1,
        vertical: snapshot.direction() == 1,
        side_opacity: finite(snapshot.side_opacity(), 100.0).clamp(0.0, 100.0),
        indicator_enabled: snapshot.indicator_enabled(),
        button_position: match snapshot.button_position() {
            wire::ButtonPosition::Outside => ButtonPosition::Outside,
            _ => ButtonPosition::Inside,
        },
        button_width: finite(snapshot.button_width(), 30.0).clamp(4.0, 200.0),
        button_height: finite(snapshot.button_height(), 10.0).clamp(4.0, 200.0),
        button_color: snapshot.button_color(),
        button_radius: finite(snapshot.button_radius(), 0.0).clamp(0.0, 100.0),
        arrows: match snapshot.arrows() {
            wire::MediaArrows::Hover => Arrows::Hover,
            wire::MediaArrows::Always => Arrows::Always,
            _ => Arrows::Never,
        },
        prev_arrow_url: text(snapshot.prev_arrow_url()),
        next_arrow_url: text(snapshot.next_arrow_url()),
        playing: snapshot.playing(),
        current_sec: finite(snapshot.current_sec(), 0.0).max(0.0),
        duration_sec: finite(snapshot.duration_sec(), 0.0).max(0.0),
        index: snapshot.index() as usize,
        count: snapshot.count() as usize,
        protocol: match snapshot.protocol() {
            1 => MonitorProtocol::Rtsp,
            2 => MonitorProtocol::Rtmp,
            3 => MonitorProtocol::Flv,
            _ => MonitorProtocol::Hls,
        },
        rtsp_transport: match snapshot.rtsp_transport() {
            0 => RtspTransport::Udp,
            2 => RtspTransport::UdpMulticast,
            3 => RtspTransport::Http,
            _ => RtspTransport::Tcp,
        },
        h265: snapshot.h265(),
        limit_resolution: snapshot.limit_resolution(),
        monitor_scale_w: finite(snapshot.monitor_scale_w(), 1920.0).clamp(0.0, 7680.0),
        monitor_scale_h: finite(snapshot.monitor_scale_h(), -1.0).clamp(-1.0, 4320.0),
        no_buffer: snapshot.no_buffer(),
        show_controls: snapshot.show_controls(),
        destroy_delay: finite(snapshot.destroy_delay(), 20.0).clamp(0.0, 3600.0),
        keep_stream_when_hidden: snapshot.keep_stream_when_hidden(),
        load_timeout: finite(snapshot.load_timeout(), 5.0).clamp(1.0, 120.0),
        auto_size: snapshot.auto_size(),
        loading_color: snapshot.loading_color(),
        pdf_button_size: finite(snapshot.pdf_button_size(), 30.0).clamp(16.0, 120.0),
        button_font: snapshot.button_font().map(|f| PdfButtonFontSpec {
            family: text(f.family()),
            size: finite(f.size(), 30.0).clamp(8.0, 72.0),
            color: f.color(),
            bold: f.bold(),
            italic: f.italic(),
            underline: f.underline(),
            strike: f.strike(),
        }),
        click_next: snapshot.click_next(),
        border_style: match snapshot.border_style() {
            wire::BorderStyle::Dashed => BorderStyle::Dashed,
            wire::BorderStyle::Dotted => BorderStyle::Dotted,
            wire::BorderStyle::None => BorderStyle::None,
            _ => BorderStyle::Solid,
        },
        background_url: text(snapshot.background_url()),
        background_fit: snapshot.background_fit().min(2),
        background_blur: finite(snapshot.background_blur(), 0.0).clamp(0.0, 40.0),
        responsive_x: snapshot.responsive_x().min(4),
        responsive_y: snapshot.responsive_y().min(4),
        show_border: snapshot.show_border(),
        show_background: snapshot.show_background(),
        use_nine_patch: snapshot.use_nine_patch(),
        nine_patch: [
            finite(snapshot.nine_patch_top(), 10.0).clamp(0.0, 4096.0),
            finite(snapshot.nine_patch_right(), 10.0).clamp(0.0, 4096.0),
            finite(snapshot.nine_patch_bottom(), 10.0).clamp(0.0, 4096.0),
            finite(snapshot.nine_patch_left(), 10.0).clamp(0.0, 4096.0),
        ],
    })
}

/// Verify and decode a bounded `DTMR` runtime push.
///
/// # Errors
/// Returns an error when the buffer fails verification.
pub fn decode_media_runtime(bytes: &[u8]) -> Result<MediaRuntime, String> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("无效的 DTMR 媒体运行时".into());
    }
    let options = VerifierOptions {
        max_depth: 4,
        max_tables: 1,
        max_apparent_size: MAX_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = flatbuffers::root_with_opts::<wire::MediaRuntime>(&options, bytes)
        .map_err(|error| format!("无效的媒体运行时数据：{error}"))?;
    Ok(MediaRuntime {
        playing: snapshot.playing(),
        current_sec: finite(snapshot.current_sec(), 0.0).max(0.0),
        duration_sec: finite(snapshot.duration_sec(), 0.0).max(0.0),
        muted: snapshot.muted(),
        volume: finite(snapshot.volume(), 100.0).clamp(0.0, 100.0),
        index: snapshot.index() as usize,
        from_index: snapshot.from_index() as usize,
        transition: if snapshot.transition().is_finite() {
            snapshot.transition().clamp(-1.0, 1.0)
        } else {
            -1.0
        },
        zoom: finite(snapshot.zoom(), 1.0).clamp(0.25, 8.0),
        pan_x: finite(snapshot.pan_x(), 0.0).clamp(-4096.0, 4096.0),
        pan_y: finite(snapshot.pan_y(), 0.0).clamp(-4096.0, 4096.0),
        selected: snapshot.selected(),
        page: (snapshot.page() as usize).max(1),
        pages: snapshot.pages() as usize,
    })
}

/// Whether `media` carries a real user or sample media source to render.
#[must_use]
pub fn has_media_source(media: &Media) -> bool {
    match media.kind {
        MediaKind::Carousel | MediaKind::CarouselVideo => !media.src_urls.is_empty(),
        _ => !media.src_urls.is_empty() || !media.selected_url.is_empty(),
    }
}

/// Whether the two media snapshots render the same texture slots, so callers can
/// skip re-uploading pixels when only presentation fields change.
#[must_use]
pub fn same_texture_identity(a: &Media, b: &Media) -> bool {
    a.kind == b.kind
        && a.src_urls == b.src_urls
        && a.selected_url == b.selected_url
        && a.prev_arrow_url == b.prev_arrow_url
        && a.next_arrow_url == b.next_arrow_url
        && a.background_url == b.background_url
        && a.post_process == b.post_process
        && a.transparent_black == b.transparent_black
}

#[cfg(test)]
mod tests {
    use super::*;
    use flatbuffers::FlatBufferBuilder;
    use wire::{MediaRuntime as RuntimeWire, MediaRuntimeArgs, MediaSnapshot, MediaSnapshotArgs};

    fn encode_sample(mut fbb: FlatBufferBuilder<'_>) -> Vec<u8> {
        let url = fbb.create_string("resources/示例.svg");
        let urls = fbb.create_vector(&[url]);
        let post = wire::PostProcess::new(1.0, 1.0, 1.0, 0.0, 0.0);
        let root = MediaSnapshot::create(
            &mut fbb,
            &MediaSnapshotArgs {
                kind: wire::MediaKind::Image,
                fit: wire::MediaFit::Contain,
                src_urls: Some(urls),
                post_process: Some(&post),
                loop_playback: false,
                side_opacity: 60.0,
                ..Default::default()
            },
        );
        wire::finish_media_snapshot_buffer(&mut fbb, root);
        fbb.finished_data().to_vec()
    }

    #[test]
    fn decodes_dtmd_snapshot_into_typed_media() {
        let bytes = encode_sample(FlatBufferBuilder::new());
        let media = decode_media(&bytes).expect("decode");
        assert_eq!(media.kind, MediaKind::Image);
        assert_eq!(media.fit, MediaFit::Contain);
        assert_eq!(media.src_urls, vec!["resources/示例.svg"]);
        assert_eq!(media.post_process, PostProcess::default());
        assert!(!media.loop_playback);
        assert_eq!(media.side_opacity, 60.0);
        assert!(has_media_source(&media));
    }

    #[test]
    fn rejects_non_dtmd_buffers() {
        assert!(decode_media(b"NOT_A_FLATBUFFER").is_err());
        assert!(decode_media(&[]).is_err());
    }

    #[test]
    fn roundtrips_runtime_push() {
        let mut fbb = FlatBufferBuilder::new();
        let root = RuntimeWire::create(
            &mut fbb,
            &MediaRuntimeArgs {
                playing: true,
                current_sec: 4.5,
                duration_sec: 12.0,
                muted: false,
                volume: 60.0,
                index: 2,
                from_index: 1,
                transition: 0.5,
                zoom: 1.5,
                pan_x: 4.0,
                pan_y: -2.0,
                selected: true,
                page: 2,
                pages: 3,
            },
        );
        fbb.finish_minimal(root);
        let runtime = decode_media_runtime(fbb.finished_data()).expect("decode");
        assert_eq!(
            runtime,
            MediaRuntime {
                playing: true,
                current_sec: 4.5,
                duration_sec: 12.0,
                muted: false,
                volume: 60.0,
                index: 2,
                from_index: 1,
                transition: 0.5,
                zoom: 1.5,
                pan_x: 4.0,
                pan_y: -2.0,
                selected: true,
                page: 2,
                pages: 3,
            }
        );
    }

    #[test]
    fn texture_identity_ignores_presentation_only_fields() {
        let a = Media {
            src_urls: vec!["a.png".into()],
            ..Default::default()
        };
        let mut b = a.clone();
        b.hide_controls = true;
        b.volume = 12.0;
        assert!(same_texture_identity(&a, &b));
        b.src_urls = vec!["b.png".into()];
        assert!(!same_texture_identity(&a, &b));
        let mut c = a.clone();
        c.background_url = "bg.png".into();
        assert!(!same_texture_identity(&a, &c));
    }

    #[test]
    fn post_process_preserves_zero_and_falls_back_for_negative() {
        let mut fbb = FlatBufferBuilder::new();
        let post = wire::PostProcess::new(-1.0, 0.0, 0.0, 90.0, 4.0);
        let root = MediaSnapshot::create(
            &mut fbb,
            &MediaSnapshotArgs {
                kind: wire::MediaKind::Video,
                post_process: Some(&post),
                ..Default::default()
            },
        );
        wire::finish_media_snapshot_buffer(&mut fbb, root);
        let media = decode_media(fbb.finished_data()).expect("decode");
        assert_eq!(media.post_process.contrast, 1.0);
        assert_eq!(media.post_process.saturate, 0.0);
        assert_eq!(media.post_process.brightness, 0.0);
        assert_eq!(media.post_process.hue, 90.0);
        assert_eq!(media.post_process.blur, 4.0);
        assert_ne!(media.post_process.hue, 0.0);
    }

    #[test]
    fn decode_media_rejects_unsafe_urls_and_allows_rtsp_rtmp_streams() {
        let make_dtmd = |url: &str| -> Vec<u8> {
            let mut fbb = FlatBufferBuilder::new();
            let u = fbb.create_string(url);
            let urls = fbb.create_vector(&[u]);
            let root = MediaSnapshot::create(
                &mut fbb,
                &MediaSnapshotArgs {
                    kind: wire::MediaKind::Monitor,
                    src_urls: Some(urls),
                    ..Default::default()
                },
            );
            wire::finish_media_snapshot_buffer(&mut fbb, root);
            fbb.finished_data().to_vec()
        };

        assert!(decode_media(&make_dtmd("rtsp://cam.local:554/stream")).is_ok());
        assert!(decode_media(&make_dtmd("rtmp://live.example.com/app/stream")).is_ok());
        assert!(decode_media(&make_dtmd("ws://live.example.com:8080/cam.flv")).is_ok());
        assert!(decode_media(&make_dtmd("wss://live.example.com/cam.flv")).is_ok());
        assert!(decode_media(&make_dtmd("ws://")).is_ok());
        assert!(decode_media(&make_dtmd("dt-media://a1b2c3-d4e5.png")).is_ok());
        assert!(decode_media(&make_dtmd("dt-media://..")).is_err());
        assert!(decode_media(&make_dtmd("dt-media://a/b")).is_err());
        assert!(decode_media(&make_dtmd("ws://bad host/cam.flv")).is_err());
        assert!(decode_media(&make_dtmd("javascript:alert(1)")).is_err());
        assert!(decode_media(&make_dtmd("data:image/svg+xml,<svg/>")).is_err());
        assert!(decode_media(&make_dtmd("data:image/png;charset=utf-8,xss")).is_err());
        assert!(decode_media(&make_dtmd("https://example.com/%2e%2e/secret.png")).is_err());
    }
}
