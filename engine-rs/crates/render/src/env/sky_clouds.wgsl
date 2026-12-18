@if(SKY_DOME_PASS) import bevy_pbr::render::forward_io::VertexOutput;
@if(SKY_DOME_PASS) import bevy_pbr::render::mesh_view_bindings::view;
@if(LOCAL_CLOUD_PASS) import bevy_pbr::render::forward_io::VertexOutput;
@if(LOCAL_CLOUD_PASS) import bevy_pbr::render::mesh_view_bindings::view;
@if(ENV_POSTPROCESS_PASS) import bevy_core_pipeline::fullscreen_vertex_shader::FullscreenVertexOutput;
@if(ENV_POSTPROCESS_PASS) import bevy_render::view::View;

@if(SKY_DOME_PASS) {
struct ProceduralSkyUniform {
    zenith_and_alpha: vec4<f32>,
    horizon_and_static: vec4<f32>,
    ground_and_affect: vec4<f32>,
    sun_dir_and_intensity: vec4<f32>,
    moon_dir_and_phase: vec4<f32>,
    night_params: vec4<f32>,
    atmo_params: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(0) var<uniform> dome: ProceduralSkyUniform;

fn hash31(p: vec3<f32>) -> f32 {
    var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yxz + 33.33);
    return fract((q.x + q.y) * q.z);
}

@fragment
fn fragment(in: VertexOutput) -> @location(0) vec4<f32> {
    let dir = normalize(in.world_position.xyz - view.world_position);
    let up = clamp(dir.y, -1.0, 1.0);
    let sky_alpha = clamp(dome.zenith_and_alpha.w, 0.0, 1.0);

    // Static color sky fallback when no HDRI cubemap is loaded (`horizon_and_static.w` == 1.0).
    // Stars-only additive overlay on WebGPU night sky uses `horizon_and_static.w` == 2.0.
    let sky_mode = dome.horizon_and_static.w;
    if sky_mode > 0.5 && sky_mode < 1.5 {
        let grad = smoothstep(-0.25, 0.65, up);
        let col = mix(dome.ground_and_affect.rgb, dome.zenith_and_alpha.rgb, grad);
        return vec4<f32>(col * max(dome.night_params.w, 0.05), sky_alpha);
    }

    let stars_only = sky_mode > 1.5;
    var sky_col = vec3<f32>(0.0);
    if !stars_only {
        let rayleigh_scale = clamp(dome.atmo_params.x, 0.0, 4.0);
        let rayleigh_exp = clamp(dome.atmo_params.w, 0.1, 80.0);
        let horizon_t = pow(1.0 - clamp(abs(up), 0.0, 1.0), mix(2.5, 6.5, clamp(rayleigh_exp / 20.0, 0.0, 1.0)));
        let rayleigh_gain = mix(0.28, 1.0 + 0.35 * min(rayleigh_scale, 2.5), clamp(rayleigh_scale, 0.0, 1.0));
        sky_col = mix(dome.zenith_and_alpha.rgb * rayleigh_gain, dome.horizon_and_static.rgb, horizon_t);
        if up < 0.002 {
            let ground_t = smoothstep(0.002, -0.045, up);
            sky_col = mix(sky_col, dome.ground_and_affect.rgb, ground_t);
        }

        // Rayleigh & Henyey-Greenstein Mie sun scattering.
        let sun_dir = normalize(dome.sun_dir_and_intensity.xyz);
        let sun_intensity = max(dome.sun_dir_and_intensity.w, 0.0);
        let affect_sky = dome.ground_and_affect.w;
        let cos_sun = clamp(dot(dir, sun_dir), -1.0, 1.0);
        let g = clamp(dome.atmo_params.z, -0.92, 0.96);
        let mie_scale = clamp(dome.atmo_params.y, 0.0, 5.0);
        let mie_denom = max(1.0 + g * g - 2.0 * g * cos_sun, 0.02);
        let mie_phase = (1.0 - g * g) / (4.0 * 3.14159265 * pow(mie_denom, 1.5));

        if affect_sky > 0.5 && sun_intensity > 0.01 && sun_dir.y > -0.15 {
            let sun_vis = smoothstep(-0.12, 0.12, sun_dir.y);
            let halo = mie_phase * 0.25 * mie_scale * min(sun_intensity, 6.0);
            let disk = smoothstep(0.99935, 0.99985, cos_sun) * 8.0 * min(sun_intensity, 4.0);
            sky_col += vec3<f32>(1.0, 0.93, 0.78) * (halo + disk) * sun_vis;
        }
    }

    // Night stars & lunar disk with lunar phase terminator.
    let night_factor = clamp(dome.night_params.z, 0.0, 1.0);
    let starry = clamp(dome.night_params.x, 0.0, 1.0);
    if night_factor > 0.01 && up > 0.01 {
        if starry > 0.01 {
            // Crisp sub-cell anti-aliased pinpoint stars (avoiding chunky square voxel cells).
            let horizon_mask = smoothstep(0.02, 0.24, up);
            let p1 = dir * 185.0;
            let cell1 = floor(p1);
            let local1 = fract(p1);
            let h1 = hash31(cell1);
            if h1 > 1.0 - starry * 0.045 {
                let jitter1 = vec3<f32>(
                    0.2 + 0.6 * fract(h1 * 17.31),
                    0.2 + 0.6 * fract(h1 * 43.17),
                    0.2 + 0.6 * fract(h1 * 97.53),
                );
                let dist1 = length(local1 - jitter1);
                let pt1 = smoothstep(0.24, 0.04, dist1);
                let twinkle1 = 0.55 + 0.45 * fract(h1 * 173.7);
                let star_tint = mix(vec3<f32>(0.82, 0.89, 1.0), vec3<f32>(1.0, 0.95, 0.86), fract(h1 * 59.1));
                sky_col += star_tint * pt1 * twinkle1 * night_factor * horizon_mask * 1.65;
            }
            let p2 = dir * 340.0 + vec3<f32>(19.3, 7.1, 13.7);
            let cell2 = floor(p2);
            let local2 = fract(p2);
            let h2 = hash31(cell2);
            if h2 > 1.0 - starry * 0.032 {
                let jitter2 = vec3<f32>(
                    0.25 + 0.5 * fract(h2 * 29.7),
                    0.25 + 0.5 * fract(h2 * 71.3),
                    0.25 + 0.5 * fract(h2 * 113.9),
                );
                let pt2 = smoothstep(0.22, 0.03, length(local2 - jitter2));
                sky_col += vec3<f32>(0.78, 0.86, 1.0) * pt2 * (0.45 + 0.45 * fract(h2 * 91.1)) * night_factor * horizon_mask * 0.95;
            }
        }

        let moon_dir = normalize(dome.moon_dir_and_phase.xyz);
        let moon_scale = clamp(dome.night_params.y, 0.1, 10.0);
        let cos_moon = dot(dir, moon_dir);
        let angular_thresh = cos(0.024 * sqrt(moon_scale));
        if cos_moon > angular_thresh && moon_dir.y > -0.1 {
            let phase = dome.moon_dir_and_phase.w;
            let moon_right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), moon_dir) + vec3<f32>(0.0001, 0.0, 0.0));
            let local_x = dot(dir - moon_dir, moon_right) / max(0.024 * sqrt(moon_scale), 0.005);
            let lit = smoothstep(-0.25, 0.35, local_x * cos(phase) + sin(phase) * 0.65);
            let rim = smoothstep(angular_thresh, mix(angular_thresh, 1.0, 0.35), cos_moon);
            sky_col += vec3<f32>(0.78, 0.84, 0.96) * rim * (0.15 + 0.85 * lit) * night_factor * 1.6;
        }
    }

    let out_rgb = max(sky_col, vec3<f32>(0.0)) * max(dome.night_params.w, 0.05);
    if stars_only {
        // Additive over WebGPU Atmosphere (`AlphaMode::Add` -> src=One, dst=OneMinusSrcAlpha):
        // alpha=0.0 yields pure additive `out_rgb + dst`, leaving dark pixels transparent.
        return vec4<f32>(out_rgb * sky_alpha, 0.0);
    }
    return vec4<f32>(out_rgb, sky_alpha);
}
}

@if(LOCAL_CLOUD_PASS) {
struct LocalizedCloudUniform {
    color: vec4<f32>,
    // x: speed, y: density, z: scale, w: time_sec
    params: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(0) var<uniform> local_cloud: LocalizedCloudUniform;

fn lc_hash(p: vec3<f32>) -> f32 {
    var q = fract(p * 0.3183099 + 0.1);
    q *= 17.0;
    return fract(q.x * q.y * q.z * (q.x + q.y + q.z));
}

fn lc_noise(x: vec3<f32>) -> f32 {
    let i = floor(x);
    let f = fract(x);
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(mix(lc_hash(i + vec3<f32>(0.0, 0.0, 0.0)), lc_hash(i + vec3<f32>(1.0, 0.0, 0.0)), u.x),
            mix(lc_hash(i + vec3<f32>(0.0, 1.0, 0.0)), lc_hash(i + vec3<f32>(1.0, 1.0, 0.0)), u.x), u.y),
        mix(mix(lc_hash(i + vec3<f32>(0.0, 0.0, 1.0)), lc_hash(i + vec3<f32>(1.0, 0.0, 1.0)), u.x),
            mix(lc_hash(i + vec3<f32>(0.0, 1.0, 1.0)), lc_hash(i + vec3<f32>(1.0, 1.0, 1.0)), u.x), u.y),
        u.z,
    );
}

@fragment
fn fragment(in: VertexOutput) -> @location(0) vec4<f32> {
    let uv = in.uv;
    let centered = (uv - vec2<f32>(0.5)) * 2.0;
    let radial = length(centered);
    let uv_fade = 1.0 - smoothstep(0.28, 0.98, radial);

    let world_p = in.world_position.xyz;
    let v_dir = normalize(view.world_position - world_p);
    let n_dir = normalize(in.world_normal);
    let fresnel_soft = pow(clamp(abs(dot(n_dir, v_dir)), 0.0, 1.0), 1.35);
    let edge_fade = uv_fade * fresnel_soft;
    if edge_fade <= 0.004 {
        discard;
    }

    let speed = local_cloud.params.x;
    let density = clamp(local_cloud.params.y, 0.0, 2.5);
    let scale = clamp(local_cloud.params.z, 0.25, 16.0);
    let t = local_cloud.params.w;

    // 4-step 3D world-space volumetric ray-march with FBM erosion & solar silver-lining.
    let drift = vec3<f32>(t * speed * 0.16, t * 0.035, t * speed * 0.07);
    let base_p = world_p * (scale * 0.18) + drift;
    var accum_density = 0.0;
    var accum_lit = 0.0;
    for (var s = 0; s < 4; s = s + 1) {
        let fs = f32(s) * 0.28;
        let mp = base_p - v_dir * fs;
        let n1 = lc_noise(mp);
        let n2 = lc_noise(mp * 2.35 + vec3<f32>(3.7, 1.9, 5.3));
        let n3 = lc_noise(mp * 5.2 + vec3<f32>(7.1, 4.3, 2.9));
        let puff = n1 * 0.58 + n2 * 0.29 + n3 * 0.13;
        let local_d = max(puff - 0.26, 0.0);
        // Offset sample upward toward zenith/sun for self-shadow gradient
        let sun_sample = lc_noise(mp + vec3<f32>(0.35, 0.65, 0.25));
        let step_lit = clamp(0.45 + 0.75 * (1.0 - sun_sample) + 0.22 * puff, 0.25, 1.35);
        accum_density += local_d * 0.28;
        accum_lit += local_d * step_lit * 0.28;
    }

    let alpha = clamp(accum_density * 2.35 * edge_fade * density * local_cloud.color.a, 0.0, 0.94);
    if alpha <= 0.005 {
        discard;
    }
    let avg_lit = accum_lit / max(accum_density, 1e-4);
    let top_crest = smoothstep(-0.45, 0.85, n_dir.y);
    let silver_rim = pow(1.0 - clamp(abs(dot(n_dir, v_dir)), 0.0, 1.0), 2.2) * 0.32;
    let shade = clamp(avg_lit * mix(0.76, 1.14, top_crest), 0.35, 1.35);
    let lit_rgb = local_cloud.color.rgb * shade + vec3<f32>(1.0, 0.97, 0.90) * silver_rim * alpha;
    return vec4<f32>(lit_rgb, alpha);
}
}

@if(ENV_POSTPROCESS_PASS) {
struct EnvSkyUniform {
    // x: clouds_enabled (0/1), y: steps (4..64), z: coverage (0..1), w: density (0..1)
    cloud_params: vec4<f32>,
    // x: altitude_m, y: thickness_m, z: repeat, w: erosion_strength
    cloud_shape: vec4<f32>,
    // rgb: cloud color, a: erosion_repeat
    cloud_color: vec4<f32>,
    // rgb: scatter color, a: cloud_shadow
    cloud_scatter: vec4<f32>,
    // x: wind_x, y: wind_z, z: cirrus_ratio, w: cirrus_density
    wind_and_cirrus: vec4<f32>,
    // x: god_rays_enabled (0/1), y: god_ray_intensity, z: god_ray_max_bright, w: lens_flare_intensity
    god_ray_params: vec4<f32>,
    // rgb: god ray tint, a: time_sec
    god_ray_color: vec4<f32>,
    // xyz: sun_dir (towards sun), w: use_cloud_map (0/1)
    sun_dir_and_map: vec4<f32>,
    // x: is_night (0/1), y: cirrus_type (0/0.5/1), z: quality_scale (0.25/0.5/1.0), w: depth_available (0/1)
    flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var screen_texture: texture_2d<f32>;
@group(0) @binding(2) var screen_sampler: sampler;
@group(0) @binding(3) var<uniform> env_fx: EnvSkyUniform;
@group(0) @binding(4) var cloud_map_texture: texture_2d<f32>;
@group(0) @binding(5) var cloud_map_sampler: sampler;

@if(DEPTH_SINGLE_SAMPLE) {
@group(0) @binding(6) var depth_texture: texture_2d<f32>;
}
@if(DEPTH_MULTISAMPLED) {
@group(0) @binding(6) var depth_texture: texture_multisampled_2d<f32>;
}

fn env_hash21(p: vec2<f32>) -> f32 {
    var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

fn env_noise2d(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let a = env_hash21(i);
    let b = env_hash21(i + vec2<f32>(1.0, 0.0));
    let c = env_hash21(i + vec2<f32>(0.0, 1.0));
    let d = env_hash21(i + vec2<f32>(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn env_fbm(p: vec2<f32>, repeat: f32) -> f32 {
    var v = 0.0;
    var amp = 0.5;
    var q = p * repeat;
    for (var i = 0; i < 4; i = i + 1) {
        v += amp * env_noise2d(q);
        q = q * 2.03 + vec2<f32>(17.1, 31.7);
        amp *= 0.5;
    }
    return v;
}

@if(HAS_DEPTH)
fn read_env_depth(texel: vec2<i32>, min_texel: vec2<i32>, max_texel: vec2<i32>) -> f32 {
    return textureLoad(depth_texture, clamp(texel, min_texel, max_texel), 0).x;
}

fn sample_cloud_slab(
    ray_dir: vec3<f32>,
    sky_mask: f32,
) -> vec4<f32> {
    if ray_dir.y <= 0.015 || sky_mask <= 0.01 {
        return vec4<f32>(0.0);
    }

    let steps = clamp(i32(env_fx.cloud_params.y), 4, 48);
    let coverage = clamp(env_fx.cloud_params.z, 0.0, 1.0);
    let density = clamp(env_fx.cloud_params.w, 0.0, 1.5);
    let altitude = max(env_fx.cloud_shape.x, 100.0);
    let thickness = max(env_fx.cloud_shape.y, 100.0);
    let repeat = clamp(env_fx.cloud_shape.z, 0.25, 16.0);
    let erosion_strength = clamp(env_fx.cloud_shape.w, 0.0, 1.0);
    let erosion_repeat = clamp(env_fx.cloud_color.w, 0.5, 100.0);
    let wind = env_fx.wind_and_cirrus.xy;
    let t = env_fx.god_ray_color.w;
    let sun_dir = normalize(env_fx.sun_dir_and_map.xyz);

    let cam_y = view.world_position.y;
    let t0 = max((altitude - cam_y) / ray_dir.y, 20.0);
    let t1 = max((altitude + thickness - cam_y) / ray_dir.y, t0 + 20.0);
    let max_march = min(t1 - t0, 18000.0);
    let dt = max_march / f32(steps);

    var transmittance = 1.0;
    var accum_light = vec3<f32>(0.0);
    let cos_sun = clamp(dot(ray_dir, sun_dir), -1.0, 1.0);
    let silver_lining = pow(max(cos_sun, 0.0), 6.0) * 0.75 + 0.25;
    let night_dim = mix(1.0, 0.22, clamp(env_fx.flags.x, 0.0, 1.0));

    for (var i = 0; i < 48; i = i + 1) {
        if i >= steps || transmittance < 0.03 {
            break;
        }
        let frac = (f32(i) + 0.5) / f32(steps);
        let dist = t0 + max_march * frac;
        let pos = view.world_position + ray_dir * dist;
        let uv_world = pos.xz * 0.00028 + wind * (t * 0.00022);

        let base = env_fbm(uv_world, repeat);
        var map_mod = 1.0;
        if env_fx.sun_dir_and_map.w > 0.5 {
            map_mod = textureSampleLevel(cloud_map_texture, cloud_map_sampler, fract(uv_world * 0.4), 0.0).r;
        }
        let erosion = env_noise2d(uv_world * erosion_repeat * 0.25 + vec2<f32>(t * 0.02));
        let height_profile = sin(frac * 3.14159265);
        let raw_shape = base * map_mod * height_profile - erosion * 0.24 * erosion_strength;
        let threshold = mix(0.88, 0.12, coverage);
        let local_density = max(raw_shape - threshold, 0.0) * 3.8 * density;

        if local_density > 0.001 {
            let step_tau = local_density * dt * 0.0011;
            let sample_alpha = 1.0 - exp(-step_tau);
            let shade = mix(0.45, 1.0, height_profile) * silver_lining;
            let step_col = mix(env_fx.cloud_scatter.rgb, env_fx.cloud_color.rgb, shade) * night_dim;
            accum_light += transmittance * step_col * sample_alpha;
            transmittance *= (1.0 - sample_alpha);
        }
    }

    // High-altitude cirrus wisps: 0 = 条纹状 (streaky), 0.5 = 絮状 (floccus), 1.0 = 点状 (spotted).
    let cirrus_ratio = clamp(env_fx.wind_and_cirrus.z, 0.0, 1.0);
    let cirrus_density = clamp(env_fx.wind_and_cirrus.w, 0.0, 2.0);
    if cirrus_ratio > 0.01 && cirrus_density > 0.01 {
        let c_dist = max((altitude + thickness * 1.4 - cam_y) / ray_dir.y, 100.0);
        let c_uv = (view.world_position.xz + ray_dir.xz * c_dist) * 0.00018 + wind * (t * 0.00012);
        let c_kind = env_fx.flags.y;
        var c_noise = 0.0;
        if c_kind < 0.25 {
            // 条纹状: elongated high-altitude wind streaks.
            c_noise = env_fbm(c_uv * vec2<f32>(0.85, 3.6), 1.5);
        } else if c_kind < 0.75 {
            // 絮状: softer isotropic floccus tufts.
            c_noise = env_fbm(c_uv * vec2<f32>(1.5, 1.5), 2.1);
        } else {
            // 点状: dappled mackerel-sky cellular spots.
            let n_hi = env_noise2d(c_uv * 9.5);
            let n_lo = env_fbm(c_uv * vec2<f32>(1.8, 1.8), 1.4);
            c_noise = n_hi * 0.62 + n_lo * 0.38;
        }
        let c_alpha = clamp((c_noise - (1.0 - cirrus_ratio * 0.55)) * 1.8 * cirrus_density * 0.32, 0.0, 0.45);
        accum_light += transmittance * env_fx.cloud_color.rgb * night_dim * c_alpha;
        transmittance *= (1.0 - c_alpha);
    }

    let horizon_fade = smoothstep(0.015, 0.16, ray_dir.y) * sky_mask;
    let total_alpha = clamp((1.0 - transmittance) * horizon_fade, 0.0, 0.94);
    return vec4<f32>(accum_light * horizon_fade, total_alpha);
}

@fragment
fn env_sky_pass(in: FullscreenVertexOutput) -> @location(0) vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(screen_texture));
    let inv_size = 1.0 / max(tex_size, vec2<f32>(1.0));
    let vp_origin = view.viewport.xy;
    let vp_size = max(view.viewport.zw, vec2<f32>(1.0));
    let mp_origin = view.main_pass_viewport.xy;
    let mp_size = max(view.main_pass_viewport.zw, vec2<f32>(1.0));

    let vp_uv = clamp((in.position.xy - vp_origin) / vp_size, vec2<f32>(0.0), vec2<f32>(1.0));
    let vp_uv_min = (vp_origin + vec2<f32>(0.5)) * inv_size;
    let vp_uv_max = max(vp_uv_min, (vp_origin + vp_size - vec2<f32>(0.5)) * inv_size);
    let sample_uv = clamp(in.position.xy * inv_size, vp_uv_min, vp_uv_max);

    var color = textureSampleLevel(screen_texture, screen_sampler, sample_uv, 0.0);

    let ndc = vec2<f32>(vp_uv.x * 2.0 - 1.0, 1.0 - vp_uv.y * 2.0);
    let far_world = view.world_from_clip * vec4<f32>(ndc, 0.0001, 1.0);
    let ray_dir = normalize((far_world.xyz / max(abs(far_world.w), 1e-5)) - view.world_position);

    var sky_mask = smoothstep(0.01, 0.06, ray_dir.y);
@if(HAS_DEPTH) {
    let depth_dims = vec2<i32>(textureDimensions(depth_texture));
    let min_texel = clamp(
        vec2<i32>(mp_origin),
        vec2<i32>(0),
        max(depth_dims - vec2<i32>(1), vec2<i32>(0)),
    );
    let max_texel = clamp(
        vec2<i32>(mp_origin + mp_size) - vec2<i32>(1),
        min_texel,
        max(depth_dims - vec2<i32>(1), min_texel),
    );
    let center_texel = vec2<i32>(mp_origin + vp_uv * mp_size);
    let depth = read_env_depth(center_texel, min_texel, max_texel);
    sky_mask = 1.0 - smoothstep(0.0, 0.0015, depth);
}

    // 1. Volumetric Clouds.
    if env_fx.cloud_params.x > 0.5 {
        let cloud = sample_cloud_slab(ray_dir, sky_mask);
        color = vec4<f32>(color.rgb * (1.0 - cloud.a) + cloud.rgb, color.a);
        if env_fx.cloud_scatter.w > 0.5 && sky_mask < 0.5 {
            // Directional cloud shadow modulation on lit surfaces when enabled.
            let shadow_uv = ray_dir.xz * 4.5 + env_fx.wind_and_cirrus.xy * (env_fx.god_ray_color.w * 0.032);
            let shadow_fbm = env_fbm(shadow_uv, 1.35);
            let shadow_wave = smoothstep(0.22, 0.72, shadow_fbm);
            let shadow_dim = 1.0 - clamp(shadow_wave * env_fx.cloud_params.z * 0.62, 0.0, 0.42);
            color = vec4<f32>(color.rgb * shadow_dim, color.a);
        }
    }

    // 2. Screen-Space Radial God Rays & Lens Flare (works on WebGL2, WebGPU, and embedded viewports).
    let god_rays_on = env_fx.god_ray_params.x > 0.5;
    let flare_intensity = clamp(env_fx.god_ray_params.w, 0.0, 1.0);
    let sun_dir_norm = normalize(env_fx.sun_dir_and_map.xyz);
    let sun_day_vis = smoothstep(-0.08, 0.08, sun_dir_norm.y) * (1.0 - clamp(env_fx.flags.x, 0.0, 1.0));
    if sun_day_vis > 0.005 && (god_rays_on || flare_intensity > 0.005) {
        let sun_world = view.world_position + sun_dir_norm * 500.0;
        let sun_clip = view.clip_from_world * vec4<f32>(sun_world, 1.0);
        if sun_clip.w > 0.001 {
            let sun_ndc = sun_clip.xy / sun_clip.w;
            let sun_uv = vec2<f32>(sun_ndc.x * 0.5 + 0.5, 0.5 - sun_ndc.y * 0.5);
            let delta = vp_uv - sun_uv;
            let dist = length(delta);

            if god_rays_on && dist < 1.35 {
                let steps = 12;
                let step_uv = delta * (0.45 / f32(steps));
                var uv_cursor = vp_uv;
                var illum = 0.0;
                var weight = 1.0;
                for (var i = 0; i < 12; i = i + 1) {
                    uv_cursor -= step_uv;
                    let clamped_vp = clamp(uv_cursor, vec2<f32>(0.0), vec2<f32>(1.0));
                    let s_uv = clamp((vp_origin + clamped_vp * vp_size) * inv_size, vp_uv_min, vp_uv_max);
                    let s_col = textureSampleLevel(screen_texture, screen_sampler, s_uv, 0.0).rgb;
                    let s_lum = dot(s_col, vec3<f32>(0.2126, 0.7152, 0.0722));
                    illum += clamp(s_lum - 0.35, 0.0, 2.0) * weight;
                    weight *= 0.88;
                }
                let radial_fade = 1.0 - smoothstep(0.05, 1.15, dist);
                let ray_gain = clamp(env_fx.god_ray_params.y * 0.14, 0.0, env_fx.god_ray_params.z);
                color = vec4<f32>(color.rgb + env_fx.god_ray_color.rgb * illum * radial_fade * ray_gain * sun_day_vis, color.a);
            }

            if flare_intensity > 0.005 {
                let halo = exp(-dist * 7.5) * 0.42 + exp(-abs(delta.y) * 55.0) * exp(-abs(delta.x) * 3.5) * 0.25;
                let ghost_uv = vec2<f32>(1.0) - sun_uv;
                let ghost = exp(-length(vp_uv - ghost_uv) * 16.0) * 0.18;
                color = vec4<f32>(
                    color.rgb + env_fx.god_ray_color.rgb * (halo + ghost) * flare_intensity * sun_day_vis,
                    color.a,
                );
            }
        }
    }

    return color;
}
}
