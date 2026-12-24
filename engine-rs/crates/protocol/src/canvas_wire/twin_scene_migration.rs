//! Upgrade legacy scene geometry at the DTCD boundary.

use std::collections::BTreeMap;

use rustc_hash::FxHashSet;

use digitaltwin_scene::{
    CameraPose, LayerNode, SceneView, TwinCameraDef, TwinFaceCameraMode, TwinNodeKind,
    TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode,
    WidgetCategory,
};

const SOURCE_LAYER_ID: &str = "sourceLayerId";

/// Returns an upgraded copy only when the board has legacy Twin data.
pub(super) fn upgrade_scene(
    existing: Option<&TwinSceneDocument>,
    view: SceneView,
    camera: CameraPose,
    background: Option<[u8; 4]>,
    layers: &[LayerNode],
) -> Option<TwinSceneDocument> {
    let nodes = existing.map_or(&[][..], |doc| doc.nodes.as_slice());
    let cuboids = existing.map_or(&[][..], |doc| doc.cuboids.as_slice());
    let from_v1 = existing.is_none_or(|doc| doc.schema_version == 1);
    let mut source_ids: FxHashSet<String> = nodes
        .iter()
        .filter_map(|node| match node.extra_props.get(SOURCE_LAYER_ID) {
            Some(TwinPropValue::Str(id)) if !id.is_empty() => Some(id.clone()),
            _ => None,
        })
        .collect();
    let record_ids: FxHashSet<&str> = cuboids.iter().filter_map(|c| c.id.as_deref()).collect();
    let unpaired_layers: Vec<&LayerNode> = if view == SceneView::Scene {
        layers
            .iter()
            .filter(|layer| {
                !layer.is_whaletwin()
                    && !layer.has_chart
                    && matches!(
                        layer.category,
                        WidgetCategory::Shape | WidgetCategory::ThreeD
                    )
                    && (from_v1
                        || layer.node_ext.is_none()
                        || record_ids.contains(layer.id.as_str()))
                    && !source_ids.contains(&layer.id)
            })
            .collect()
    } else {
        Vec::new()
    };
    if (existing.is_none() && view != SceneView::Scene)
        || existing.is_some_and(|doc| {
            doc.schema_version != 1 && cuboids.is_empty() && unpaired_layers.is_empty()
        })
    {
        return None;
    }

    let mut upgraded = existing.cloned().unwrap_or_default();
    if existing.is_none() || upgraded.scene_settings.background.is_none() {
        let [r, g, b, _] = background.unwrap_or([0x13, 0x18, 0x20, 255]);
        upgraded.scene_settings.background = Some(format!("#{r:02x}{g:02x}{b:02x}"));
    }
    upgraded.schema_version = 2;
    upgraded.cuboids.clear();
    if from_v1 && upgraded.cameras.is_empty() {
        let id = upgraded
            .scene_settings
            .main_camera_id
            .get_or_insert_with(|| "cam-main".to_owned())
            .clone();
        upgraded.cameras.push(TwinCameraDef {
            id,
            pose: camera,
            ..TwinCameraDef::default()
        });
    }

    let mut node_ids: FxHashSet<String> = nodes.iter().map(|node| node.id.clone()).collect();
    for layer in unpaired_layers {
        let id = layer.id.clone();
        source_ids.insert(id.clone());
        if let Some(node) = upgraded
            .nodes
            .iter_mut()
            .find(|node| node.id == id && !node.extra_props.contains_key(SOURCE_LAYER_ID))
        {
            node.extra_props
                .insert(SOURCE_LAYER_ID.to_owned(), TwinPropValue::Str(id));
            continue;
        }

        let mut node = cuboid_node(layer.size, layer.color, layer.preset_id.as_deref());
        node.id = reserve_node_id(&mut node_ids, &record_ids, &id, true);
        node.name.clone_from(&layer.name);
        node.position = layer.center;
        node.rotation_deg = [
            layer.style.rotate_x_deg,
            -layer.style.rotation_deg,
            layer.style.rotate_y_deg,
        ];
        node.opacity = layer.style.opacity.max(0.05);
        node.visible = !layer.hidden;
        node.selectable = !layer.locked;
        if let Some(ext) = &layer.node_ext {
            node.material_id.clone_from(&ext.material_id);
            node.extra_props.extend(ext.extra_props.clone());
            if let Some(kind) = ext.node_kind
                && let Some(payload) = &ext.payload
            {
                node.kind = kind;
                node.payload = Some(payload.clone());
                node.extra_props.remove("legacyPresetId");
                if !ext.extra_props.contains_key("color") {
                    node.extra_props.remove("color");
                }
            } else if node.material_id.is_some() && !ext.extra_props.contains_key("color") {
                node.extra_props.remove("color");
            }
        }
        node.extra_props
            .insert(SOURCE_LAYER_ID.to_owned(), TwinPropValue::Str(id));
        if layer.locked {
            node.extra_props
                .insert("locked".to_owned(), TwinPropValue::Bool(true));
        }
        let explicit_shadows = node
            .extra_props
            .get("castShadows")
            .and_then(|value| match value {
                TwinPropValue::Bool(value) => Some(*value),
                TwinPropValue::Str(value) => Some(value == "true" || value == "1"),
                TwinPropValue::Int(value) => Some(*value != 0),
                _ => None,
            });
        let [width, height, depth] = layer.size;
        let y = layer.center[1];
        let is_ground = layer.preset_id.as_deref() == Some("3d-ground")
            || (height <= 0.6 && y <= 0.15 && width >= 4.0 && depth >= 4.0);
        node.cast_shadows = explicit_shadows != Some(false)
            && !(is_ground
                && y.abs()
                    <= if explicit_shadows == Some(true) {
                        1e-4
                    } else {
                        0.5
                    });
        upgraded.nodes.push(node);
    }

    for (index, cuboid) in cuboids.iter().enumerate() {
        let id = cuboid.id.as_deref().filter(|id| !id.trim().is_empty());
        if id.is_some_and(|id| source_ids.contains(id) || nodes.iter().any(|node| node.id == id)) {
            continue;
        }
        let mut node = cuboid_node(cuboid.size, cuboid.color, cuboid.preset_id.as_deref());
        node.id = match id {
            Some(id) => reserve_node_id(&mut node_ids, &record_ids, id, true),
            None => {
                let prefix = format!("legacy-cuboid-{}", index + 1);
                reserve_node_id(&mut node_ids, &record_ids, &prefix, false)
            }
        };
        node.name = cuboid.name.clone().unwrap_or_else(|| node.id.clone());
        node.position = cuboid.center;
        node.rotation_deg[1] = -cuboid.rotation.unwrap_or_default();
        node.opacity = cuboid.opacity.unwrap_or(1.0);
        node.cast_shadows = cuboid.preset_id.as_deref() != Some("3d-ground");
        if let Some(category) = &cuboid.category {
            node.extra_props
                .insert("category".to_owned(), TwinPropValue::Str(category.clone()));
        }
        upgraded.nodes.push(node);
    }
    Some(upgraded)
}

fn reserve_node_id(
    ids: &mut FxHashSet<String>,
    reserved: &FxHashSet<&str>,
    preferred: &str,
    explicit: bool,
) -> String {
    if (explicit || !reserved.contains(preferred)) && ids.insert(preferred.to_owned()) {
        return preferred.to_owned();
    }
    for suffix in 2.. {
        let id = format!("{preferred}-{suffix}");
        if !reserved.contains(id.as_str()) && ids.insert(id.clone()) {
            return id;
        }
    }
    unreachable!("a finite scene cannot exhaust node IDs")
}

fn cuboid_node(size: [f32; 3], color: [f32; 3], preset_id: Option<&str>) -> TwinSceneNode {
    let [width, height, depth] = size;
    let [r, g, b] = color.map(|c| (c.clamp(0.0, 1.0) * 255.0).round() as u8);
    let mut extra_props = BTreeMap::from([
        (
            "color".to_owned(),
            TwinPropValue::Str(format!("#{r:02x}{g:02x}{b:02x}")),
        ),
        (
            "legacyPresetId".to_owned(),
            TwinPropValue::Str(preset_id.unwrap_or_default().to_owned()),
        ),
    ]);
    if let Some(preset_id) = preset_id {
        extra_props.insert(
            "presetId".to_owned(),
            TwinPropValue::Str(preset_id.to_owned()),
        );
    }
    TwinSceneNode {
        kind: TwinNodeKind::Primitive,
        payload: Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::Box,
            radius: 0.5,
            hemisphere_ratio: 1.0,
            width,
            height,
            depth,
            subdivisions: 16,
            polygon_points: Vec::new(),
            use_independent_origin: false,
            follow_path_rotation: false,
            receive_decals: false,
            face_camera: TwinFaceCameraMode::None,
            skip_shallow_water: false,
            use_vertex_colors: false,
            alpha_index: 0,
            reflection_thickness: 10.0,
            vr_ground: false,
            heat_distortion: false,
            is_room: false,
            clipping_target_id: None,
        }),
        extra_props,
        ..TwinSceneNode::default()
    }
}
