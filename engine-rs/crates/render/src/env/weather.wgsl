import bevy_pbr::render::mesh_view_bindings::view;
import bevy_pbr::render::view_transformations::position_world_to_clip;

struct WeatherUniform {
    // x: wind_x, y: wind_z, z: time_sec, w: kind (0=none, 1=rain, 2=snow)
    wind_time_kind: vec4<f32>,
    // x: intensity (0..1), y: box_half_xz, z: box_half_y, w: particle_scale
    density_box: vec4<f32>,
    // rgb: precipitation color, a: alpha_mul
    tint_color: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(0) var<uniform> params: WeatherUniform;

struct WeatherVertexInput {
    @location(0) position: vec3<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) seed: vec4<f32>,
};

struct WeatherVertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) alpha_kind: vec2<f32>,
};

@vertex
fn vertex(in: WeatherVertexInput) -> WeatherVertexOutput {
    var out: WeatherVertexOutput;
    let kind = params.wind_time_kind.w;
    let intensity = clamp(params.density_box.x, 0.0, 1.0);

    // Hide excess particles smoothly by intensity threshold (`in.seed.w` in [0, 1]).
    if kind < 0.5 || intensity <= 0.001 || in.seed.w > intensity {
        out.clip_position = vec4<f32>(0.0, 0.0, -2.0, 1.0);
        out.uv = vec2<f32>(0.0);
        out.alpha_kind = vec2<f32>(0.0, kind);
        return out;
    }

    let t = params.wind_time_kind.z;
    let wind = params.wind_time_kind.xy;
    let half_xz = max(params.density_box.y, 4.0);
    let half_y = max(params.density_box.z, 4.0);
    let box_xz = half_xz * 2.0;
    let box_y = half_y * 2.0;

    let fall_speed = select(1.8 + in.seed.y * 1.4, 15.0 + in.seed.y * 7.0, kind < 1.5);
    let drift_x = wind.x * 0.35 * t + select(sin(t * 1.7 + in.seed.x * 6.283) * 0.9, 0.0, kind < 1.5);
    let drift_z = wind.y * 0.35 * t + select(cos(t * 1.4 + in.seed.z * 6.283) * 0.9, 0.0, kind < 1.5);
    let fall_y = -fall_speed * t;

    let cam_pos = view.world_position;
    let base_pos = in.position + vec3<f32>(drift_x, fall_y, drift_z);
    let rel = base_pos - cam_pos;
    let wrapped = vec3<f32>(
        rel.x - box_xz * floor((rel.x + half_xz) / box_xz),
        rel.y - box_y * floor((rel.y + half_y) / box_y),
        rel.z - box_xz * floor((rel.z + half_xz) / box_xz),
    );
    let center_world = cam_pos + wrapped;

    // Velocity-aligned streak for rain, camera-facing flake for snow.
    let cam_right = normalize(view.world_from_view[0].xyz);
    let cam_up = normalize(view.world_from_view[1].xyz);
    let p_scale = max(params.density_box.w, 0.25);

    var right_axis = cam_right;
    var up_axis = cam_up;
    var half_w = 0.055 * p_scale * (0.7 + 0.6 * in.seed.z);
    var half_h = 0.055 * p_scale * (0.7 + 0.6 * in.seed.z);

    if kind < 1.5 {
        let vel_dir = normalize(vec3<f32>(wind.x * 0.35, -fall_speed, wind.y * 0.35));
        let delta = cam_pos - center_world;
        let to_cam = select(vec3<f32>(0.0, 0.0, 1.0), normalize(delta), dot(delta, delta) > 1e-6);
        let raw_right = cross(vel_dir, to_cam);
        right_axis = select(cam_right, normalize(raw_right), dot(raw_right, raw_right) > 1e-6);
        up_axis = -vel_dir;
        half_w = 0.018 * p_scale;
        half_h = (0.38 + 0.22 * in.seed.y) * p_scale;
    }

    let corner = in.uv;
    let world_pos = center_world + right_axis * (corner.x * half_w) + up_axis * (corner.y * half_h);
    out.clip_position = position_world_to_clip(world_pos);
    out.uv = corner;

    // Distance fade near box boundary so particles never pop cleanly.
    let edge_xz = max(abs(wrapped.x), abs(wrapped.z)) / half_xz;
    let edge_y = abs(wrapped.y) / half_y;
    let fade = (1.0 - smoothstep(0.65, 1.0, max(edge_xz, edge_y)))
        * smoothstep(0.25, 1.6, length(center_world - cam_pos));
    out.alpha_kind = vec2<f32>(fade * params.tint_color.a, kind);
    return out;
}

@fragment
fn fragment(in: WeatherVertexOutput) -> @location(0) vec4<f32> {
    let fade = in.alpha_kind.x;
    let kind = in.alpha_kind.y;
    if fade <= 0.001 || kind < 0.5 {
        discard;
    }

    var shape_alpha = 0.0;
    if kind < 1.5 {
        // Tapered rain streak.
        let x_falloff = 1.0 - smoothstep(0.0, 1.0, abs(in.uv.x));
        let y_falloff = 1.0 - smoothstep(0.2, 1.0, abs(in.uv.y));
        shape_alpha = x_falloff * y_falloff * 0.72;
    } else {
        // Soft round snowflake.
        let r = length(in.uv);
        shape_alpha = (1.0 - smoothstep(0.15, 1.0, r)) * 0.88;
    }

    let alpha = shape_alpha * fade;
    if alpha <= 0.004 {
        discard;
    }
    return vec4<f32>(params.tint_color.rgb, alpha);
}
