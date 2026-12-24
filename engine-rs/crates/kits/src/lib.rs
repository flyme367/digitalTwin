//! Typed `DTKT` kit snapshots and Bevy/egui painting for Shanhaibi kit widgets.

pub(crate) use digitaltwin_protocol::kit_generated;
mod model;
pub mod paint;
mod paint_controls;
pub mod paint_wastewater;
pub mod scene3d_bridge;

pub use model::{
    KitAlign, KitBorderStyle, KitButtonStateStyle, KitFillStyle, KitGradientStop, KitImageFit,
    KitItem, KitKind, KitNinePatch, KitOptFile, KitOptValue, KitPiece3d, KitScene3d, KitShapeKind,
    KitTabPosition, KitTableRow, KitTextStyle, KitVAlign, KitVisual,
    RADIAL_GRADIENT_ANGLE_SENTINEL, decode_kit, is_radial_gradient_angle,
};
pub use scene3d_bridge::{
    KitCameraIr, KitCameraKindIr, KitCameraPresetIr, KitMaterialIr, KitNode3dIr, KitNodeKindIr,
    KitScene3dIr, KitSceneSettingsIr, KitSkyIr, SUPPORTED_SCENE3D_PIECE_TYPES, extract_scene3d_ir,
    scene3d_cover_url, scene3d_should_load,
};

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use crate::{KitOptFile, KitOptValue, KitPiece3d, KitScene3d};

    #[test]
    fn scene3d_types_are_reexported_at_crate_root() {
        let file = KitOptFile {
            opt_type: "file".to_owned(),
            relative_path: "model.glb".to_owned(),
            element_path: String::new(),
            relative_dir: String::new(),
        };
        let piece = KitPiece3d {
            uid: Some("p1".to_owned()),
            name: Some("Piece".to_owned()),
            piece_type: "building".to_owned(),
            options: BTreeMap::from([("asset".to_owned(), KitOptValue::File(file))]),
            states_options: BTreeMap::new(),
            pieces: Vec::new(),
        };
        let scene = KitScene3d {
            widget_type: "widget.3d.city-builder".to_owned(),
            base_assets_url: Some("/kits/assets/".to_owned()),
            options: BTreeMap::new(),
            pieces: vec![piece],
        };
        assert_eq!(scene.pieces.len(), 1);
    }
}
