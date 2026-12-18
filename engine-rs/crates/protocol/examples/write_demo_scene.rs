use std::{env, error::Error, fs};

use digitaltwin_protocol::encode_scene_snapshot;
use digitaltwin_scene::{CameraPose, Scene, SceneCuboid};

fn main() -> Result<(), Box<dyn Error>> {
    let output = env::args_os()
        .nth(1)
        .ok_or("expected a scene output path")?;
    let scene = Scene {
        camera: CameraPose {
            position: [5.0, 4.0, 6.0],
            target: [0.0, 0.6, 0.0],
        },
        cuboids: vec![
            SceneCuboid {
                center: [0.0, -0.1, 0.0],
                size: [4.0, 0.2, 3.2],
                color: [0.31, 0.39, 0.47],
            },
            SceneCuboid {
                center: [-0.9, 0.7, -0.2],
                size: [1.0, 1.4, 1.0],
                color: [0.20, 0.71, 0.90],
            },
            SceneCuboid {
                center: [0.65, 0.45, 0.35],
                size: [1.3, 0.9, 0.9],
                color: [0.94, 0.65, 0.27],
            },
        ],
    };

    fs::write(output, encode_scene_snapshot(&scene)?)?;
    Ok(())
}
