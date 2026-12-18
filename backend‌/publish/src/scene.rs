use crate::workspace_scene_generated::digital_twin::workspace as wire;
use digitaltwin_scene::{CameraPose, Scene, SceneCuboid};

pub(crate) enum View {
    Board,
    Scene,
}

pub(crate) struct WorkspaceScene<'a> {
    pub view: View,
    pub scene: Scene,
    pub selected_index: Option<usize>,
    pub background: Option<&'a str>,
}

pub(crate) fn parse(bytes: &[u8], selection: Option<usize>) -> Result<WorkspaceScene<'_>, String> {
    const MAX_CUBOIDS: usize = 512;
    const MAX_COORDINATE: f32 = 10_000.0;
    const HEADER_LEN: usize = flatbuffers::SIZE_UOFFSET + flatbuffers::FILE_IDENTIFIER_LENGTH;

    if bytes.len() < HEADER_LEN || !wire::workspace_scene_buffer_has_identifier(bytes) {
        return Err("expected a DTWS workspace scene snapshot".into());
    }
    let data = wire::root_as_workspace_scene(bytes).map_err(|error| error.to_string())?;
    let view = match data.view() {
        wire::View::Board => View::Board,
        wire::View::Scene => View::Scene,
        _ => return Err("invalid workspace view".into()),
    };
    let objects = data.cuboids();
    if objects.len() > MAX_CUBOIDS {
        return Err(format!("a scene allows up to {MAX_CUBOIDS} cuboids"));
    }

    let camera = data.camera().map_or(
        CameraPose {
            position: [9.0, 7.0, 11.0],
            target: [0.0, 0.5, 0.0],
        },
        |camera| CameraPose {
            position: vector(camera.position()),
            target: vector(camera.target()),
        },
    );
    let distance_squared: f32 = camera
        .position
        .iter()
        .zip(camera.target)
        .map(|(position, target)| (position - target).powi(2))
        .sum();
    if distance_squared < 0.001_f32.powi(2)
        || camera
            .position
            .iter()
            .chain(&camera.target)
            .any(|value| value.abs() > MAX_COORDINATE || !value.is_finite())
    {
        return Err("invalid camera position or target".into());
    }

    let mut cuboids = Vec::with_capacity(objects.len());
    let mut selected_index = None;
    for (index, object) in objects.iter().enumerate() {
        let cuboid = SceneCuboid {
            center: vector(object.center()),
            size: vector(object.size()),
            color: vector(object.color()),
        };
        if cuboid
            .center
            .iter()
            .any(|value| value.abs() > MAX_COORDINATE || !value.is_finite())
            || cuboid
                .size
                .iter()
                .any(|value| !(*value > 0.0 && *value <= MAX_COORDINATE))
            || cuboid
                .color
                .iter()
                .any(|value| !(0.0..=1.0).contains(value))
        {
            return Err(format!("invalid cuboid at index {index}"));
        }

        if object.hidden() {
            continue;
        }
        if selection == Some(index) {
            selected_index = Some(cuboids.len());
        }
        cuboids.push(cuboid);
    }

    Ok(WorkspaceScene {
        view,
        selected_index,
        background: data.background(),
        scene: Scene { camera, cuboids },
    })
}

fn vector(value: &wire::Vec3) -> [f32; 3] {
    [value.x(), value.y(), value.z()]
}

#[cfg(test)]
mod tests {
    use super::{View, parse, wire};

    fn encode(view: wire::View, cuboids: &[wire::Cuboid]) -> Vec<u8> {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let cuboids = builder.create_vector(cuboids);
        let background = builder.create_string("#112233");
        let snapshot = wire::WorkspaceScene::create(
            &mut builder,
            &wire::WorkspaceSceneArgs {
                view,
                background: Some(background),
                cuboids: Some(cuboids),
                ..Default::default()
            },
        );
        wire::finish_workspace_scene_buffer(&mut builder, snapshot);
        builder.finished_data().to_vec()
    }

    #[test]
    fn preserves_scene_defaults_and_remaps_selection_after_hidden_layers() {
        let cuboid = |hidden| {
            wire::Cuboid::new(
                &wire::Vec3::new(2., 0., 1.),
                &wire::Vec3::new(3., 1., 4.),
                &wire::Vec3::new(0.1, 0.2, 0.3),
                hidden,
            )
        };
        let bytes = encode(wire::View::Board, &[cuboid(true), cuboid(false)]);
        let decoded = parse(&bytes, Some(1)).expect("valid board snapshot");

        assert!(matches!(decoded.view, View::Board));
        assert_eq!(decoded.scene.camera.position, [9., 7., 11.]);
        assert_eq!(decoded.scene.camera.target, [0., 0.5, 0.]);
        assert_eq!(decoded.background, Some("#112233"));
        assert_eq!(decoded.scene.cuboids.len(), 1);
        assert_eq!(decoded.scene.cuboids[0].center, [2., 0., 1.]);
        assert_eq!(decoded.selected_index, Some(0));
        assert_eq!(parse(&bytes, Some(0)).unwrap().selected_index, None);
    }

    #[test]
    fn rejects_wrong_identifiers_truncated_data_and_unknown_views() {
        let bytes = encode(wire::View::Scene, &[]);
        assert!(parse(&bytes[..7], None).is_err());
        let mut corrupted = bytes;
        corrupted[4..8].copy_from_slice(b"DTSC");
        assert!(parse(&corrupted, None).is_err());
        assert!(parse(&encode(wire::View(123), &[]), None).is_err());
    }
}
