//! Type-safe official ShanHaiBi v4.7.14 6-category Model (`模型`) taxonomy and derived sub-roles.
//!
//! Mirrors `twinModelRoleRegistry.ts` across the Rust/Bevy rendering boundary with zero stringly-typed
//! ad-hoc predicates (`type-enum-states`, `type-no-stringly`, `pat-exhaustive-enum`).

use digitaltwin_scene::{TwinNodeKind, TwinSceneNode};

use crate::node_props::{prop_bool_opt, prop_str};

/// The 6 top-level official ShanHaiBi Manual Model (`模型`) categories in Figure 1 order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OfficialModelCategory {
    /// `场景模型` (`gltf`): whole-scene or externally imported `.glb`/`.gltf`/`.obj`/`.stl`/splat root.
    SceneModel,
    /// `网格模型` (`mesh`): standalone geometric mesh with independent material and 3-group spatial checks.
    Mesh,
    /// `网格模型实例` (`thin-instance`): hardware GPU-instanced mesh sharing source geometry & material.
    MeshInstance,
    /// `模型组` (`transform-node`): hierarchical spatial transform container.
    ModelGroup,
    /// `库模型` (`model-manager-v2`): built-in reusable catalog/kit asset manager & placed pieces.
    LibraryModel,
    /// `植被笔刷` (`tree-manager`): high-density multi-species foliage brush & container.
    VegetationBrush,
}

impl OfficialModelCategory {
    /// Canonical Chinese title from the official manual (`场景模型` .. `植被笔刷`).
    #[must_use]
    pub const fn official_label(self) -> &'static str {
        match self {
            Self::SceneModel => "场景模型",
            Self::Mesh => "网格模型",
            Self::MeshInstance => "网格模型实例",
            Self::ModelGroup => "模型组",
            Self::LibraryModel => "库模型",
            Self::VegetationBrush => "植被笔刷",
        }
    }
}

/// Fine-grained runtime & inspector role across the 6 official Model categories and 5 derived sub-nodes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OfficialModelRole {
    /// `场景模型` (`gltfModel` root, excluding `library-piece` children).
    SceneModel,
    /// `网格模型` (`mesh`).
    Mesh,
    /// `网格模型实例` (`thin-instance` / `InstancedMesh`).
    MeshInstance,
    /// `源网格组` (`source-mesh-group` container under which `thin-instance` peers live).
    SourceMeshGroup,
    /// `模型组` (`transform-node`).
    ModelGroup,
    /// `库模型` (`model-manager-v2` root manager).
    LibraryManager,
    /// `库模型实例` (`library-piece` placed child under `LibraryManager`).
    LibraryPiece,
    /// `内联库高性能模型` (`library-inline-mesh` shared source mesh under `LibraryManager`).
    LibraryInlineMesh,
    /// `模型路径` (`model-path` procedural curve/line distribution child).
    ModelPath,
    /// `圈地` (`enclosure` spline container group such as `铁轨`).
    Enclosure,
    /// `围墙` (`enclosure-wall` tiled/swept glTF child under `Enclosure`).
    EnclosureWall,
    /// `植被` (`vegetation-container` shared top-level foliage folder).
    VegetationContainer,
    /// `植被笔刷` (`tree-manager` / `VegetationBrush` species distributor).
    VegetationBrush,
}

impl OfficialModelRole {
    /// Maps each fine-grained role back to its owning top-level [`OfficialModelCategory`].
    #[must_use]
    pub const fn category(self) -> OfficialModelCategory {
        match self {
            Self::SceneModel => OfficialModelCategory::SceneModel,
            Self::Mesh => OfficialModelCategory::Mesh,
            Self::MeshInstance | Self::SourceMeshGroup => OfficialModelCategory::MeshInstance,
            Self::ModelGroup => OfficialModelCategory::ModelGroup,
            Self::LibraryManager
            | Self::LibraryPiece
            | Self::LibraryInlineMesh
            | Self::ModelPath
            | Self::Enclosure
            | Self::EnclosureWall => OfficialModelCategory::LibraryModel,
            Self::VegetationContainer | Self::VegetationBrush => {
                OfficialModelCategory::VegetationBrush
            }
        }
    }

    /// Canonical Chinese role label matching `MODEL_ROLE_DEFINITIONS` in `twinModelRoleRegistry.ts`.
    #[must_use]
    pub const fn official_label(self) -> &'static str {
        match self {
            Self::SceneModel => "场景模型",
            Self::Mesh => "网格模型",
            Self::MeshInstance => "网格模型实例",
            Self::SourceMeshGroup => "源网格组",
            Self::ModelGroup => "模型组",
            Self::LibraryManager => "库模型",
            Self::LibraryPiece => "库模型实例",
            Self::LibraryInlineMesh => "内联库高性能模型",
            Self::ModelPath => "模型路径",
            Self::Enclosure => "圈地",
            Self::EnclosureWall => "围墙",
            Self::VegetationContainer => "植被",
            Self::VegetationBrush => "植被笔刷",
        }
    }

    /// Returns `true` when nodes of this role can act as `RoomVolume` camera-containment triggers.
    #[must_use]
    pub const fn supports_room_volume(self) -> bool {
        matches!(
            self,
            Self::Mesh
                | Self::SceneModel
                | Self::MeshInstance
                | Self::ModelGroup
                | Self::LibraryPiece
        )
    }

    /// Returns `true` when `Alt + drag` duplication is permitted (`gewaktfaernrm9wb`).
    #[must_use]
    pub const fn allows_alt_clone(self) -> bool {
        matches!(self, Self::Mesh | Self::MeshInstance | Self::LibraryPiece)
    }
}

/// Returns `true` when `node` is an expanded GLTF sub-mesh proxy (`gltfSubMesh == true`) whose
/// geometry is already rendered inside its ancestor `GltfModel` scene hierarchy.
#[must_use]
pub fn is_gltf_submesh_proxy_node(node: &TwinSceneNode) -> bool {
    prop_bool_opt(node, &["gltfSubMesh"]) == Some(true)
}

/// Returns `true` when `node` is eligible to host a [`super::RoomVolume`] culling box (`F9.5`),
/// excluding non-model helper pseudo-nodes (`decal`, `animation`, `physics-constraint`, `walk-patrol`).
#[must_use]
pub fn can_node_host_room_volume(node: &TwinSceneNode) -> bool {
    if !matches!(
        node.kind,
        TwinNodeKind::Primitive
            | TwinNodeKind::GltfModel
            | TwinNodeKind::InstancedMesh
            | TwinNodeKind::TransformGroup
    ) {
        return false;
    }
    if let Some(piece) = prop_str(node, &["kitPieceType"])
        && matches!(
            piece,
            "decal" | "animation" | "physics-constraint" | "walk-patrol"
        )
    {
        return false;
    }
    true
}

fn is_non_model_domain_node(node: &TwinSceneNode) -> bool {
    if prop_bool_opt(node, &["isMap3d"]) == Some(true)
        || prop_bool_opt(node, &["isMap3dChild"]) == Some(true)
    {
        return true;
    }
    if let Some(piece) = prop_str(node, &["kitPieceType"])
        && (piece.starts_with("map3d")
            || piece.starts_with("plot-")
            || matches!(
                piece,
                "decal"
                    | "water"
                    | "ground"
                    | "sky-dome"
                    | "animation"
                    | "physics-constraint"
                    | "walk-patrol"
            ))
    {
        return true;
    }
    false
}

/// Classifies `node` into its canonical [`OfficialModelRole`], or `None` if `node` belongs to
/// another 3D domain (`GIS`, `3D地图`, `水面`, `全景天空`, `特效`, `标绘`, `灯光`, etc.).
#[must_use]
pub fn classify_official_model_role(
    node: &TwinSceneNode,
    all_nodes: &[TwinSceneNode],
) -> Option<OfficialModelRole> {
    if node.id.starts_with("__") || is_non_model_domain_node(node) {
        return None;
    }

    let piece = prop_str(node, &["kitPieceType"]).unwrap_or("");
    let model_role = prop_str(node, &["modelRole"]).unwrap_or("");

    if matches!(piece, "vegetation-container" | "vegetation-group")
        || matches!(model_role, "vegetation-container" | "vegetation-group")
        || prop_str(node, &["folderRole"]) == Some("vegetation")
    {
        return Some(OfficialModelRole::VegetationContainer);
    }
    if node.kind == TwinNodeKind::VegetationBrush || piece == "tree-manager" {
        return Some(OfficialModelRole::VegetationBrush);
    }
    if piece == "model-path" || model_role == "model-path" {
        return Some(OfficialModelRole::ModelPath);
    }
    if piece == "enclosure" || model_role == "enclosure" {
        return Some(OfficialModelRole::Enclosure);
    }
    if piece == "enclosure-wall" || model_role == "enclosure-wall" {
        return Some(OfficialModelRole::EnclosureWall);
    }
    if matches!(piece, "library-inline-mesh" | "inline-library-mesh")
        || matches!(model_role, "library-inline-mesh" | "inline-library-mesh")
    {
        return Some(OfficialModelRole::LibraryInlineMesh);
    }
    if piece == "model-manager-v2" || model_role == "library-manager" {
        return Some(OfficialModelRole::LibraryManager);
    }
    if matches!(piece, "library-piece" | "model-piece-v2")
        || matches!(model_role, "library-piece" | "model-piece-v2")
    {
        return Some(OfficialModelRole::LibraryPiece);
    }
    if piece == "source-mesh-group" || model_role == "source-mesh-group" {
        return Some(OfficialModelRole::SourceMeshGroup);
    }

    // Check if parent is a `model-manager-v2` library manager.
    if let Some(pid) = node.parent_id.as_deref()
        && let Some(parent) = all_nodes.iter().find(|n| n.id == pid)
        && (prop_str(parent, &["kitPieceType"]) == Some("model-manager-v2")
            || prop_str(parent, &["modelRole"]) == Some("library-manager"))
    {
        return Some(OfficialModelRole::LibraryPiece);
    }

    match node.kind {
        TwinNodeKind::InstancedMesh => Some(OfficialModelRole::MeshInstance),
        TwinNodeKind::GltfModel => Some(OfficialModelRole::SceneModel),
        TwinNodeKind::Primitive => {
            if piece == "thin-instance" || model_role == "mesh-instance" {
                Some(OfficialModelRole::MeshInstance)
            } else {
                Some(OfficialModelRole::Mesh)
            }
        }
        TwinNodeKind::TransformGroup => {
            if piece == "thin-instance" {
                Some(OfficialModelRole::MeshInstance)
            } else {
                Some(OfficialModelRole::ModelGroup)
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        OfficialModelCategory, OfficialModelRole, can_node_host_room_volume,
        classify_official_model_role, is_gltf_submesh_proxy_node,
    };
    use digitaltwin_scene::{TwinNodeKind, TwinPropValue, TwinSceneNode};

    fn make_node(id: &str, kind: TwinNodeKind, piece: Option<&str>) -> TwinSceneNode {
        let mut node = TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind,
            ..TwinSceneNode::default()
        };
        if let Some(p) = piece {
            node.extra_props
                .insert("kitPieceType".to_owned(), TwinPropValue::Str(p.to_owned()));
        }
        node
    }

    #[test]
    fn classifies_all_six_official_categories_and_five_derived_sub_roles() {
        let scene_root = make_node("scene-1", TwinNodeKind::GltfModel, Some("gltf"));
        let mesh = make_node("mesh-1", TwinNodeKind::Primitive, Some("mesh"));
        let src_grp = make_node(
            "src-grp-1",
            TwinNodeKind::TransformGroup,
            Some("source-mesh-group"),
        );
        let inst = make_node("inst-1", TwinNodeKind::InstancedMesh, Some("thin-instance"));
        let group = make_node(
            "grp-1",
            TwinNodeKind::TransformGroup,
            Some("transform-node"),
        );
        let lib_mgr = make_node(
            "lib-mgr-1",
            TwinNodeKind::TransformGroup,
            Some("model-manager-v2"),
        );
        let mut lib_piece = make_node("lib-piece-1", TwinNodeKind::GltfModel, None);
        lib_piece.parent_id = Some("lib-mgr-1".to_owned());
        let lib_inline = make_node(
            "lib-inline-1",
            TwinNodeKind::Primitive,
            Some("library-inline-mesh"),
        );
        let path = make_node("path-1", TwinNodeKind::TransformGroup, Some("model-path"));
        let veg_container = make_node(
            "veg-c-1",
            TwinNodeKind::TransformGroup,
            Some("vegetation-container"),
        );
        let veg_brush = make_node(
            "veg-b-1",
            TwinNodeKind::VegetationBrush,
            Some("tree-manager"),
        );

        let all = vec![
            scene_root.clone(),
            mesh.clone(),
            src_grp.clone(),
            inst.clone(),
            group.clone(),
            lib_mgr.clone(),
            lib_piece.clone(),
            lib_inline.clone(),
            path.clone(),
            veg_container.clone(),
            veg_brush.clone(),
        ];

        assert_eq!(
            classify_official_model_role(&scene_root, &all),
            Some(OfficialModelRole::SceneModel)
        );
        assert_eq!(
            OfficialModelRole::SceneModel.category(),
            OfficialModelCategory::SceneModel
        );
        assert!(!OfficialModelRole::SceneModel.allows_alt_clone());

        assert_eq!(
            classify_official_model_role(&mesh, &all),
            Some(OfficialModelRole::Mesh)
        );
        assert!(OfficialModelRole::Mesh.allows_alt_clone());
        assert!(OfficialModelRole::Mesh.supports_room_volume());

        assert_eq!(
            classify_official_model_role(&src_grp, &all),
            Some(OfficialModelRole::SourceMeshGroup)
        );
        assert_eq!(
            classify_official_model_role(&inst, &all),
            Some(OfficialModelRole::MeshInstance)
        );
        assert_eq!(
            OfficialModelRole::MeshInstance.category().official_label(),
            "网格模型实例"
        );

        assert_eq!(
            classify_official_model_role(&group, &all),
            Some(OfficialModelRole::ModelGroup)
        );
        assert!(!OfficialModelRole::ModelGroup.allows_alt_clone());

        assert_eq!(
            classify_official_model_role(&lib_mgr, &all),
            Some(OfficialModelRole::LibraryManager)
        );
        assert_eq!(
            classify_official_model_role(&lib_piece, &all),
            Some(OfficialModelRole::LibraryPiece)
        );
        assert!(OfficialModelRole::LibraryPiece.allows_alt_clone());
        assert_eq!(
            classify_official_model_role(&lib_inline, &all),
            Some(OfficialModelRole::LibraryInlineMesh)
        );
        assert_eq!(
            classify_official_model_role(&path, &all),
            Some(OfficialModelRole::ModelPath)
        );

        assert_eq!(
            classify_official_model_role(&veg_container, &all),
            Some(OfficialModelRole::VegetationContainer)
        );
        assert_eq!(
            classify_official_model_role(&veg_brush, &all),
            Some(OfficialModelRole::VegetationBrush)
        );
        assert_eq!(
            OfficialModelRole::VegetationBrush.official_label(),
            "植被笔刷"
        );
    }

    #[test]
    fn excludes_non_model_domains_and_detects_gltf_submesh_proxies() {
        let mut map_node = make_node("map-1", TwinNodeKind::TransformGroup, Some("map3d-group"));
        map_node
            .extra_props
            .insert("isMap3d".to_owned(), TwinPropValue::Bool(true));
        let decal = make_node("decal-1", TwinNodeKind::Primitive, Some("decal"));
        let sky = make_node("sky-1", TwinNodeKind::Panorama, None);

        let all = vec![map_node.clone(), decal.clone(), sky.clone()];
        assert_eq!(classify_official_model_role(&map_node, &all), None);
        assert_eq!(classify_official_model_role(&decal, &all), None);
        assert_eq!(classify_official_model_role(&sky, &all), None);
        assert!(!can_node_host_room_volume(&decal));

        let mut proxy = make_node("sub-1", TwinNodeKind::Primitive, Some("mesh"));
        assert!(!is_gltf_submesh_proxy_node(&proxy));
        proxy
            .extra_props
            .insert("gltfSubMesh".to_owned(), TwinPropValue::Bool(true));
        assert!(is_gltf_submesh_proxy_node(&proxy));
        assert!(can_node_host_room_volume(&proxy));
    }

    #[test]
    fn classifies_canonical_frontend_kit_piece_types_for_vegetation_and_library() {
        let mut veg_group = make_node(
            "veg-grp",
            TwinNodeKind::TransformGroup,
            Some("vegetation-group"),
        );
        veg_group.extra_props.insert(
            "folderRole".to_owned(),
            TwinPropValue::Str("vegetation".to_owned()),
        );
        let mut veg_by_folder = make_node("veg-folder", TwinNodeKind::TransformGroup, None);
        veg_by_folder.extra_props.insert(
            "folderRole".to_owned(),
            TwinPropValue::Str("vegetation".to_owned()),
        );
        let inline_mesh = make_node(
            "inline-1",
            TwinNodeKind::Primitive,
            Some("inline-library-mesh"),
        );
        let piece_v2 = make_node("piece-v2", TwinNodeKind::GltfModel, Some("model-piece-v2"));
        let all = vec![
            veg_group.clone(),
            veg_by_folder.clone(),
            inline_mesh.clone(),
            piece_v2.clone(),
        ];

        assert_eq!(
            classify_official_model_role(&veg_group, &all),
            Some(OfficialModelRole::VegetationContainer)
        );
        assert_eq!(
            classify_official_model_role(&veg_by_folder, &all),
            Some(OfficialModelRole::VegetationContainer)
        );
        assert_eq!(
            classify_official_model_role(&inline_mesh, &all),
            Some(OfficialModelRole::LibraryInlineMesh)
        );
        assert_eq!(
            classify_official_model_role(&piece_v2, &all),
            Some(OfficialModelRole::LibraryPiece)
        );
    }
}
