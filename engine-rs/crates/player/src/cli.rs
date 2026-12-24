//! Command-line argument parsing for `digitaltwin-player`.
//!
//! Supports the documented launch contract from `docs/DESKTOP_NATIVE_PLAYER_ARCHITECTURE.md`:
//! ```sh
//! digitaltwin-player --project "/path/to/project-deploy.dtpj" --board "board-id"
//! ```

use std::{fmt, path::PathBuf};

/// Parsed launch configuration for the native Bevy desktop player.
#[derive(Debug, Clone, PartialEq)]
pub struct PlayerLaunchConfig {
    /// Path to a `.dtpj` deployment package, `.dtcd` canvas snapshot, or `.dtscene` snapshot.
    /// When `None`, launches a built-in interactive 3D digital-twin demo scene.
    pub project_path: Option<PathBuf>,
    /// Optional target board ID (or name) to display on startup instead of the project home board.
    pub board_id: Option<String>,
    /// Optional base directory or HTTP asset server URL for resolving relative project assets.
    pub asset_base: Option<String>,
    /// Optional base URL of the `digitaltwin-api` server (e.g. `http://127.0.0.1:8080`).
    pub server_url: Option<String>,
    /// Optional published project slug used for realtime streaming (and remote discovery).
    pub slug: Option<String>,
    /// Optional explicit WebTransport endpoint URL (e.g. `https://127.0.0.1:4433/dt/realtime`).
    pub wt_url: Option<String>,
    /// Optional 64-hex SHA-256 certificate fingerprint for self-signed WebTransport endpoints.
    pub wt_cert_sha256: Option<String>,
    /// Optional guest password (or `dtgt1.*` token) for password-protected published projects.
    pub guest_password: Option<String>,
    /// Optional cross-device remote control room ID (defaults to `--slug` when realtime is active).
    pub remote_room_id: Option<String>,
    /// Runtime `{:param}` overrides passed to `RealtimeHello` / `RealtimeSubscribe`.
    pub params: Vec<(String, String)>,
    /// Start in borderless fullscreen mode.
    pub fullscreen: bool,
    /// Fixed Lua 5.4 IoT/script batch tick rate in Hz (`1.0..=10.0`, default `5.0`).
    pub script_hz: f64,
    /// When set, runs the Bevy ECS + native `mlua` Lua 5.4 loop headlessly for `N` update frames
    /// and exits (useful for CI and smoke verification without requiring a GPU display).
    pub headless_ticks: Option<u32>,
    /// When `true`, print usage help and exit cleanly.
    pub show_help: bool,
}

impl Default for PlayerLaunchConfig {
    fn default() -> Self {
        Self {
            project_path: None,
            board_id: None,
            asset_base: None,
            server_url: None,
            slug: None,
            wt_url: None,
            wt_cert_sha256: None,
            guest_password: None,
            remote_room_id: None,
            params: Vec::new(),
            fullscreen: false,
            script_hz: 5.0,
            headless_ticks: None,
            show_help: false,
        }
    }
}

/// Error returned when CLI arguments are malformed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliParseError {
    MissingValue(&'static str),
    InvalidValue { flag: &'static str, detail: String },
    UnknownFlag(String),
}

impl fmt::Display for CliParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingValue(flag) => write!(f, "missing value for {flag}"),
            Self::InvalidValue { flag, detail } => write!(f, "invalid value for {flag}: {detail}"),
            Self::UnknownFlag(flag) => write!(f, "unknown argument: {flag}"),
        }
    }
}

impl std::error::Error for CliParseError {}

/// Returns the formatted CLI help text for `digitaltwin-player`.
#[must_use]
pub const fn usage_text() -> &'static str {
    "Usage: digitaltwin-player [OPTIONS]\n\
     \n\
     Options:\n\
       -p, --project <PATH>       Path to .dtpj deployment package, .dtcd snapshot, or .dtscene file\n\
       -b, --board <ID>           Initial board ID or name (defaults to project home board)\n\
           --asset-base <BASE>    Local directory or asset server URL for relative project assets\n\
           --server <URL>         digitaltwin-api base URL (http:// or https://) for realtime sync\n\
           --slug <SLUG>          Published project slug for realtime stream subscription\n\
           --wt-url <URL>         Optional WebTransport endpoint URL (https://host:4433/dt/realtime)\n\
           --wt-cert-sha256 <HEX> Optional 64-hex SHA-256 hash for self-signed WebTransport cert\n\
           --guest-password <PWD> Optional guest password or token for protected publications\n\
           --room <ID>            Optional remote-control room ID (defaults to --slug)\n\
           --param <KEY=VALUE>    Project parameter override (repeatable)\n\
           --fullscreen           Start in borderless fullscreen mode\n\
           --script-hz <HZ>       Lua 5.4 fixed tick rate in Hz (1..=10, default: 5)\n\
           --headless-ticks <N>   Run N headless ECS + Lua 5.4 ticks and exit\n\
       -h, --help                 Show this help message\n"
}

/// Parses CLI arguments (excluding argv[0]) into [`PlayerLaunchConfig`].
///
/// # Errors
/// Returns [`CliParseError`] when a flag is unknown or its value is missing/invalid.
pub fn parse_args<I, S>(args: I) -> Result<PlayerLaunchConfig, CliParseError>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let mut cfg = PlayerLaunchConfig::default();
    let mut iter = args.into_iter().map(Into::into);

    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "-h" | "--help" => {
                cfg.show_help = true;
                return Ok(cfg);
            }
            "-p" | "--project" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--project"))?;
                if raw.trim().is_empty() {
                    return Err(CliParseError::InvalidValue {
                        flag: "--project",
                        detail: "path cannot be empty".to_owned(),
                    });
                }
                cfg.project_path = Some(PathBuf::from(raw));
            }
            "-b" | "--board" => {
                let raw = iter.next().ok_or(CliParseError::MissingValue("--board"))?;
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(CliParseError::InvalidValue {
                        flag: "--board",
                        detail: "board ID cannot be empty".to_owned(),
                    });
                }
                cfg.board_id = Some(trimmed.to_owned());
            }
            "--asset-base" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--asset-base"))?;
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(CliParseError::InvalidValue {
                        flag: "--asset-base",
                        detail: "asset base cannot be empty".to_owned(),
                    });
                }
                cfg.asset_base = Some(trimmed.to_owned());
            }
            "--server" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--server"))?;
                cfg.server_url = Some(validate_http_url("--server", &raw)?);
            }
            "--slug" => {
                let raw = iter.next().ok_or(CliParseError::MissingValue("--slug"))?;
                cfg.slug = Some(validate_non_empty("--slug", &raw)?);
            }
            "--wt-url" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--wt-url"))?;
                cfg.wt_url = Some(validate_https_url("--wt-url", &raw)?);
            }
            "--wt-cert-sha256" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--wt-cert-sha256"))?;
                cfg.wt_cert_sha256 = Some(validate_cert_sha256(&raw)?);
            }
            "--guest-password" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--guest-password"))?;
                cfg.guest_password = Some(raw);
            }
            "--room" => {
                let raw = iter.next().ok_or(CliParseError::MissingValue("--room"))?;
                cfg.remote_room_id = Some(validate_non_empty("--room", &raw)?);
            }
            "--param" => {
                let raw = iter.next().ok_or(CliParseError::MissingValue("--param"))?;
                cfg.params.push(parse_param_kv(&raw)?);
            }
            "--fullscreen" => {
                cfg.fullscreen = true;
            }
            "--script-hz" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--script-hz"))?;
                let hz: f64 = raw.parse().map_err(|_| CliParseError::InvalidValue {
                    flag: "--script-hz",
                    detail: format!("'{raw}' is not a valid number"),
                })?;
                if !hz.is_finite() || !(1.0..=10.0).contains(&hz) {
                    return Err(CliParseError::InvalidValue {
                        flag: "--script-hz",
                        detail: "must be between 1.0 and 10.0".to_owned(),
                    });
                }
                cfg.script_hz = hz;
            }
            "--headless-ticks" => {
                let raw = iter
                    .next()
                    .ok_or(CliParseError::MissingValue("--headless-ticks"))?;
                let ticks: u32 = raw.parse().map_err(|_| CliParseError::InvalidValue {
                    flag: "--headless-ticks",
                    detail: format!("'{raw}' is not a valid unsigned integer"),
                })?;
                cfg.headless_ticks = Some(ticks);
            }
            other => {
                if let Some(val) = other.strip_prefix("--project=") {
                    if val.trim().is_empty() {
                        return Err(CliParseError::InvalidValue {
                            flag: "--project",
                            detail: "path cannot be empty".to_owned(),
                        });
                    }
                    cfg.project_path = Some(PathBuf::from(val));
                } else if let Some(val) = other.strip_prefix("--board=") {
                    if val.trim().is_empty() {
                        return Err(CliParseError::InvalidValue {
                            flag: "--board",
                            detail: "board ID cannot be empty".to_owned(),
                        });
                    }
                    cfg.board_id = Some(val.trim().to_owned());
                } else if let Some(val) = other.strip_prefix("--asset-base=") {
                    if val.trim().is_empty() {
                        return Err(CliParseError::InvalidValue {
                            flag: "--asset-base",
                            detail: "asset base cannot be empty".to_owned(),
                        });
                    }
                    cfg.asset_base = Some(val.trim().to_owned());
                } else if let Some(val) = other.strip_prefix("--server=") {
                    cfg.server_url = Some(validate_http_url("--server", val)?);
                } else if let Some(val) = other.strip_prefix("--slug=") {
                    cfg.slug = Some(validate_non_empty("--slug", val)?);
                } else if let Some(val) = other.strip_prefix("--wt-url=") {
                    cfg.wt_url = Some(validate_https_url("--wt-url", val)?);
                } else if let Some(val) = other.strip_prefix("--wt-cert-sha256=") {
                    cfg.wt_cert_sha256 = Some(validate_cert_sha256(val)?);
                } else if let Some(val) = other.strip_prefix("--guest-password=") {
                    cfg.guest_password = Some(val.to_owned());
                } else if let Some(val) = other.strip_prefix("--room=") {
                    cfg.remote_room_id = Some(validate_non_empty("--room", val)?);
                } else if let Some(val) = other.strip_prefix("--param=") {
                    cfg.params.push(parse_param_kv(val)?);
                } else {
                    return Err(CliParseError::UnknownFlag(arg));
                }
            }
        }
    }

    Ok(cfg)
}

fn validate_non_empty(flag: &'static str, raw: &str) -> Result<String, CliParseError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CliParseError::InvalidValue {
            flag,
            detail: "value cannot be empty".to_owned(),
        });
    }
    Ok(trimmed.to_owned())
}

fn validate_http_url(flag: &'static str, raw: &str) -> Result<String, CliParseError> {
    let trimmed = validate_non_empty(flag, raw)?;
    let parsed = url::Url::parse(&trimmed).map_err(|err| CliParseError::InvalidValue {
        flag,
        detail: format!("invalid URL: {err}"),
    })?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(CliParseError::InvalidValue {
            flag,
            detail: "URL must use http:// or https://".to_owned(),
        });
    }
    Ok(trimmed.trim_end_matches('/').to_owned())
}

fn validate_https_url(flag: &'static str, raw: &str) -> Result<String, CliParseError> {
    let trimmed = validate_non_empty(flag, raw)?;
    let parsed = url::Url::parse(&trimmed).map_err(|err| CliParseError::InvalidValue {
        flag,
        detail: format!("invalid URL: {err}"),
    })?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err(CliParseError::InvalidValue {
            flag,
            detail: "WebTransport URL must use https://".to_owned(),
        });
    }
    Ok(trimmed)
}

fn validate_cert_sha256(raw: &str) -> Result<String, CliParseError> {
    let clean = raw.trim().to_ascii_lowercase();
    if clean.len() != 64 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CliParseError::InvalidValue {
            flag: "--wt-cert-sha256",
            detail: "must be a 64-character hex SHA-256 fingerprint".to_owned(),
        });
    }
    Ok(clean)
}

fn parse_param_kv(raw: &str) -> Result<(String, String), CliParseError> {
    let Some((k, v)) = raw.split_once('=') else {
        return Err(CliParseError::InvalidValue {
            flag: "--param",
            detail: "expected KEY=VALUE".to_owned(),
        });
    };
    let key = k.trim();
    if key.is_empty() {
        return Err(CliParseError::InvalidValue {
            flag: "--param",
            detail: "parameter key cannot be empty".to_owned(),
        });
    }
    Ok((key.to_owned(), v.to_owned()))
}
