//! Cross-system 3D interaction and trigger event queue bridged to `DTEV` FlatBuffers.

use bevy::prelude::*;
use digitaltwin_protocol::{CanvasEvent, PlottingDiagnosticKind};

/// Pending 3D runtime event targeted at a specific canvas `slot`.
#[derive(Debug, Clone, PartialEq)]
pub struct Slot3dEvent {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Protocol event to encode as `DTEV` FlatBuffers.
    pub event: CanvasEvent,
}

/// Queue of 3D events emitted by ECS systems (markers, monomers, distance/frustum triggers)
/// and drained per slot by `twin_canvas.rs::paint_2d_overlays`.
#[derive(Resource, Default)]
pub struct Pending3dEvents(pub Vec<Slot3dEvent>);

impl Pending3dEvents {
    /// Appends an arbitrary [`CanvasEvent`] for `slot`.
    pub fn push(&mut self, slot: usize, event: CanvasEvent) {
        self.0.push(Slot3dEvent { slot, event });
    }

    /// Queues an `ObjectClicked` event (with optional hit point, button, and `monomer_id`).
    pub fn push_object_clicked(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        hit_point: Option<[f32; 3]>,
        button: Option<i8>,
        monomer_id: Option<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::ObjectClicked {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                hit_point,
                button,
                monomer_id,
            },
        );
    }

    /// Queues an `ObjectHoverEnter` event.
    pub fn push_object_hover_enter(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        monomer_id: Option<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::ObjectHoverEnter {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                monomer_id,
            },
        );
    }

    /// Queues an `ObjectHoverLeave` event.
    pub fn push_object_hover_leave(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        monomer_id: Option<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::ObjectHoverLeave {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                monomer_id,
            },
        );
    }

    /// Queues a `MarkerClicked` event.
    pub fn push_marker_clicked(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        marker_id: impl Into<String>,
        marker_key: Option<String>,
        marker_state: Option<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::MarkerClicked {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                marker_id: marker_id.into(),
                marker_key,
                marker_state,
            },
        );
    }

    /// Queues a `MarkerSelected` event.
    pub fn push_marker_selected(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        marker_id: impl Into<String>,
        marker_key: Option<String>,
        marker_state: Option<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::MarkerSelected {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                marker_id: marker_id.into(),
                marker_key,
                marker_state,
            },
        );
    }

    /// Queues a `MarkerDeselected` event.
    pub fn push_marker_deselected(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        marker_id: impl Into<String>,
        marker_key: Option<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::MarkerDeselected {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                marker_id: marker_id.into(),
                marker_key,
            },
        );
    }

    /// Queues a `DistanceNear` event.
    pub fn push_distance_near(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        distance_m: f32,
    ) {
        self.push(
            slot,
            CanvasEvent::DistanceNear {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                distance_m,
            },
        );
    }

    /// Queues a `DistanceFar` event.
    pub fn push_distance_far(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        distance_m: f32,
    ) {
        self.push(
            slot,
            CanvasEvent::DistanceFar {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                distance_m,
            },
        );
    }

    /// Queues a `FrustumEnter` event.
    pub fn push_frustum_enter(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::FrustumEnter {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
            },
        );
    }

    /// Queues a `FrustumExit` event.
    pub fn push_frustum_exit(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::FrustumExit {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
            },
        );
    }

    /// Queues a `CameraFocusNearVertical` event (`垂直方向靠近焦点时`).
    pub fn push_camera_focus_near_vertical(
        &mut self,
        slot: usize,
        camera_id: impl Into<String>,
        distance_m: f32,
        prev_distance_m: Option<f32>,
    ) {
        self.push(
            slot,
            CanvasEvent::CameraFocusNearVertical {
                camera_id: camera_id.into(),
                distance_m,
                prev_distance_m,
            },
        );
    }

    /// Queues a `CameraFocusFarVertical` event (`垂直方向远离焦点时`).
    pub fn push_camera_focus_far_vertical(
        &mut self,
        slot: usize,
        camera_id: impl Into<String>,
        distance_m: f32,
        prev_distance_m: Option<f32>,
    ) {
        self.push(
            slot,
            CanvasEvent::CameraFocusFarVertical {
                camera_id: camera_id.into(),
                distance_m,
                prev_distance_m,
            },
        );
    }

    /// Queues a `PlottingDiagnostic` (`E8`) event.
    pub fn push_plotting_diagnostic(
        &mut self,
        slot: usize,
        layer_id: impl Into<String>,
        node_id: impl Into<String>,
        code: PlottingDiagnosticKind,
        message: impl Into<String>,
    ) {
        self.push(
            slot,
            CanvasEvent::PlottingDiagnostic {
                layer_id: layer_id.into(),
                node_id: node_id.into(),
                code,
                message: message.into(),
            },
        );
    }

    /// Drains all pending events belonging to `slot` in FIFO order, keeping other slots intact.
    pub fn drain_for_slot(&mut self, slot: usize) -> Vec<CanvasEvent> {
        let mut drained = Vec::new();
        let mut remaining = Vec::with_capacity(self.0.len());
        for item in self.0.drain(..) {
            if item.slot == slot {
                drained.push(item.event);
            } else {
                remaining.push(item);
            }
        }
        self.0 = remaining;
        drained
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_3d_events_drains_per_slot_without_dropping_other_slots() {
        let mut queue = Pending3dEvents::default();
        queue.push_object_clicked(
            0,
            "twin-1",
            "bldg-1",
            Some([1.0, 2.0, 3.0]),
            Some(0),
            Some("m-7".to_owned()),
        );
        queue.push_marker_clicked(
            1,
            "twin-2",
            "mk-node",
            "mk-1",
            Some("k1".to_owned()),
            Some("alarm".to_owned()),
        );
        queue.push_distance_near(0, "twin-1", "bldg-1", 12.5);
        queue.push_frustum_enter(0, "twin-1", "bldg-1");
        queue.push_object_hover_enter(0, "twin-1", "bldg-1", None);
        queue.push_object_hover_leave(0, "twin-1", "bldg-1", None);
        queue.push_marker_selected(0, "twin-1", "mk-node", "mk-1", None, None);
        queue.push_marker_deselected(0, "twin-1", "mk-node", "mk-1", None);
        queue.push_distance_far(0, "twin-1", "bldg-1", 120.0);
        queue.push_frustum_exit(0, "twin-1", "bldg-1");

        let slot0 = queue.drain_for_slot(0);
        assert_eq!(slot0.len(), 9);
        assert!(matches!(
            &slot0[0],
            CanvasEvent::ObjectClicked {
                monomer_id: Some(m),
                ..
            } if m == "m-7"
        ));

        let slot1 = queue.drain_for_slot(1);
        assert_eq!(slot1.len(), 1);
        assert!(matches!(
            &slot1[0],
            CanvasEvent::MarkerClicked { marker_id, .. } if marker_id == "mk-1"
        ));
        assert!(queue.0.is_empty());
    }
}
