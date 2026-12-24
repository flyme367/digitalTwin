//! Native desktop executable entrypoint (`digitaltwin-player`).

use std::{process::ExitCode, time::Duration};

use digitaltwin_player::{
    PlayerRealtimeConfig, PlayerSessionState, RemoteDiscoveryHeaders, build_headless_player_app,
    build_headless_player_app_with_realtime, builtin_demo_package, fetch_remote_published_package,
    load_project_from_path, parse_args, run_native_player_with_realtime, usage_text,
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

    let (package, discovery, guest_token) = match config.project_path.as_deref() {
        Some(path) => match load_project_from_path(
            path,
            config.board_id.as_deref(),
            config.asset_base.clone(),
        ) {
            Ok(pkg) => (pkg, RemoteDiscoveryHeaders::default(), None),
            Err(err) => {
                eprintln!(
                    "digitaltwin-player failed to open '{}': {err}",
                    path.display()
                );
                return ExitCode::from(1);
            }
        },
        None => {
            if let (Some(server_url), Some(slug)) =
                (config.server_url.as_deref(), config.slug.as_deref())
            {
                match fetch_remote_published_package(
                    server_url,
                    slug,
                    config.board_id.as_deref(),
                    config.guest_password.as_deref(),
                ) {
                    Ok(remote) => (remote.package, remote.discovery, remote.guest_token),
                    Err(err) => {
                        eprintln!(
                            "digitaltwin-player failed to fetch remote publication '{slug}' from '{server_url}': {err}"
                        );
                        return ExitCode::from(1);
                    }
                }
            } else {
                (
                    builtin_demo_package(),
                    RemoteDiscoveryHeaders::default(),
                    None,
                )
            }
        }
    };

    let realtime_cfg =
        PlayerRealtimeConfig::from_launch_and_remote(&config, &package, &discovery, guest_token);

    if let Some(ticks) = config.headless_ticks {
        let mut app = if let Some(rt_cfg) = realtime_cfg {
            build_headless_player_app_with_realtime(package, config.script_hz, rt_cfg)
        } else {
            build_headless_player_app(package, config.script_hz)
        };
        if !config.params.is_empty() {
            let mut session = app.world_mut().resource_mut::<PlayerSessionState>();
            for (k, v) in &config.params {
                session.runtime_params.insert(k.clone(), v.clone());
            }
        }
        let step_ms = (1000.0 / config.script_hz.clamp(1.0, 10.0)).round() as u64;
        for _ in 0..ticks {
            app.update();
            std::thread::sleep(Duration::from_millis(step_ms.min(50)));
        }
        let session = app.world().resource::<PlayerSessionState>();
        let stats = app.world().resource::<ScriptRuntimeStats>();
        println!(
            "digitaltwin-player headless complete: board='{}' rev='{}' ticks_completed={} applied_commands={} alarms={} faults={} tables={} hot_reloads={}",
            session.active_board_id(),
            session.package.published_revision.as_deref().unwrap_or(""),
            stats.ticks_completed,
            session.total_applied_commands,
            session.alarms.len(),
            session.faults.len(),
            session.realtime_tables.len(),
            session.hot_reload_count,
        );
        return ExitCode::SUCCESS;
    }

    run_native_player_with_realtime(package, &config, realtime_cfg);
    ExitCode::SUCCESS
}
