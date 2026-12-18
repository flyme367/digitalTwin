//! Native desktop executable entrypoint (`digitaltwin-player`).

use std::{process::ExitCode, time::Duration};

use digitaltwin_player::{
    PlayerSessionState, build_headless_player_app, builtin_demo_package, load_project_from_path,
    parse_args, run_native_player, usage_text,
};
use digitaltwin_scripting::ScriptRuntimeStats;

fn main() -> ExitCode {
    let config = match parse_args(std::env::args().skip(1)) {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("digitaltwin-player error: {err}\n\n{}", usage_text());
            return ExitCode::from(2);
        }
    };

    if config.show_help {
        print!("{}", usage_text());
        return ExitCode::SUCCESS;
    }

    let package = match config.project_path.as_deref() {
        Some(path) => match load_project_from_path(
            path,
            config.board_id.as_deref(),
            config.asset_base.clone(),
        ) {
            Ok(pkg) => pkg,
            Err(err) => {
                eprintln!(
                    "digitaltwin-player failed to open '{}': {err}",
                    path.display()
                );
                return ExitCode::from(1);
            }
        },
        None => builtin_demo_package(),
    };

    if let Some(ticks) = config.headless_ticks {
        let mut app = build_headless_player_app(package, config.script_hz);
        let step_ms = (1000.0 / config.script_hz.clamp(1.0, 10.0)).round() as u64;
        for _ in 0..ticks {
            app.update();
            std::thread::sleep(Duration::from_millis(step_ms.min(50)));
        }
        let session = app.world().resource::<PlayerSessionState>();
        let stats = app.world().resource::<ScriptRuntimeStats>();
        println!(
            "digitaltwin-player headless complete: board='{}' ticks_completed={} applied_commands={} alarms={} faults={}",
            session.active_board_id(),
            stats.ticks_completed,
            session.total_applied_commands,
            session.alarms.len(),
            session.faults.len(),
        );
        return ExitCode::SUCCESS;
    }

    run_native_player(package, &config);
    ExitCode::SUCCESS
}
