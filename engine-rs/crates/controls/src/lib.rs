//! Typed control snapshots and Bevy/egui painting for dashboard controls.

pub(crate) use digitaltwin_protocol::control_generated;
mod model;
pub mod paint;

pub use control_generated::ControlKind;
pub use model::{Control, Item, decode_control};
