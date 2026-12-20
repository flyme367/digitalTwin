//! Typed media snapshots and Bevy/egui painting for dashboard media widgets.

pub(crate) use digitaltwin_protocol::media_generated;
mod model;
pub mod paint;
pub mod world_relief;

pub use media_generated::{MediaFit, MediaKind};
pub use model::{
    AnimKind, Arrows, BorderStyle, ButtonPosition, Media, MediaRuntime, MonitorProtocol,
    PdfButtonFontSpec, PlayMode, PostProcess, RtspTransport, decode_media, decode_media_runtime,
    has_media_source, same_texture_identity,
};
