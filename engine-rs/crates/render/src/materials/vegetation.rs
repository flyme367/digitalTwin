//! Vegetation brush (`tree-manager`), zero-dep 5-tuple matrix parser, GLTF primitive extraction,
//! LOD/distance culling, tree differentiation, and wind sway (`F11.4`).

use bevy::{
    asset::{AssetId, RenderAssetUsages},
    camera::{Camera3d, visibility::RenderLayers},
    gltf::{Gltf, GltfMaterial, GltfMesh},
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, PrimitiveTopology},
    pbr::StandardMaterial,
    platform::collections::HashMap,
    prelude::*,
};
use digitaltwin_scene::{TwinNodePayload, TwinPropValue, TwinSceneNode};

use crate::{
    env::WeatherRuntimeState,
    postfx::{Light3dRuntimeState, parse_hex_color},
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
};

/// Single parsed tree/vegetation instance tuple `[x, y, z, rot_y_rad, scale]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VegetationTuple {
    /// Local or brush-relative position.
    pub position: Vec3,
    /// Rotation around +Y in radians (column 3 in `thinInstance-matrices-json`).
    pub rotation_y_rad: f32,
    /// Uniform instance scale (column 4 in `thinInstance-matrices-json`).
    pub scale: f32,
}

/// Zero-dependency parser for Shanhaibi `thinInstance-matrices-json` 5-tuple numeric arrays:
/// `[[x, y, z, rot_y_rad, scale], ...]`.
///
/// Column order verified against `kits/assets/*.json`:
/// - `col[0..3]`: `[x, y, z]`
/// - `col[3]`: `rot_y_rad` (radians)
/// - `col[4]`: `scale`
#[must_use]
pub fn parse_matrices_json_5tuple(bytes: &[u8]) -> Vec<VegetationTuple> {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut depth = 0_usize;
    let mut current_row: Vec<f32> = Vec::with_capacity(8);
    let mut num_buf = String::with_capacity(24);
    let mut row_valid = true;
    let mut in_string = false;
    let mut escaped = false;

    let flush_num = |buf: &mut String, row: &mut Vec<f32>, valid: &mut bool, in_row: bool| {
        if !buf.is_empty() {
            if in_row && *valid {
                if let Ok(v) = buf.parse::<f32>()
                    && v.is_finite()
                {
                    row.push(v);
                } else {
                    *valid = false;
                }
            }
            buf.clear();
        }
    };

    for ch in text.chars() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => {
                flush_num(&mut num_buf, &mut current_row, &mut row_valid, depth == 2);
                if depth >= 2 {
                    row_valid = false;
                }
                in_string = true;
            }
            '[' => {
                flush_num(&mut num_buf, &mut current_row, &mut row_valid, depth == 2);
                depth += 1;
                if depth == 2 {
                    current_row.clear();
                    row_valid = true;
                } else if depth > 2 {
                    row_valid = false;
                }
            }
            ']' => {
                flush_num(&mut num_buf, &mut current_row, &mut row_valid, depth == 2);
                if depth == 2 {
                    if row_valid && current_row.len() >= 5 {
                        out.push(VegetationTuple {
                            position: Vec3::new(current_row[0], current_row[1], current_row[2]),
                            rotation_y_rad: current_row[3],
                            scale: current_row[4].abs().clamp(0.05, 50.0),
                        });
                    }
                    current_row.clear();
                    row_valid = true;
                }
                depth = depth.saturating_sub(1);
            }
            ',' | ' ' | '\t' | '\r' | '\n' => {
                flush_num(&mut num_buf, &mut current_row, &mut row_valid, depth == 2);
            }
            '0'..='9' | '-' | '+' | '.' | 'e' | 'E' => {
                if depth == 2 && row_valid {
                    num_buf.push(ch);
                }
            }
            _ => {
                flush_num(&mut num_buf, &mut current_row, &mut row_valid, depth == 2);
                if depth >= 2 {
                    row_valid = false;
                }
            }
        }
    }
    out
}

/// Fixed number of palette differentiation buckets (`0..8`).
const PALETTE_BUCKET_COUNT: usize = 8;

/// Parent brush component controlling LOD/culling, wind sway, and GLTF primitive resolution.
#[derive(Component, Debug, Clone)]
pub struct VegetationBrushRuntime {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Resolved GLTF/GLB asset URL used to detect model changes during in-place updates.
    pub model_url: Option<String>,
    /// Optional GLTF handle for upgrading procedural foliage cards to real tree primitives.
    pub gltf_handle: Option<Handle<Gltf>>,
    /// True once GLTF primitives have been extracted (or no GLTF is configured).
    pub model_resolved: bool,
    /// Shared fallback mesh handle kept for newly spawned instances while GLTF loads.
    pub fallback_mesh: Handle<Mesh>,
    /// Cached extracted GLTF primitives (`(mesh, optional GltfMaterial asset id)`) so newly
    /// painted instances attach the real tree mesh immediately without flashing placeholders.
    pub resolved_primitives: Vec<(Handle<Mesh>, Option<AssetId<GltfMaterial>>)>,
    /// Cached tinted `StandardMaterial` handles keyed by `(GltfMaterial id, tint_bucket)`.
    pub resolved_mat_cache:
        HashMap<(Option<AssetId<GltfMaterial>>, usize), Handle<StandardMaterial>>,
    /// LOD detail threshold distance (meters).
    pub lod_distance: f32,
    /// Distance beyond which instances are hidden (`exceed-culled` / `cull_distance`).
    pub cull_distance: f32,
    /// Whether `exceed-culled` hides out-of-range trees.
    pub exceed_culled: bool,
    /// Standalone wind control vs scene weather wind.
    pub standalone_wind: bool,
    /// Wind sway frequency (Hz).
    pub sway_frequency: f32,
    /// Wind speed multiplier.
    pub wind_speed: f32,
    /// Wind direction angle in radians.
    pub wind_dir_rad: f32,
    /// Child instance entities belonging to this brush.
    pub child_entities: Vec<Entity>,
    /// Shared tint palette materials used by instances (for preserving differentiation on GLTF swap).
    pub palette_materials: Vec<Handle<StandardMaterial>>,
    /// Whether `tree-differentiation` (`interval-color-A`/`B`) tinting is active.
    pub diff_enabled: bool,
    /// Per-bucket differentiation tint colors (`interval-color-A` .. `interval-color-B`).
    pub palette_tints: Vec<Color>,
    /// Whether the owning `TwinSceneNode` is currently visible (`node.visible`).
    pub user_visible: bool,
}

/// Per-instance transform/culling metadata attached to each vegetation child entity.
#[derive(Component, Debug, Clone, Copy)]
pub struct VegetationInstanceRuntime {
    /// Owning canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning brush root entity.
    pub brush_entity: Entity,
    /// Local rest position.
    pub base_position: Vec3,
    /// Rest Y rotation in radians.
    pub base_rot_y: f32,
    /// Uniform rest scale.
    pub base_scale: f32,
    /// Deterministic wind phase offset.
    pub sway_phase: f32,
    /// LOD threshold distance (meters).
    pub lod_distance: f32,
    /// Culling distance (meters).
    pub cull_distance: f32,
    /// Palette bucket index (`0..8`).
    pub tint_bucket: usize,
}

fn read_prop_str<'a>(node: &'a TwinSceneNode, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(TwinPropValue::Str(s)) = node.extra_props.get(*key) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn read_prop_f32(node: &TwinSceneNode, keys: &[&str], default_val: f32) -> f32 {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            let parsed = match val {
                TwinPropValue::Float(f) => *f as f32,
                TwinPropValue::Int(i) => *i as f32,
                TwinPropValue::Str(s) => s.trim().parse::<f32>().unwrap_or(default_val),
                _ => continue,
            };
            if parsed.is_finite() {
                return parsed;
            }
        }
    }
    default_val
}

fn read_prop_bool(node: &TwinSceneNode, keys: &[&str], default_val: bool) -> bool {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                TwinPropValue::Bool(b) => return *b,
                TwinPropValue::Str(s) => {
                    let norm = s.trim().to_ascii_lowercase();
                    if matches!(norm.as_str(), "true" | "1") {
                        return true;
                    }
                    if matches!(norm.as_str(), "false" | "0") {
                        return false;
                    }
                    return default_val;
                }
                TwinPropValue::Int(i) => return *i != 0,
                _ => {}
            }
        }
    }
    default_val
}

/// Builds a lightweight crossed-card foliage + trunk procedural [`Mesh`] used as an immediate
/// placeholder before GLTF loading completes (or in headless tests).
#[must_use]
pub fn build_procedural_foliage_mesh() -> Mesh {
    // 2 crossed vertical foliage cards + 1 trunk prism (10 triangles total).
    let positions = vec![
        // Trunk quad A (narrow vertical strip)
        [-0.12, 0.0, 0.0],
        [0.12, 0.0, 0.0],
        [0.08, 1.8, 0.0],
        [-0.08, 1.8, 0.0],
        // Canopy card 1 (XY plane)
        [-1.35, 1.1, 0.0],
        [1.35, 1.1, 0.0],
        [1.05, 4.2, 0.0],
        [-1.05, 4.2, 0.0],
        // Canopy card 2 (ZY plane)
        [0.0, 1.1, -1.35],
        [0.0, 1.1, 1.35],
        [0.0, 4.2, 1.05],
        [0.0, 4.2, -1.05],
    ];
    let normals = vec![
        [0.0, 0.2, 1.0],
        [0.0, 0.2, 1.0],
        [0.0, 0.2, 1.0],
        [0.0, 0.2, 1.0],
        [0.0, 0.4, 0.9],
        [0.0, 0.4, 0.9],
        [0.0, 0.6, 0.8],
        [0.0, 0.6, 0.8],
        [0.9, 0.4, 0.0],
        [0.9, 0.4, 0.0],
        [0.8, 0.6, 0.0],
        [0.8, 0.6, 0.0],
    ];
    let uv0 = vec![
        [0.0, 1.0],
        [1.0, 1.0],
        [1.0, 0.0],
        [0.0, 0.0],
        [0.0, 1.0],
        [1.0, 1.0],
        [1.0, 0.0],
        [0.0, 0.0],
        [0.0, 1.0],
        [1.0, 1.0],
        [1.0, 0.0],
        [0.0, 0.0],
    ];
    let indices = vec![
        0, 1, 2, 0, 2, 3, // trunk
        4, 5, 6, 4, 6, 7, // canopy 1
        8, 9, 10, 8, 10, 11, // canopy 2
    ];

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uv0);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

fn lerp_color(a: Color, b: Color, t: f32) -> Color {
    let sa = a.to_srgba();
    let sb = b.to_srgba();
    let k = t.clamp(0.0, 1.0);
    Color::srgba(
        sa.red + (sb.red - sa.red) * k,
        sa.green + (sb.green - sa.green) * k,
        sa.blue + (sb.blue - sa.blue) * k,
        sa.alpha + (sb.alpha - sa.alpha) * k,
    )
}

struct ResolvedVegetationInstance {
    tuple: VegetationTuple,
    tint_bucket: usize,
    sway_phase: f32,
}

struct ResolvedVegetationParams {
    slot: usize,
    node_id: String,
    render_layer: RenderLayers,
    model_url: Option<String>,
    gltf_handle: Option<Handle<Gltf>>,
    eff_lod: f32,
    eff_cull: f32,
    exceed_culled: bool,
    standalone_wind: bool,
    sway_frequency: f32,
    wind_speed: f32,
    wind_dir_rad: f32,
    diff_enabled: bool,
    palette_tints: Vec<Color>,
    instances: Vec<ResolvedVegetationInstance>,
    root_transform: Transform,
    world_bounds: NodeWorldBounds,
    suppress_shadows: bool,
    receive_shadows: bool,
    user_visible: bool,
}

fn resolve_vegetation_params(
    ctx: &NodeSpawnContext<'_, '_, '_>,
) -> Option<ResolvedVegetationParams> {
    let Some(TwinNodePayload::VegetationBrush {
        brush_radius,
        density: _,
        size_min: _,
        size_max: _,
        rot_min_deg: _,
        rot_max_deg: _,
        lod_distance,
        cull_distance,
        instances,
    }) = &ctx.node.payload
    else {
        return None;
    };

    let matrices_url = read_prop_str(
        ctx.node,
        &[
            "matricesJsonUrl",
            "thinInstance-matrices-json",
            "matricesUrl",
        ],
    );
    let mut tuples: Vec<VegetationTuple> = if let Some(url) = matrices_url
        && let Some(hub) = ctx.binary_hub
        && let Some(bytes) = hub.get_json_blob(url)
    {
        parse_matrices_json_5tuple(bytes)
    } else {
        Vec::new()
    };

    if tuples.is_empty() {
        for inst in instances {
            tuples.push(VegetationTuple {
                position: Vec3::from_array(inst.position),
                rotation_y_rad: inst.rotation_y_deg.to_radians(),
                scale: inst.scale.abs().clamp(0.05, 50.0),
            });
        }
    }

    let model_url = read_prop_str(ctx.node, &["modelUrl", "gltfUrl", "model_url"])
        .or_else(|| {
            instances
                .first()
                .map(|i| i.model_url.as_str())
                .filter(|s| !s.is_empty())
        })
        .map(str::to_owned);
    let gltf_handle = model_url
        .as_deref()
        .and_then(|u| ctx.binary_hub?.resolve_gltf(u).cloned());

    let (lod_list_first, lod_list_last) = match ctx.node.extra_props.get("lod-radius") {
        Some(TwinPropValue::FloatList(vals)) if !vals.is_empty() => {
            let mut finite: Vec<f32> = vals
                .iter()
                .map(|v| *v as f32)
                .filter(|v| v.is_finite() && *v > 0.0)
                .collect();
            finite.sort_by(f32::total_cmp);
            (finite.first().copied(), finite.last().copied())
        }
        _ => (None, None),
    };
    let eff_lod = lod_list_first
        .unwrap_or_else(|| read_prop_f32(ctx.node, &["lod-radius", "lodDistance"], *lod_distance))
        .max(5.0);
    let exceed_culled = read_prop_bool(ctx.node, &["exceed-culled", "exceedCulled"], false);
    let eff_cull = lod_list_last
        .unwrap_or_else(|| read_prop_f32(ctx.node, &["cullDistance"], *cull_distance))
        .max(if exceed_culled { eff_lod } else { 0.0 });
    let standalone_wind = read_prop_bool(
        ctx.node,
        &["tree-standalone-wind-control", "standaloneWind"],
        false,
    );
    let sway_frequency = read_prop_f32(
        ctx.node,
        &["tree-sway-frequency", "swayFrequency", "main-freq"],
        1.0,
    )
    .clamp(0.0, 10.0);
    let raw_wind_speed = read_prop_f32(
        ctx.node,
        &["tree-wind-speed", "windSpeed", "wind-speed"],
        1.0,
    );
    let wind_speed = if raw_wind_speed > 20.0 {
        (raw_wind_speed / 25.0).clamp(0.0, 20.0)
    } else {
        raw_wind_speed.clamp(0.0, 20.0)
    };
    let wind_dir_rad = read_prop_f32(
        ctx.node,
        &["tree-wind-direction", "windDirection", "wind-direction"],
        0.0,
    )
    .to_radians();

    let diff_enabled = read_prop_bool(
        ctx.node,
        &["tree-differentiation", "treeDifferentiation"],
        true,
    );
    let color_a = read_prop_str(ctx.node, &["interval-color-A", "intervalColorA"])
        .and_then(parse_hex_color)
        .unwrap_or(Color::srgb(0.24, 0.56, 0.28));
    let color_b = read_prop_str(ctx.node, &["interval-color-B", "intervalColorB"])
        .and_then(parse_hex_color)
        .unwrap_or(Color::srgb(0.36, 0.68, 0.30));

    let main_freq = read_prop_f32(ctx.node, &["main-freq", "mainFreq"], 0.012).clamp(0.0005, 2.0);
    let moisture_strength =
        read_prop_f32(ctx.node, &["moisture-strength", "moistureStrength"], 0.15).clamp(0.0, 3.0);
    let warm_strength =
        read_prop_f32(ctx.node, &["warm-strength", "warmStrength"], 0.18).clamp(0.0, 3.0);
    let elevation_strength =
        read_prop_f32(ctx.node, &["elevation-strength", "elevationStrength"], 0.07).clamp(0.0, 3.0);
    let detail_amount =
        read_prop_f32(ctx.node, &["detail-amount", "detailAmount"], 0.08).clamp(0.0, 1.0);

    let palette_tints = build_vegetation_palette_tints(
        color_a,
        color_b,
        diff_enabled,
        warm_strength,
        moisture_strength,
    );

    let mut min_p = Vec3::splat(f32::INFINITY);
    let mut max_p = Vec3::splat(f32::NEG_INFINITY);
    let mut resolved_instances = Vec::with_capacity(tuples.len());
    for (idx, tup) in tuples.into_iter().enumerate() {
        min_p = min_p.min(tup.position);
        max_p = max_p.max(tup.position);

        let hash_val = ((tup.position.x * 12.9898 + tup.position.z * 78.233).sin() * 43758.547)
            .fract()
            .abs();
        let tint_bucket = if !diff_enabled {
            0
        } else {
            let nx = tup.position.x * main_freq;
            let nz = tup.position.z * main_freq;
            let spatial_macro = ((nx * 1.7 + (nz * 1.3).cos()).sin() * 0.5 + 0.5) * 0.65
                + ((nz * 2.1 - (nx * 1.1).sin()).cos() * 0.5 + 0.5) * 0.35;
            let elev_bias = (tup.position.y * 0.015 * elevation_strength).clamp(-0.35, 0.35);
            let combined =
                (spatial_macro * (1.0 - detail_amount) + hash_val * detail_amount + elev_bias)
                    .clamp(0.0, 0.9999);
            ((combined * PALETTE_BUCKET_COUNT as f32).floor() as usize)
                .min(PALETTE_BUCKET_COUNT - 1)
        };
        let sway_phase = (idx as f32 * 0.73) + hash_val * std::f32::consts::TAU;
        resolved_instances.push(ResolvedVegetationInstance {
            tuple: tup,
            tint_bucket,
            sway_phase,
        });
    }

    let scale = Vec3::new(
        if ctx.node.scale[0].is_finite() && ctx.node.scale[0].abs() > 1e-4 {
            ctx.node.scale[0]
        } else {
            1.0
        },
        if ctx.node.scale[1].is_finite() && ctx.node.scale[1].abs() > 1e-4 {
            ctx.node.scale[1]
        } else {
            1.0
        },
        if ctx.node.scale[2].is_finite() && ctx.node.scale[2].abs() > 1e-4 {
            ctx.node.scale[2]
        } else {
            1.0
        },
    );
    let mut root_transform = ctx.local_transform;
    root_transform.scale = scale;

    let span = if min_p.is_finite() && max_p.is_finite() {
        (max_p - min_p).max(Vec3::splat(brush_radius.max(2.0) * 2.0))
    } else {
        Vec3::splat(brush_radius.max(2.0) * 2.0)
    };
    let center = if min_p.is_finite() && max_p.is_finite() {
        ctx.world_transform.translation + (min_p + max_p) * 0.5
    } else {
        ctx.world_transform.translation
    };

    Some(ResolvedVegetationParams {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        render_layer: ctx.render_layer.clone(),
        model_url,
        gltf_handle,
        eff_lod,
        eff_cull,
        exceed_culled,
        standalone_wind,
        sway_frequency,
        wind_speed,
        wind_dir_rad,
        diff_enabled,
        palette_tints,
        instances: resolved_instances,
        root_transform,
        world_bounds: NodeWorldBounds {
            center: center.into(),
            size: [span.x, span.y.max(4.0), span.z],
        },
        suppress_shadows: should_suppress_shadow_casting(ctx.node),
        receive_shadows: ctx.node.receive_shadows,
        user_visible: ctx.node.visible,
    })
}

pub(crate) fn build_vegetation_palette_tints(
    color_a: Color,
    color_b: Color,
    diff_enabled: bool,
    warm_strength: f32,
    moisture_strength: f32,
) -> Vec<Color> {
    let mut palette_tints = Vec::with_capacity(PALETTE_BUCKET_COUNT);
    if !diff_enabled {
        palette_tints.resize(PALETTE_BUCKET_COUNT, Color::WHITE);
        return palette_tints;
    }
    let sa = color_a.to_srgba();
    let sb = color_b.to_srgba();
    let is_neutral_white = sa.red >= 0.96
        && sa.green >= 0.96
        && sa.blue >= 0.96
        && sb.red >= 0.96
        && sb.green >= 0.96
        && sb.blue >= 0.96;
    let warm = warm_strength.clamp(0.0, 3.0);
    let moist = moisture_strength.clamp(0.0, 3.0);

    for b in 0..PALETTE_BUCKET_COUNT {
        let t = b as f32 / (PALETTE_BUCKET_COUNT - 1) as f32;
        if is_neutral_white {
            // Centered botanical modulation (cool lush shaded -> neutral -> warm sunlit golden-olive)
            // so default `#ffffff`/`#ffffff` never saturates into clamped white across buckets.
            let cool_w = (1.0 - t) * (0.20 + moist * 0.28).clamp(0.08, 0.52);
            let sun_w = t * (0.20 + warm * 0.28).clamp(0.08, 0.55);
            let r = (0.94 - cool_w * 0.42 + sun_w * 0.24).clamp(0.55, 1.08);
            let g = (0.96 + cool_w * 0.08 + sun_w * 0.06).clamp(0.62, 1.06);
            let bl = (0.92 + cool_w * 0.16 - sun_w * 0.44).clamp(0.45, 1.04);
            palette_tints.push(Color::srgba(r, g, bl, sa.alpha));
        } else {
            let base_tint = lerp_color(color_a, color_b, t).to_srgba();
            let warm_shift = (t - 0.5) * (warm * 0.24).clamp(0.0, 0.42);
            let moist_shift = (0.5 - t) * (moist * 0.22).clamp(0.0, 0.38);
            palette_tints.push(Color::srgba(
                (base_tint.red + warm_shift).clamp(0.04, 1.05),
                (base_tint.green + moist_shift * 0.55).clamp(0.04, 1.05),
                (base_tint.blue + moist_shift - warm_shift * 0.5).clamp(0.04, 1.05),
                base_tint.alpha,
            ));
        }
    }
    palette_tints
}

pub(crate) fn tint_gltf_base_color(base_color: Color, tint: Color, diff_enabled: bool) -> Color {
    if !diff_enabled {
        return base_color;
    }
    let b_srgb = base_color.to_srgba();
    let t_srgb = tint.to_srgba();
    let b_lin = base_color.to_linear();
    let t_lin = tint.to_linear();
    let b_lum = 0.2126 * b_lin.red + 0.7152 * b_lin.green + 0.0722 * b_lin.blue;

    // Preserve natural woody bark/trunk tones instead of tinting trunks with canopy colors.
    let is_woody_bark =
        b_srgb.red > b_srgb.green * 1.12 && b_srgb.green >= b_srgb.blue && b_lum < 0.30;
    let is_subtle_botanical_mod = t_srgb.red >= 0.45 && t_srgb.green >= 0.55 && t_srgb.blue >= 0.35;

    let target = if is_subtle_botanical_mod {
        LinearRgba::new(
            (b_lin.red * t_lin.red).min(1.15),
            (b_lin.green * t_lin.green).min(1.15),
            (b_lin.blue * t_lin.blue).min(1.15),
            b_lin.alpha,
        )
    } else {
        // Luminance-preserving tint for saturated custom interval-color-A/B so dark GLB foliage
        // shifts cleanly toward the target palette without crushing into mud under WebGPU/WebGL2.
        let lum_scale = (0.55 + 0.45 * b_lum.clamp(0.0, 1.0)).clamp(0.45, 1.15);
        let tinted = LinearRgba::new(
            t_lin.red * lum_scale,
            t_lin.green * lum_scale,
            t_lin.blue * lum_scale,
            b_lin.alpha,
        );
        let blend = 0.65_f32;
        LinearRgba::new(
            b_lin.red * (1.0 - blend) + tinted.red * blend,
            b_lin.green * (1.0 - blend) + tinted.green * blend,
            b_lin.blue * (1.0 - blend) + tinted.blue * blend,
            b_lin.alpha,
        )
    };

    if is_woody_bark {
        let bark_blend = 0.15_f32;
        Color::LinearRgba(LinearRgba::new(
            b_lin.red * (1.0 - bark_blend) + target.red * bark_blend,
            b_lin.green * (1.0 - bark_blend) + target.green * bark_blend,
            b_lin.blue * (1.0 - bark_blend) + target.blue * bark_blend,
            b_lin.alpha,
        ))
    } else {
        Color::LinearRgba(target)
    }
}

/// Spawns a `TwinNodeKind::VegetationBrush` (`tree-manager`) root and child foliage instances.
pub fn spawn_vegetation_brush_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(resolved) = resolve_vegetation_params(ctx) else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let mut palette_materials = Vec::with_capacity(resolved.palette_tints.len());
    for &tint in &resolved.palette_tints {
        let handle = ctx.materials.add(StandardMaterial {
            base_color: tint,
            perceptual_roughness: 0.78,
            metallic: 0.0,
            double_sided: true,
            cull_mode: None,
            ..default()
        });
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, handle.clone());
        palette_materials.push(handle);
    }

    let fallback_mesh = ctx.meshes.add(build_procedural_foliage_mesh());

    let root_vis = if resolved.user_visible {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    };
    let mut root_cmd = ctx.commands.spawn((
        resolved.root_transform,
        root_vis,
        resolved.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        root_cmd.insert(ChildOf(parent));
    }
    let brush_entity = root_cmd.id();

    let mut child_entities = Vec::with_capacity(resolved.instances.len());
    for spec in &resolved.instances {
        let eff_bucket = if resolved.diff_enabled {
            spec.tint_bucket
        } else {
            0
        };
        let mat_handle = palette_materials[eff_bucket].clone();
        let mut child_cmd = ctx.commands.spawn((
            Mesh3d(fallback_mesh.clone()),
            MeshMaterial3d(mat_handle),
            Transform::from_translation(spec.tuple.position)
                .with_rotation(Quat::from_rotation_y(spec.tuple.rotation_y_rad))
                .with_scale(Vec3::splat(spec.tuple.scale)),
            Visibility::Inherited,
            resolved.render_layer.clone(),
            ChildOf(brush_entity),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
            VegetationInstanceRuntime {
                slot: ctx.slot,
                brush_entity,
                base_position: spec.tuple.position,
                base_rot_y: spec.tuple.rotation_y_rad,
                base_scale: spec.tuple.scale,
                sway_phase: spec.sway_phase,
                lod_distance: resolved.eff_lod,
                cull_distance: if resolved.exceed_culled {
                    resolved.eff_cull
                } else {
                    0.0
                },
                tint_bucket: spec.tint_bucket,
            },
        ));
        if resolved.suppress_shadows {
            child_cmd.insert(NotShadowCaster);
        }
        if !resolved.receive_shadows {
            child_cmd.insert(NotShadowReceiver);
        }
        let child_id = child_cmd.id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child_id);
        child_entities.push(child_id);
    }

    let model_resolved = resolved.gltf_handle.is_none();
    ctx.commands
        .entity(brush_entity)
        .insert(VegetationBrushRuntime {
            slot: ctx.slot,
            model_url: resolved.model_url,
            gltf_handle: resolved.gltf_handle,
            model_resolved,
            fallback_mesh,
            resolved_primitives: Vec::new(),
            resolved_mat_cache: HashMap::new(),
            lod_distance: resolved.eff_lod,
            cull_distance: resolved.eff_cull,
            exceed_culled: resolved.exceed_culled,
            standalone_wind: resolved.standalone_wind,
            sway_frequency: resolved.sway_frequency,
            wind_speed: resolved.wind_speed,
            wind_dir_rad: resolved.wind_dir_rad,
            child_entities,
            palette_materials,
            diff_enabled: resolved.diff_enabled,
            palette_tints: resolved.palette_tints,
            user_visible: resolved.user_visible,
        });

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, brush_entity);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, resolved.world_bounds);

    NodeSpawnOutcome::Handled
}

fn resolve_or_create_prim_mat_in_world(
    world: &mut World,
    state: &mut VegetationBrushRuntime,
    src_mat_id: Option<AssetId<GltfMaterial>>,
    bucket: usize,
) -> Option<Handle<StandardMaterial>> {
    if let Some(cached) = state.resolved_mat_cache.get(&(src_mat_id, bucket)) {
        return Some(cached.clone());
    }
    let gmat_clone = src_mat_id.and_then(|gm_id| {
        world
            .get_resource::<Assets<GltfMaterial>>()
            .and_then(|gm| gm.get(gm_id))
            .cloned()
    });
    if let Some(g_mat) = gmat_clone
        && let Some(mut std_mats) = world.get_resource_mut::<Assets<StandardMaterial>>()
    {
        let tint = state
            .palette_tints
            .get(bucket)
            .copied()
            .unwrap_or(Color::WHITE);
        let base_color = tint_gltf_base_color(g_mat.base_color, tint, state.diff_enabled);
        let handle = std_mats.add(StandardMaterial {
            base_color,
            base_color_texture: g_mat.base_color_texture.clone(),
            perceptual_roughness: g_mat.perceptual_roughness,
            metallic: g_mat.metallic,
            metallic_roughness_texture: g_mat.metallic_roughness_texture.clone(),
            normal_map_texture: g_mat.normal_map_texture.clone(),
            occlusion_texture: g_mat.occlusion_texture.clone(),
            double_sided: g_mat.double_sided,
            cull_mode: g_mat.cull_mode,
            alpha_mode: g_mat.alpha_mode,
            ..default()
        });
        state
            .resolved_mat_cache
            .insert((src_mat_id, bucket), handle.clone());
        return Some(handle);
    }
    state.palette_materials.get(bucket).cloned()
}

/// Queues a zero-despawn in-place update for an existing `VegetationBrush` entity so painting,
/// erasing, editing path distributions, or tweaking LOD/wind/differentiation never flickers
/// sibling entities or flashes trees back to crossed-card placeholders.
pub fn queue_vegetation_in_place_update(
    entity: Entity,
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
) -> bool {
    let Some(resolved) = resolve_vegetation_params(ctx) else {
        return false;
    };

    ctx.visual_registry
        .set_world_bounds(resolved.slot, &resolved.node_id, resolved.world_bounds);

    ctx.commands.queue(move |world: &mut World| {
        apply_vegetation_in_place_update_in_world(world, entity, resolved);
    });

    true
}

#[allow(clippy::too_many_lines)]
fn apply_vegetation_in_place_update_in_world(
    world: &mut World,
    entity: Entity,
    resolved: ResolvedVegetationParams,
) {
    let Some(mut state) = world.get::<VegetationBrushRuntime>(entity).cloned() else {
        return;
    };

    if let Ok(mut root_mut) = world.get_entity_mut(entity) {
        if let Some(mut tf) = root_mut.get_mut::<Transform>() {
            if *tf != resolved.root_transform {
                *tf = resolved.root_transform;
            }
        } else {
            root_mut.insert(resolved.root_transform);
        }
        let target_root_vis = if resolved.user_visible {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        if let Some(mut vis) = root_mut.get_mut::<Visibility>() {
            if *vis != target_root_vis {
                *vis = target_root_vis;
            }
        } else {
            root_mut.insert(target_root_vis);
        }
    }
    state.user_visible = resolved.user_visible;

    let model_changed =
        state.model_url != resolved.model_url || state.gltf_handle != resolved.gltf_handle;
    if model_changed {
        state.model_url.clone_from(&resolved.model_url);
        state.gltf_handle = resolved.gltf_handle.clone();
        state.resolved_primitives.clear();
        state.resolved_mat_cache.clear();
        state.model_resolved = state.gltf_handle.is_none();

        for &child in &state.child_entities {
            let sub_children: Vec<Entity> = world
                .get::<Children>(child)
                .map(|c| c.iter().collect())
                .unwrap_or_default();
            for sub in sub_children {
                if let Ok(emut) = world.get_entity_mut(sub) {
                    emut.despawn();
                }
            }
        }
    }

    state.lod_distance = resolved.eff_lod;
    state.cull_distance = resolved.eff_cull;
    state.exceed_culled = resolved.exceed_culled;
    state.standalone_wind = resolved.standalone_wind;
    state.sway_frequency = resolved.sway_frequency;
    state.wind_speed = resolved.wind_speed;
    state.wind_dir_rad = resolved.wind_dir_rad;

    let diff_or_palette_changed = state.diff_enabled != resolved.diff_enabled
        || state.palette_tints != resolved.palette_tints;
    state.diff_enabled = resolved.diff_enabled;
    state.palette_tints.clone_from(&resolved.palette_tints);

    // Ensure palette materials exist and mutate base_color in-place.
    if let Some(mut std_mats) = world.get_resource_mut::<Assets<StandardMaterial>>() {
        for (b, &tint) in state.palette_tints.iter().enumerate() {
            if let Some(handle) = state.palette_materials.get(b) {
                if let Some(mut mat) = std_mats.get_mut(handle) {
                    mat.base_color = tint;
                }
            } else {
                let handle = std_mats.add(StandardMaterial {
                    base_color: tint,
                    perceptual_roughness: 0.78,
                    metallic: 0.0,
                    double_sided: true,
                    cull_mode: None,
                    ..default()
                });
                state.palette_materials.push(handle);
            }
        }
    }

    // Re-tint cached GLTF StandardMaterials in-place without recreating handles.
    if diff_or_palette_changed && !state.resolved_mat_cache.is_empty() {
        let tint_updates: Vec<(Handle<StandardMaterial>, Color)> = {
            let gltf_mats = world.get_resource::<Assets<GltfMaterial>>();
            state
                .resolved_mat_cache
                .iter()
                .filter_map(|(&(src_mat_id, bucket), handle)| {
                    let gm_id = src_mat_id?;
                    let g_mat = gltf_mats?.get(gm_id)?;
                    let tint = state
                        .palette_tints
                        .get(bucket)
                        .copied()
                        .unwrap_or(Color::WHITE);
                    let next_color =
                        tint_gltf_base_color(g_mat.base_color, tint, state.diff_enabled);
                    Some((handle.clone(), next_color))
                })
                .collect()
        };
        if let Some(mut std_mats) = world.get_resource_mut::<Assets<StandardMaterial>>() {
            for (handle, next_color) in tint_updates {
                if let Some(mut mat) = std_mats.get_mut(&handle) {
                    mat.base_color = next_color;
                }
            }
        }
    }

    let use_gltf_prims = state.model_resolved && !state.resolved_primitives.is_empty();
    let eff_cull = if resolved.exceed_culled {
        resolved.eff_cull
    } else {
        0.0
    };
    let old_len = state.child_entities.len();
    let new_len = resolved.instances.len();
    let common_len = old_len.min(new_len);

    // 1. Update surviving instances in-place (preserving exact Entity IDs).
    for idx in 0..common_len {
        let child = state.child_entities[idx];
        if world.get_entity(child).is_err() {
            continue;
        }
        let spec = &resolved.instances[idx];
        let eff_bucket = if state.diff_enabled {
            spec.tint_bucket
        } else {
            0
        };

        let (prev_bucket, prev_rot_y) = world
            .get::<VegetationInstanceRuntime>(child)
            .map_or((None, None), |inst| {
                (Some(inst.tint_bucket), Some(inst.base_rot_y))
            });

        if let Ok(mut cmut) = world.get_entity_mut(child) {
            if let Some(mut tf) = cmut.get_mut::<Transform>() {
                tf.translation = spec.tuple.position;
                tf.scale = Vec3::splat(spec.tuple.scale);
                if prev_rot_y.is_none_or(|r| (r - spec.tuple.rotation_y_rad).abs() > 1e-5) {
                    tf.rotation = Quat::from_rotation_y(spec.tuple.rotation_y_rad);
                }
            }
            if let Some(mut inst) = cmut.get_mut::<VegetationInstanceRuntime>() {
                inst.base_position = spec.tuple.position;
                inst.base_rot_y = spec.tuple.rotation_y_rad;
                inst.base_scale = spec.tuple.scale;
                inst.sway_phase = spec.sway_phase;
                inst.lod_distance = resolved.eff_lod;
                inst.cull_distance = eff_cull;
                inst.tint_bucket = spec.tint_bucket;
            }
            if resolved.suppress_shadows {
                if !cmut.contains::<NotShadowCaster>() {
                    cmut.insert(NotShadowCaster);
                }
            } else if cmut.contains::<NotShadowCaster>() {
                cmut.remove::<NotShadowCaster>();
            }
            if !resolved.receive_shadows {
                if !cmut.contains::<NotShadowReceiver>() {
                    cmut.insert(NotShadowReceiver);
                }
            } else if cmut.contains::<NotShadowReceiver>() {
                cmut.remove::<NotShadowReceiver>();
            }
        }

        if model_changed {
            let fallback_mesh = state.fallback_mesh.clone();
            let fallback_mat = state.palette_materials[eff_bucket].clone();
            if let Ok(mut cmut) = world.get_entity_mut(child) {
                cmut.insert((Mesh3d(fallback_mesh), MeshMaterial3d(fallback_mat)));
            }
        } else if prev_bucket != Some(spec.tint_bucket) || diff_or_palette_changed {
            if use_gltf_prims {
                let prim0_mat_id = state.resolved_primitives[0].1;
                if let Some(prim0_mat) =
                    resolve_or_create_prim_mat_in_world(world, &mut state, prim0_mat_id, eff_bucket)
                    && let Ok(mut cmut) = world.get_entity_mut(child)
                {
                    cmut.insert(MeshMaterial3d(prim0_mat));
                }
                let sub_children: Vec<Entity> = world
                    .get::<Children>(child)
                    .map(|c| c.iter().collect())
                    .unwrap_or_default();
                let extra_prims: Vec<(Handle<Mesh>, Option<AssetId<GltfMaterial>>)> =
                    state.resolved_primitives.iter().skip(1).cloned().collect();
                for (sub, (_, extra_mat_id)) in sub_children.into_iter().zip(extra_prims) {
                    if let Some(m) = resolve_or_create_prim_mat_in_world(
                        world,
                        &mut state,
                        extra_mat_id,
                        eff_bucket,
                    ) && let Ok(mut smut) = world.get_entity_mut(sub)
                    {
                        smut.insert(MeshMaterial3d(m));
                    }
                }
            } else if let Some(fallback_mat) = state.palette_materials.get(eff_bucket).cloned()
                && let Ok(mut cmut) = world.get_entity_mut(child)
            {
                cmut.insert(MeshMaterial3d(fallback_mat));
            }
        }
    }

    // 2. Spawn newly painted instances immediately with cached GLTF primitives (zero placeholder flash).
    for spec in resolved.instances.iter().skip(old_len) {
        let eff_bucket = if state.diff_enabled {
            spec.tint_bucket
        } else {
            0
        };
        let (prim0_mesh, prim0_mat) = if use_gltf_prims {
            let (prim_mesh, mat_id) = state.resolved_primitives[0].clone();
            let mat = resolve_or_create_prim_mat_in_world(world, &mut state, mat_id, eff_bucket)
                .unwrap_or_else(|| state.palette_materials[eff_bucket].clone());
            (prim_mesh, mat)
        } else {
            (
                state.fallback_mesh.clone(),
                state.palette_materials[eff_bucket].clone(),
            )
        };

        let mut child_ent = world.spawn((
            Mesh3d(prim0_mesh),
            MeshMaterial3d(prim0_mat),
            Transform::from_translation(spec.tuple.position)
                .with_rotation(Quat::from_rotation_y(spec.tuple.rotation_y_rad))
                .with_scale(Vec3::splat(spec.tuple.scale)),
            Visibility::Inherited,
            resolved.render_layer.clone(),
            ChildOf(entity),
            TwinSceneEntity {
                slot: resolved.slot,
                layer_id: resolved.node_id.clone(),
                is_root: false,
            },
            VegetationInstanceRuntime {
                slot: resolved.slot,
                brush_entity: entity,
                base_position: spec.tuple.position,
                base_rot_y: spec.tuple.rotation_y_rad,
                base_scale: spec.tuple.scale,
                sway_phase: spec.sway_phase,
                lod_distance: resolved.eff_lod,
                cull_distance: eff_cull,
                tint_bucket: spec.tint_bucket,
            },
        ));
        if resolved.suppress_shadows {
            child_ent.insert(NotShadowCaster);
        }
        if !resolved.receive_shadows {
            child_ent.insert(NotShadowReceiver);
        }
        let child_id = child_ent.id();

        if use_gltf_prims && state.resolved_primitives.len() > 1 {
            let extra_prims: Vec<(Handle<Mesh>, Option<AssetId<GltfMaterial>>)> =
                state.resolved_primitives.iter().skip(1).cloned().collect();
            for (extra_mesh, extra_mat_id) in extra_prims {
                let extra_mat = resolve_or_create_prim_mat_in_world(
                    world,
                    &mut state,
                    extra_mat_id,
                    eff_bucket,
                );
                let mut sub = world.spawn((
                    Mesh3d(extra_mesh),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    resolved.render_layer.clone(),
                    ChildOf(child_id),
                    TwinSceneEntity {
                        slot: resolved.slot,
                        layer_id: resolved.node_id.clone(),
                        is_root: false,
                    },
                ));
                if let Some(m) = extra_mat {
                    sub.insert(MeshMaterial3d(m));
                }
                if resolved.suppress_shadows {
                    sub.insert(NotShadowCaster);
                }
                if !resolved.receive_shadows {
                    sub.insert(NotShadowReceiver);
                }
            }
        }
        state.child_entities.push(child_id);
    }

    // 3. Despawn ONLY removed instances (e.g., erased trees).
    for removed in state.child_entities.drain(new_len..) {
        if let Ok(emut) = world.get_entity_mut(removed) {
            emut.despawn();
        }
    }

    if let Some(mut registry) = world.get_resource_mut::<NodeVisualRegistry>() {
        registry.set_children(
            resolved.slot,
            &resolved.node_id,
            state.child_entities.clone(),
        );
    }

    if let Some(mut brush_mut) = world.get_mut::<VegetationBrushRuntime>(entity) {
        *brush_mut = state;
    }
}

/// Resolves loaded GLTF primitive meshes & materials onto pending [`VegetationBrushRuntime`] instances.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
pub fn resolve_pending_vegetation_models(
    mut commands: Commands,
    gltfs: Option<Res<Assets<Gltf>>>,
    gltf_meshes: Option<Res<Assets<GltfMesh>>>,
    gltf_materials: Option<Res<Assets<GltfMaterial>>>,
    mut std_materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut brushes: Query<&mut VegetationBrushRuntime>,
    instances: Query<(
        &VegetationInstanceRuntime,
        Option<&RenderLayers>,
        Option<&NotShadowCaster>,
        Option<&NotShadowReceiver>,
        Option<&TwinSceneEntity>,
    )>,
) {
    let (Some(gltf_assets), Some(mesh_assets)) = (gltfs, gltf_meshes) else {
        return;
    };

    for mut brush in &mut brushes {
        if brush.model_resolved {
            continue;
        }
        let Some(gltf_handle) = brush.gltf_handle.as_ref() else {
            brush.model_resolved = true;
            continue;
        };
        let Some(gltf) = gltf_assets.get(gltf_handle) else {
            continue;
        };

        let mut resolved_prims: Vec<(Handle<Mesh>, Option<AssetId<GltfMaterial>>)> = Vec::new();
        for gm_handle in &gltf.meshes {
            let Some(gm) = mesh_assets.get(gm_handle) else {
                continue;
            };
            for prim in &gm.primitives {
                resolved_prims.push((prim.mesh.clone(), prim.material.as_ref().map(Handle::id)));
            }
        }

        if resolved_prims.is_empty() {
            continue;
        }

        let mut mat_cache: HashMap<
            (Option<AssetId<GltfMaterial>>, usize),
            Handle<StandardMaterial>,
        > = HashMap::new();

        for &child in &brush.child_entities {
            let Ok((inst, child_layers, no_caster, no_receiver, twin_ent)) = instances.get(child)
            else {
                continue;
            };
            let bucket = if brush.diff_enabled {
                inst.tint_bucket
            } else {
                0
            };

            let mut resolve_prim_mat =
                |src_mat_id: Option<AssetId<GltfMaterial>>| -> Option<Handle<StandardMaterial>> {
                    if let Some(cached) = mat_cache.get(&(src_mat_id, bucket)) {
                        return Some(cached.clone());
                    }
                    if let Some(gm_id) = src_mat_id
                        && let Some(g_mat) = gltf_materials.as_deref().and_then(|gm| gm.get(gm_id))
                        && let Some(mats) = std_materials.as_deref_mut()
                    {
                        let tint = brush
                            .palette_tints
                            .get(bucket)
                            .copied()
                            .unwrap_or(Color::WHITE);
                        let base_color =
                            tint_gltf_base_color(g_mat.base_color, tint, brush.diff_enabled);
                        let handle = mats.add(StandardMaterial {
                            base_color,
                            base_color_texture: g_mat.base_color_texture.clone(),
                            perceptual_roughness: g_mat.perceptual_roughness,
                            metallic: g_mat.metallic,
                            metallic_roughness_texture: g_mat.metallic_roughness_texture.clone(),
                            normal_map_texture: g_mat.normal_map_texture.clone(),
                            occlusion_texture: g_mat.occlusion_texture.clone(),
                            double_sided: g_mat.double_sided,
                            cull_mode: g_mat.cull_mode,
                            alpha_mode: g_mat.alpha_mode,
                            ..default()
                        });
                        mat_cache.insert((src_mat_id, bucket), handle.clone());
                        return Some(handle);
                    }
                    brush.palette_materials.get(bucket).cloned()
                };

            let (ref prim0_mesh, prim0_mat_id) = resolved_prims[0];
            let prim0_mat = resolve_prim_mat(prim0_mat_id);
            let mut ecmd = commands.entity(child);
            ecmd.insert(Mesh3d(prim0_mesh.clone()));
            if let Some(m) = prim0_mat {
                ecmd.insert(MeshMaterial3d(m));
            }

            let layers = child_layers
                .cloned()
                .unwrap_or_else(|| RenderLayers::layer(inst.slot));
            for (extra_mesh, extra_mat_id) in resolved_prims.iter().skip(1) {
                let extra_mat = resolve_prim_mat(*extra_mat_id);
                let mut sub = commands.spawn((
                    Mesh3d(extra_mesh.clone()),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    layers.clone(),
                    ChildOf(child),
                ));
                if let Some(m) = extra_mat {
                    sub.insert(MeshMaterial3d(m));
                }
                if let Some(te) = twin_ent {
                    sub.insert(TwinSceneEntity {
                        slot: te.slot,
                        layer_id: te.layer_id.clone(),
                        is_root: false,
                    });
                }
                if no_caster.is_some() {
                    sub.insert(NotShadowCaster);
                }
                if no_receiver.is_some() {
                    sub.insert(NotShadowReceiver);
                }
            }
        }
        brush.resolved_primitives = resolved_prims;
        brush.resolved_mat_cache = mat_cache;
        brush.model_resolved = true;
    }
}

/// Applies camera distance culling (`lod_distance` / `exceed-culled`), `Light3dRuntimeState`
/// safety hiding, and wind sway animation in `PostUpdate`.
#[allow(clippy::type_complexity)]
pub fn update_vegetation_lod_and_wind(
    time: Option<Res<Time>>,
    light3d: Option<Res<Light3dRuntimeState>>,
    weather: Option<Res<WeatherRuntimeState>>,
    room_culling: Option<Res<crate::models::RoomCullingState>>,
    cameras: Query<(&GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut brushes: Query<
        (Entity, &VegetationBrushRuntime, &mut Visibility),
        Without<VegetationInstanceRuntime>,
    >,
    mut instances: Query<
        (
            &VegetationInstanceRuntime,
            &GlobalTransform,
            &mut Transform,
            &mut Visibility,
        ),
        Without<Camera3d>,
    >,
) {
    let elapsed = time.as_deref().map_or(0.0, Time::elapsed_secs);

    let mut slot_cam_pos: [Option<Vec3>; 32] = [None; 32];
    let mut fallback_cam: Option<Vec3> = None;
    for (cam_tf, layers) in &cameras {
        let pos = cam_tf.translation();
        if fallback_cam.is_none() {
            fallback_cam = Some(pos);
        }
        if let Some(rl) = layers {
            for (slot, entry) in slot_cam_pos.iter_mut().enumerate() {
                if rl.intersects(&RenderLayers::layer(slot)) && entry.is_none() {
                    *entry = Some(pos);
                }
            }
        }
    }

    for (_, brush, mut vis) in &mut brushes {
        let l3d_culled = light3d.as_deref().is_some_and(|l| l.is_active(brush.slot));
        let room_culled = room_culling
            .as_deref()
            .is_some_and(|rc| rc.foliage_culled_slots.contains(&brush.slot));
        let target_vis = if !brush.user_visible || l3d_culled || room_culled {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };
        if *vis != target_vis {
            *vis = target_vis;
        }
    }

    for (inst, global_tf, mut transform, mut vis) in &mut instances {
        let user_hidden = brushes
            .get(inst.brush_entity)
            .is_ok_and(|(_, b, _)| !b.user_visible);
        if user_hidden
            || light3d.as_deref().is_some_and(|l| l.is_active(inst.slot))
            || room_culling
                .as_deref()
                .is_some_and(|rc| rc.foliage_culled_slots.contains(&inst.slot))
        {
            if *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
            continue;
        }

        let cam_pos = slot_cam_pos
            .get(inst.slot)
            .copied()
            .flatten()
            .or(fallback_cam);

        let dist = cam_pos.map_or(0.0, |cp| cp.distance(global_tf.translation()));
        let culled = inst.cull_distance > 0.5 && dist > inst.cull_distance;
        let target_vis = if culled {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };
        if *vis != target_vis {
            *vis = target_vis;
        }
        if culled {
            continue;
        }

        if inst.lod_distance <= 0.0 || dist <= inst.lod_distance {
            let (wind_speed, wind_dir) = if let Ok((_, brush, _)) = brushes.get(inst.brush_entity) {
                if brush.standalone_wind {
                    (brush.wind_speed, brush.wind_dir_rad)
                } else if let Some(w_vec) = weather.as_deref().map(|wr| wr.wind_vec(inst.slot)) {
                    let spd = w_vec.length();
                    let dir = w_vec.y.atan2(w_vec.x);
                    (spd.max(brush.wind_speed * 0.25), dir)
                } else {
                    (brush.wind_speed, brush.wind_dir_rad)
                }
            } else {
                (1.0, 0.0)
            };

            let freq = brushes
                .get(inst.brush_entity)
                .map_or(1.2, |(_, b, _)| b.sway_frequency);
            let amp = (0.015_f32 * wind_speed.clamp(0.0, 12.0)).clamp(0.0, 0.14);
            let phase = elapsed * freq * 2.2 + inst.sway_phase;
            let sway = phase.sin() * amp;
            let sway_x = sway * wind_dir.cos();
            let sway_z = sway * wind_dir.sin();
            transform.rotation = Quat::from_euler(EulerRot::YXZ, inst.base_rot_y, sway_x, sway_z);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_kit_5tuple_matrices_without_swapping_rot_and_scale() {
        // Real format from kits/assets/57a79adc...json and 6bb56379...json: [x, y, z, rot_y_rad, scale]
        let blob = br#"[
            [-34.87, 6.82, 30.92, 9.02898, 1.2],
            [-2.276, 6.832, 29.058, -0.1385669, 1.1],
            [-41.472, 6.900, -48.299, 9.1755351, 0.55]
        ]"#;
        let parsed = parse_matrices_json_5tuple(blob);
        assert_eq!(parsed.len(), 3);

        assert!((parsed[0].position.x - (-34.87)).abs() < 1e-4);
        assert!((parsed[0].position.y - 6.82).abs() < 1e-4);
        assert!((parsed[0].position.z - 30.92).abs() < 1e-4);
        assert!((parsed[0].rotation_y_rad - 9.02898).abs() < 1e-4);
        assert!((parsed[0].scale - 1.2).abs() < 1e-4);

        assert!((parsed[1].rotation_y_rad - (-0.1385669)).abs() < 1e-5);
        assert!((parsed[1].scale - 1.1).abs() < 1e-4);

        assert!((parsed[2].rotation_y_rad - 9.175_535).abs() < 1e-4);
        assert!((parsed[2].scale - 0.55).abs() < 1e-4);
    }

    #[test]
    fn procedural_foliage_mesh_is_valid_non_empty() {
        let mesh = build_procedural_foliage_mesh();
        assert_eq!(mesh.count_vertices(), 12);
        assert_eq!(mesh.indices().map(Indices::len), Some(18));
    }

    #[test]
    fn parses_matrices_5tuple_rejects_nan_overflow_and_nested_arrays_without_shifting() {
        assert!(parse_matrices_json_5tuple(b"[[1.0, 2.0, 3.0, NaN, 1.5, 9.9]]").is_empty());
        assert!(parse_matrices_json_5tuple(b"[[1.0, 2.0, 3.0, 1e500, 1.5, 9.9]]").is_empty());
        assert!(parse_matrices_json_5tuple(b"[[1.0, 2.0, [88.0, 99.0], 4.0, 5.0]]").is_empty());
        // Valid row after an invalid row must still parse accurately.
        let mixed = br#"[[1.0, 2.0, 3.0, NaN, 1.5], [10.0, 20.0, 30.0, 0.5, 1.25]]"#;
        let parsed = parse_matrices_json_5tuple(mixed);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].position, Vec3::new(10.0, 20.0, 30.0));
        assert!((parsed[0].rotation_y_rad - 0.5).abs() < 1e-6);
        assert!((parsed[0].scale - 1.25).abs() < 1e-6);
    }

    #[test]
    fn read_prop_bool_is_case_insensitive_for_string_booleans() {
        let mut node = TwinSceneNode::default();
        node.extra_props
            .insert("exceed-culled".into(), TwinPropValue::Str("FALSE".into()));
        assert!(!read_prop_bool(&node, &["exceed-culled"], true));

        node.extra_props
            .insert("exceed-culled".into(), TwinPropValue::Str(" True ".into()));
        assert!(read_prop_bool(&node, &["exceed-culled"], false));
    }

    #[test]
    fn resolve_pending_vegetation_models_extracts_all_primitives_and_caches_differentiation_tints()
    {
        use bevy::gltf::GltfPrimitive;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<Gltf>>()
            .init_resource::<Assets<GltfMesh>>()
            .init_resource::<Assets<GltfMaterial>>()
            .init_resource::<Assets<StandardMaterial>>()
            .add_systems(Update, resolve_pending_vegetation_models);

        let trunk_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(build_procedural_foliage_mesh());
        let leaf_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(build_procedural_foliage_mesh());

        let trunk_gmat = app
            .world_mut()
            .resource_mut::<Assets<GltfMaterial>>()
            .add(GltfMaterial {
                base_color: Color::WHITE,
                ..default()
            });
        let leaf_gmat = app
            .world_mut()
            .resource_mut::<Assets<GltfMaterial>>()
            .add(GltfMaterial {
                base_color: Color::WHITE,
                ..default()
            });

        let gm_handle = app
            .world_mut()
            .resource_mut::<Assets<GltfMesh>>()
            .add(GltfMesh {
                index: 0,
                name: "tree".into(),
                primitives: vec![
                    GltfPrimitive {
                        index: 0,
                        parent_mesh_index: 0,
                        name: "trunk".into(),
                        mesh: trunk_mesh.clone(),
                        material: Some(trunk_gmat.clone()),
                        extras: None,
                        material_extras: None,
                    },
                    GltfPrimitive {
                        index: 1,
                        parent_mesh_index: 0,
                        name: "leaves".into(),
                        mesh: leaf_mesh.clone(),
                        material: Some(leaf_gmat.clone()),
                        extras: None,
                        material_extras: None,
                    },
                ],
                extras: None,
            });

        let gltf_handle = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: vec![],
            named_scenes: Default::default(),
            meshes: vec![gm_handle],
            named_meshes: Default::default(),
            materials: vec![trunk_gmat, leaf_gmat],
            named_materials: Default::default(),
            nodes: vec![],
            named_nodes: Default::default(),
            skins: vec![],
            named_skins: Default::default(),
            default_scene: None,
            animations: vec![],
            named_animations: Default::default(),
            source: None,
        });

        let brush_e = app.world_mut().spawn_empty().id();
        let inst_0 = app
            .world_mut()
            .spawn((
                RenderLayers::layer(0),
                ChildOf(brush_e),
                VegetationInstanceRuntime {
                    slot: 0,
                    brush_entity: brush_e,
                    base_position: Vec3::ZERO,
                    base_rot_y: 0.0,
                    base_scale: 1.0,
                    sway_phase: 0.0,
                    lod_distance: 50.0,
                    cull_distance: 100.0,
                    tint_bucket: 0,
                },
            ))
            .id();
        let inst_1 = app
            .world_mut()
            .spawn((
                RenderLayers::layer(0),
                ChildOf(brush_e),
                VegetationInstanceRuntime {
                    slot: 0,
                    brush_entity: brush_e,
                    base_position: Vec3::new(3.0, 0.0, 0.0),
                    base_rot_y: 0.0,
                    base_scale: 1.0,
                    sway_phase: 0.5,
                    lod_distance: 50.0,
                    cull_distance: 100.0,
                    tint_bucket: 1,
                },
            ))
            .id();
        let inst_0_dup = app
            .world_mut()
            .spawn((
                RenderLayers::layer(0),
                ChildOf(brush_e),
                VegetationInstanceRuntime {
                    slot: 0,
                    brush_entity: brush_e,
                    base_position: Vec3::new(6.0, 0.0, 0.0),
                    base_rot_y: 0.0,
                    base_scale: 1.0,
                    sway_phase: 1.0,
                    lod_distance: 50.0,
                    cull_distance: 100.0,
                    tint_bucket: 0,
                },
            ))
            .id();

        app.world_mut()
            .entity_mut(brush_e)
            .insert(VegetationBrushRuntime {
                slot: 0,
                model_url: Some("/kits/modellib/glb/vegetation/aerial-pine.glb".into()),
                gltf_handle: Some(gltf_handle),
                model_resolved: false,
                fallback_mesh: trunk_mesh.clone(),
                resolved_primitives: Vec::new(),
                resolved_mat_cache: HashMap::new(),
                lod_distance: 50.0,
                cull_distance: 100.0,
                exceed_culled: false,
                standalone_wind: false,
                sway_frequency: 1.2,
                wind_speed: 1.0,
                wind_dir_rad: 0.0,
                child_entities: vec![inst_0, inst_1, inst_0_dup],
                palette_materials: vec![],
                diff_enabled: true,
                palette_tints: vec![Color::srgb(0.2, 0.6, 0.2), Color::srgb(0.8, 0.3, 0.1)],
                user_visible: true,
            });

        app.update();

        let resolved_brush = app
            .world()
            .get::<VegetationBrushRuntime>(brush_e)
            .expect("brush");
        assert!(resolved_brush.model_resolved);
        assert_eq!(resolved_brush.resolved_primitives.len(), 2);
        assert!(!resolved_brush.resolved_mat_cache.is_empty());
        // Primary primitive assigned directly to instances.
        assert_eq!(
            app.world().get::<Mesh3d>(inst_0).expect("mesh0").0,
            trunk_mesh
        );
        let mat0 = &app
            .world()
            .get::<MeshMaterial3d<StandardMaterial>>(inst_0)
            .expect("mat0")
            .0;
        let mat1 = &app
            .world()
            .get::<MeshMaterial3d<StandardMaterial>>(inst_1)
            .expect("mat1")
            .0;
        let mat0_dup = &app
            .world()
            .get::<MeshMaterial3d<StandardMaterial>>(inst_0_dup)
            .expect("mat0dup")
            .0;
        // Same tint bucket shares cached material handle; different tint buckets get distinct tints.
        assert_eq!(mat0.id(), mat0_dup.id());
        assert_ne!(mat0.id(), mat1.id());

        // Additional primitive spawned as child entity with Mesh3d + MeshMaterial3d + RenderLayers.
        let mut child_leaf_count = 0;
        let mut q = app.world_mut().query::<(
            &ChildOf,
            &Mesh3d,
            &MeshMaterial3d<StandardMaterial>,
            &RenderLayers,
        )>();
        for (parent, m, _, rl) in q.iter(app.world()) {
            if (parent.parent() == inst_0
                || parent.parent() == inst_1
                || parent.parent() == inst_0_dup)
                && m.0 == leaf_mesh
            {
                assert!(rl.intersects(&RenderLayers::layer(0)));
                child_leaf_count += 1;
            }
        }
        assert_eq!(child_leaf_count, 3);
    }

    #[test]
    fn vegetation_brush_empty_instances_spawns_zero_phantom_trees() {
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<NodeVisualRegistry>();

        let mut node = TwinSceneNode {
            id: "veg-empty".into(),
            name: "鸟瞰松".into(),
            kind: TwinNodeKind::VegetationBrush,
            visible: true,
            payload: Some(TwinNodePayload::VegetationBrush {
                brush_radius: 10.0,
                density: 35.0,
                size_min: 0.8,
                size_max: 1.2,
                rot_min_deg: 0.0,
                rot_max_deg: 360.0,
                lod_distance: 30.0,
                cull_distance: 5000.0,
                instances: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("moisture-strength".into(), TwinPropValue::Float(2.5));
        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
            ..TwinSceneDocument::default()
        };

        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>| {
                    let mat_map = HashMap::new();
                    let mut ctx = NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        twin_doc: &doc,
                        material_map: &mat_map,
                        node: &node,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        parent_entity: None,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut registry,
                        fx_diagnostics: None,
                    };
                    assert_eq!(
                        spawn_vegetation_brush_node(&mut ctx),
                        NodeSpawnOutcome::Handled
                    );
                },
            )
            .expect("spawn empty brush");
        app.update();

        let root = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "veg-empty")
            .and_then(|r| r.root_entity)
            .expect("root entity");
        let rt = app
            .world()
            .get::<VegetationBrushRuntime>(root)
            .expect("VegetationBrushRuntime");
        assert!(
            rt.child_entities.is_empty(),
            "empty vegetation brush [0] must spawn zero phantom trees"
        );
        assert_eq!(rt.palette_tints.len(), PALETTE_BUCKET_COUNT);
    }

    #[test]
    fn default_white_differentiation_produces_distinct_non_clamped_buckets_and_preserves_bark() {
        let tints = build_vegetation_palette_tints(Color::WHITE, Color::WHITE, true, 0.45, 0.35);
        assert_eq!(tints.len(), PALETTE_BUCKET_COUNT);
        let first = tints[0].to_srgba();
        let last = tints[PALETTE_BUCKET_COUNT - 1].to_srgba();
        assert!(
            (last.red - first.red).abs() > 0.12 && (first.blue - last.blue).abs() > 0.12,
            "default #ffffff/#ffffff differentiation must vary cool-to-warm across buckets, got first={first:?} last={last:?}"
        );

        let custom_tints = build_vegetation_palette_tints(
            Color::srgb(0.18, 0.52, 0.20),
            Color::srgb(0.86, 0.62, 0.14),
            true,
            0.30,
            0.20,
        );
        let foliage_base = Color::srgb(0.22, 0.42, 0.18);
        let tinted_foliage = tint_gltf_base_color(foliage_base, custom_tints[7], true).to_srgba();
        assert!(
            tinted_foliage.red > 0.40 && tinted_foliage.green > 0.35,
            "custom autumn tint on green foliage should stay luminous and warm, got {tinted_foliage:?}"
        );

        let bark_base = Color::srgb(0.32, 0.21, 0.13);
        let tinted_bark = tint_gltf_base_color(bark_base, custom_tints[0], true).to_srgba();
        assert!(
            tinted_bark.red > tinted_bark.green,
            "woody bark should preserve natural brown hue instead of turning green, got {tinted_bark:?}"
        );
    }

    #[test]
    fn room_foliage_culling_hides_vegetation_brush_and_instances() {
        use crate::models::RoomCullingState;
        use bevy::ecs::system::RunSystemOnce;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        let mut culling = RoomCullingState::default();
        culling.foliage_culled_slots.insert(0);
        app.insert_resource(culling);
        let brush_e = app
            .world_mut()
            .spawn((
                VegetationBrushRuntime {
                    slot: 0,
                    model_url: None,
                    gltf_handle: None,
                    model_resolved: true,
                    fallback_mesh: Handle::default(),
                    resolved_primitives: Vec::new(),
                    resolved_mat_cache: HashMap::new(),
                    lod_distance: 100.0,
                    cull_distance: 0.0,
                    exceed_culled: false,
                    standalone_wind: true,
                    sway_frequency: 1.0,
                    wind_speed: 1.0,
                    wind_dir_rad: 0.0,
                    diff_enabled: false,
                    palette_tints: vec![Color::WHITE; PALETTE_BUCKET_COUNT],
                    palette_materials: Vec::new(),
                    child_entities: Vec::new(),
                    user_visible: true,
                },
                Visibility::Inherited,
            ))
            .id();
        let inst_e = app
            .world_mut()
            .spawn((
                VegetationInstanceRuntime {
                    slot: 0,
                    brush_entity: brush_e,
                    base_position: Vec3::ZERO,
                    base_rot_y: 0.0,
                    base_scale: 1.0,
                    sway_phase: 0.0,
                    lod_distance: 100.0,
                    cull_distance: 0.0,
                    tint_bucket: 0,
                },
                Transform::IDENTITY,
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();

        app.world_mut()
            .run_system_once(update_vegetation_lod_and_wind)
            .expect("run update_vegetation_lod_and_wind");
        assert_eq!(
            *app.world().get::<Visibility>(brush_e).expect("brush vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().get::<Visibility>(inst_e).expect("inst vis"),
            Visibility::Hidden
        );

        app.world_mut()
            .resource_mut::<RoomCullingState>()
            .foliage_culled_slots
            .clear();
        app.world_mut()
            .run_system_once(update_vegetation_lod_and_wind)
            .expect("run update_vegetation_lod_and_wind after exit");
        assert_eq!(
            *app.world().get::<Visibility>(brush_e).expect("brush vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().get::<Visibility>(inst_e).expect("inst vis"),
            Visibility::Inherited
        );

        // User hiding the vegetation node (`node.visible = false`) must stay hidden.
        app.world_mut()
            .get_mut::<VegetationBrushRuntime>(brush_e)
            .expect("brush runtime")
            .user_visible = false;
        app.world_mut()
            .run_system_once(update_vegetation_lod_and_wind)
            .expect("run update_vegetation_lod_and_wind when user_visible=false");
        assert_eq!(
            *app.world().get::<Visibility>(brush_e).expect("brush vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().get::<Visibility>(inst_e).expect("inst vis"),
            Visibility::Hidden
        );
    }

    #[test]
    fn in_place_update_upgrades_mid_stroke_instances_when_gltf_handle_becomes_ready() {
        use bevy::ecs::system::RunSystemOnce;
        use bevy::gltf::GltfPrimitive;
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument, TwinVegetationInstance};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<Gltf>>()
            .init_resource::<Assets<GltfMesh>>()
            .init_resource::<Assets<GltfMaterial>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<NodeVisualRegistry>()
            .add_systems(Update, resolve_pending_vegetation_models);

        let url = "/kits/modellib/glb/vegetation/reed.glb";
        let mut node = TwinSceneNode {
            id: "veg-reed".into(),
            name: "芦苇".into(),
            kind: TwinNodeKind::VegetationBrush,
            visible: true,
            payload: Some(TwinNodePayload::VegetationBrush {
                brush_radius: 12.0,
                density: 40.0,
                size_min: 0.9,
                size_max: 1.1,
                rot_min_deg: 0.0,
                rot_max_deg: 360.0,
                lod_distance: 40.0,
                cull_distance: 5000.0,
                instances: vec![TwinVegetationInstance {
                    position: [0.0, 0.0, 0.0],
                    rotation_y_deg: 0.0,
                    scale: 1.0,
                    model_url: url.into(),
                }],
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("modelUrl".into(), TwinPropValue::Str(url.into()));
        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
            ..TwinSceneDocument::default()
        };

        // 1. Initial drop before `.glb` HTTP download finishes (`gltf_handle = None` -> fallback_mesh).
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>| {
                    let mat_map = HashMap::new();
                    let mut ctx = NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        twin_doc: &doc,
                        material_map: &mat_map,
                        node: &node,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        parent_entity: None,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut registry,
                        fx_diagnostics: None,
                    };
                    assert_eq!(
                        spawn_vegetation_brush_node(&mut ctx),
                        NodeSpawnOutcome::Handled
                    );
                },
            )
            .expect("spawn initial unloaded brush");
        app.update();

        let root = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "veg-reed")
            .and_then(|r| r.root_entity)
            .expect("root entity");
        let fallback_mesh = app
            .world()
            .get::<VegetationBrushRuntime>(root)
            .expect("initial runtime")
            .fallback_mesh
            .clone();

        // 2. `.glb` finishes loading (`gltf_handle = Some(...)`) at the exact moment a continuous
        // brush stroke paints 2 additional instances via `apply_vegetation_in_place_update_in_world`.
        let stem_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(build_procedural_foliage_mesh());
        let plume_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(build_procedural_foliage_mesh());
        assert_ne!(stem_mesh, fallback_mesh);
        let gmat = app
            .world_mut()
            .resource_mut::<Assets<GltfMaterial>>()
            .add(GltfMaterial {
                base_color: Color::srgb(0.42, 0.58, 0.28),
                ..default()
            });
        let gm_handle = app
            .world_mut()
            .resource_mut::<Assets<GltfMesh>>()
            .add(GltfMesh {
                index: 0,
                name: "reed".into(),
                primitives: vec![
                    GltfPrimitive {
                        index: 0,
                        parent_mesh_index: 0,
                        name: "stem".into(),
                        mesh: stem_mesh.clone(),
                        material: Some(gmat.clone()),
                        extras: None,
                        material_extras: None,
                    },
                    GltfPrimitive {
                        index: 1,
                        parent_mesh_index: 0,
                        name: "plume".into(),
                        mesh: plume_mesh.clone(),
                        material: Some(gmat),
                        extras: None,
                        material_extras: None,
                    },
                ],
                extras: None,
            });
        let gltf_handle = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: vec![],
            named_scenes: Default::default(),
            meshes: vec![gm_handle],
            named_meshes: Default::default(),
            materials: vec![],
            named_materials: Default::default(),
            nodes: vec![],
            named_nodes: Default::default(),
            skins: vec![],
            named_skins: Default::default(),
            default_scene: None,
            animations: vec![],
            named_animations: Default::default(),
            source: None,
        });

        let palette_tints =
            build_vegetation_palette_tints(Color::WHITE, Color::WHITE, true, 0.18, 0.15);
        let resolved_mid_stroke = ResolvedVegetationParams {
            slot: 0,
            node_id: "veg-reed".into(),
            render_layer: RenderLayers::layer(0),
            model_url: Some(url.into()),
            gltf_handle: Some(gltf_handle.clone()),
            eff_lod: 40.0,
            eff_cull: 5000.0,
            exceed_culled: false,
            standalone_wind: false,
            sway_frequency: 1.0,
            wind_speed: 1.0,
            wind_dir_rad: 0.0,
            diff_enabled: true,
            palette_tints,
            instances: vec![
                ResolvedVegetationInstance {
                    tuple: VegetationTuple {
                        position: Vec3::ZERO,
                        rotation_y_rad: 0.0,
                        scale: 1.0,
                    },
                    tint_bucket: 0,
                    sway_phase: 0.0,
                },
                ResolvedVegetationInstance {
                    tuple: VegetationTuple {
                        position: Vec3::new(2.0, 0.0, 1.0),
                        rotation_y_rad: 0.5,
                        scale: 1.1,
                    },
                    tint_bucket: 2,
                    sway_phase: 0.7,
                },
                ResolvedVegetationInstance {
                    tuple: VegetationTuple {
                        position: Vec3::new(4.0, 0.0, 2.5),
                        rotation_y_rad: 1.2,
                        scale: 0.95,
                    },
                    tint_bucket: 5,
                    sway_phase: 1.4,
                },
            ],
            root_transform: Transform::IDENTITY,
            world_bounds: NodeWorldBounds {
                center: [2.0, 0.0, 1.25],
                size: [24.0, 4.0, 24.0],
            },
            suppress_shadows: false,
            receive_shadows: true,
            user_visible: true,
        };
        apply_vegetation_in_place_update_in_world(app.world_mut(), root, resolved_mid_stroke);
        app.update();

        let after_rt = app
            .world()
            .get::<VegetationBrushRuntime>(root)
            .expect("upgraded runtime");
        assert!(after_rt.model_resolved);
        assert_eq!(after_rt.gltf_handle.as_ref(), Some(&gltf_handle));
        assert_eq!(
            after_rt.child_entities.len(),
            3,
            "all pre-existing and mid-stroke instances must survive GLTF transition"
        );
        for &inst_ent in &after_rt.child_entities {
            assert_eq!(
                app.world()
                    .get::<Mesh3d>(inst_ent)
                    .expect("upgraded stem mesh")
                    .0,
                stem_mesh,
                "fallback_mesh must upgrade to primary GLTF primitive across None -> Some(gltf_handle)"
            );
            let sub_children: Vec<Entity> = app
                .world()
                .get::<Children>(inst_ent)
                .map(|c| c.iter().collect())
                .unwrap_or_default();
            assert_eq!(
                sub_children.len(),
                1,
                "secondary GLTF primitive must attach to every instance"
            );
            assert_eq!(
                app.world()
                    .get::<Mesh3d>(sub_children[0])
                    .expect("plume mesh")
                    .0,
                plume_mesh
            );
        }
    }
}
