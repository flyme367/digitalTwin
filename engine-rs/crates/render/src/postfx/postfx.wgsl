import bevy_core_pipeline::fullscreen_vertex_shader::FullscreenVertexOutput;
import bevy_render::view::View;

struct PostFxUniform {
    // x: contrast, y: saturation_factor (0..2), z: hue_rad, w: hue_mix (0..1)
    color_params: vec4<f32>,
    // x: brightness_offset (-1..1), y: lut_intensity (0..1), z: vignette_weight (0..20), w: dither_intensity (0..2)
    tone_params: vec4<f32>,
    // rgb: vignette linear/srgb tint, w: vignette_enabled (0/1)
    vignette_color: vec4<f32>,
    // x: glow_enabled (0/1), y: glow_intensity, z: glow_ratio, w: time_sec
    glow_params: vec4<f32>,
    // x: ao_mode (0=Off, 1=SSAO, 2=GTAO), y: ao_strength, z: ao_radius, w: ao_dark_factor
    ao_params: vec4<f32>,
    // x: gtao_max_distance, y: gtao_max_pixel, z: gtao_steps, w: dither_enabled (0/1)
    gtao_params: vec4<f32>,
    // x: heat_enabled (0/1), y: heat_strength, z: heat_density, w: heat_frequency
    heat_params: vec4<f32>,
    // x: hdr_pass_active (0/1), y: grading_pass_active (0/1), z: depth_available (0/1), w: lut_enabled (0/1)
    flags: vec4<f32>,
    // x: mask_active (0/1), y: rect_count
    heat_mask_meta: vec4<f32>,
    // rgb: linear bloom tint, w: bloom_tint_active (0/1)
    bloom_tint: vec4<f32>,
    // Normalized [min_u, min_v, max_u, max_v] viewport bounds of `heat_distortion` primitives
    heat_rects: array<vec4<f32>, 8>,
    // x: left_width, y: right_width, z: top_height, w: blur_radius_px
    edge_blur_params: vec4<f32>,
    // rgb: linear frosted-glass tint, w: tint_alpha
    edge_blur_tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var screen_texture: texture_2d<f32>;
@group(0) @binding(2) var screen_sampler: sampler;
@group(0) @binding(3) var<uniform> settings: PostFxUniform;
@group(0) @binding(4) var lut_texture: texture_3d<f32>;
@group(0) @binding(5) var lut_sampler: sampler;

@if(DEPTH_SINGLE_SAMPLE) {
@group(0) @binding(6) var depth_texture: texture_2d<f32>;
}
@if(DEPTH_MULTISAMPLED) {
@group(0) @binding(6) var depth_texture: texture_multisampled_2d<f32>;
}

@if(HAS_DEPTH)
fn read_depth(texel: vec2<i32>, min_texel: vec2<i32>, max_texel: vec2<i32>) -> f32 {
    let clamped = clamp(texel, min_texel, max_texel);
    return textureLoad(depth_texture, clamped, 0).x;
}

@if(HAS_DEPTH)
fn reconstruct_view_pos(vp_uv: vec2<f32>, depth: f32) -> vec3<f32> {
    let ndc = vec2<f32>(vp_uv.x * 2.0 - 1.0, 1.0 - vp_uv.y * 2.0);
    let view_h = view.view_from_clip * vec4<f32>(ndc, depth, 1.0);
    return view_h.xyz / max(abs(view_h.w), 1e-5) * sign(view_h.w);
}

@if(HAS_DEPTH)
fn compute_screen_ao(
    vp_uv: vec2<f32>,
    mp_origin: vec2<f32>,
    mp_size: vec2<f32>,
    min_texel: vec2<i32>,
    max_texel: vec2<i32>,
) -> f32 {
    let center_texel = vec2<i32>(mp_origin + vp_uv * mp_size);
    let center_depth = read_depth(center_texel, min_texel, max_texel);
    if center_depth <= 0.00001 {
        return 1.0;
    }

    let center_pos = reconstruct_view_pos(vp_uv, center_depth);
    let ao_mode = settings.ao_params.x;
    let strength = settings.ao_params.y;
    let radius = max(settings.ao_params.z, 0.05);
    let max_dist = max(settings.gtao_params.x, 0.1);
    let max_px = clamp(settings.gtao_params.y, 4.0, 64.0);
    let steps = clamp(i32(settings.gtao_params.z), 4, 16);

    // Estimate surface normal from screen-space depth neighbors within main_pass_viewport.
    let inv_mp = 1.0 / max(mp_size, vec2<f32>(1.0));
    let dx_depth = read_depth(center_texel + vec2<i32>(1, 0), min_texel, max_texel);
    let dy_depth = read_depth(center_texel + vec2<i32>(0, 1), min_texel, max_texel);
    var normal = vec3<f32>(0.0, 0.0, 1.0);
    if dx_depth > 0.00001 && dy_depth > 0.00001 {
        let px = reconstruct_view_pos(vp_uv + vec2<f32>(inv_mp.x, 0.0), dx_depth) - center_pos;
        let py = reconstruct_view_pos(vp_uv + vec2<f32>(0.0, inv_mp.y), dy_depth) - center_pos;
        let n = cross(py, px);
        let len_sq = dot(n, n);
        if len_sq > 1e-10 {
            normal = n * inverseSqrt(len_sq);
        }
    }

    let view_dist = max(-center_pos.z, 0.25);
    let sample_px = clamp((radius / view_dist) * mp_size.y * 0.25, 2.0, max_px);
    let ign = fract(
        52.9829189 * fract(dot(mp_origin + vp_uv * mp_size, vec2<f32>(0.06711056, 0.00583715))),
    );

    var occ = 0.0;
    let sample_count = select(8, steps, ao_mode > 1.5);
    let range_limit = select(radius * 2.0, max_dist, ao_mode > 1.5);

    for (var i = 0; i < 16; i = i + 1) {
        if i >= sample_count {
            break;
        }
        let fi = f32(i);
        let angle = (fi / f32(sample_count) + ign) * 6.2831853;
        let frac = (fi + 0.5) / f32(sample_count);
        let offset_px = vec2<f32>(cos(angle), sin(angle)) * (sample_px * frac);
        let sample_vp_uv = clamp(vp_uv + offset_px * inv_mp, vec2<f32>(0.001), vec2<f32>(0.999));
        let sample_depth = read_depth(
            vec2<i32>(mp_origin + sample_vp_uv * mp_size),
            min_texel,
            max_texel,
        );
        if sample_depth <= 0.00001 {
            continue;
        }
        let sample_pos = reconstruct_view_pos(sample_vp_uv, sample_depth);
        let diff = sample_pos - center_pos;
        let dist = length(diff);
        if dist > 0.001 && dist < range_limit {
            let dir = diff / dist;
            let n_dot = max(dot(normal, dir) - 0.04, 0.0);
            let falloff = 1.0 - smoothstep(0.0, range_limit, dist);
            occ = occ + n_dot * falloff;
        }
    }

    let normalized_occ = clamp((occ / f32(sample_count)) * strength * 2.2, 0.0, 0.92);
    return 1.0 - normalized_occ;
}

fn rgb_to_luma(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn rotate_hue(rgb: vec3<f32>, angle_rad: f32) -> vec3<f32> {
    let k = vec3<f32>(0.577350269);
    let cos_a = cos(angle_rad);
    return rgb * cos_a + cross(k, rgb) * sin(angle_rad) + k * dot(k, rgb) * (1.0 - cos_a);
}

fn interleaved_gradient_noise(pixel_pos: vec2<f32>) -> f32 {
    let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
    return fract(magic.z * fract(dot(pixel_pos, magic.xy)));
}

@fragment
fn hdr_prepass(in: FullscreenVertexOutput) -> @location(0) vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(screen_texture));
    let inv_size = 1.0 / max(tex_size, vec2<f32>(1.0));
    let vp_origin = view.viewport.xy;
    let vp_size = max(view.viewport.zw, vec2<f32>(1.0));
    let mp_origin = view.main_pass_viewport.xy;
    let mp_size = max(view.main_pass_viewport.zw, vec2<f32>(1.0));
    let mp_uv_min = (mp_origin + vec2<f32>(0.5)) * inv_size;
    let mp_uv_max = max(mp_uv_min, (mp_origin + mp_size - vec2<f32>(0.5)) * inv_size);

    var vp_uv = clamp((in.position.xy - vp_origin) / vp_size, vec2<f32>(0.0), vec2<f32>(1.0));

    // 1. Heat Distortion UV ripple (per-primitive viewport mask when `heat_mask_meta.x > 0.5`).
    var heat_weight = 0.0;
    if settings.heat_params.x > 0.5 {
        if settings.heat_mask_meta.x < 0.5 {
            heat_weight = 1.0;
        } else {
            let rect_count = min(i32(settings.heat_mask_meta.y), 8);
            for (var r = 0; r < 8; r = r + 1) {
                if r >= rect_count {
                    break;
                }
                let rect = settings.heat_rects[r];
                let edge_x = smoothstep(rect.x, rect.x + 0.02, vp_uv.x)
                    * (1.0 - smoothstep(rect.z - 0.02, rect.z, vp_uv.x));
                let edge_y = smoothstep(rect.y, rect.y + 0.02, vp_uv.y)
                    * (1.0 - smoothstep(rect.w - 0.02, rect.w, vp_uv.y));
                heat_weight = max(heat_weight, edge_x * edge_y);
            }
        }
    }
    if heat_weight > 0.001 {
        let strength = settings.heat_params.y;
        let density = max(settings.heat_params.z, 0.1);
        let freq = max(settings.heat_params.w, 0.1);
        let t = settings.glow_params.w;
        let wave_x = sin(vp_uv.y * 42.0 * density + t * freq * 3.1)
            * cos(vp_uv.x * 27.0 * density - t * freq * 2.2);
        let wave_y = cos(vp_uv.x * 35.0 * density + t * freq * 2.6);
        let amp = strength * 0.008 * heat_weight;
        vp_uv = clamp(vp_uv + vec2<f32>(wave_x, wave_y) * amp, vec2<f32>(0.001), vec2<f32>(0.999));
    }

    let uv = clamp((mp_origin + vp_uv * mp_size) * inv_size, mp_uv_min, mp_uv_max);
    var color = textureSampleLevel(screen_texture, screen_sampler, uv, 0.0);

    // 2. Custom depth-based SSAO / GTAO (WebGPU single/MSAA, or WebGL2 single-sample).
@if(HAS_DEPTH) {
    if settings.ao_params.x > 0.5 {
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
        let ao_factor = compute_screen_ao(vp_uv, mp_origin, mp_size, min_texel, max_texel);
        color = vec4<f32>(color.rgb * ao_factor, color.a);
    }
}

    // 3. Glow (12-tap Golden-Angle dual-ring isotropic soft highlight halo, clamped to main_pass_viewport).
    if settings.glow_params.x > 0.5 {
        let glow_intensity = max(settings.glow_params.y, 0.0);
        let main_ratio = clamp(settings.glow_params.z, 0.0, 2.0);
        var accum = vec3<f32>(0.0);
        var weight_sum = 0.0;
        let golden_angle = 2.39996323;
        for (var i = 0; i < 12; i = i + 1) {
            let fi = f32(i);
            let ring_r = 2.0 + fi * 0.65;
            let theta = fi * golden_angle;
            let offset = vec2<f32>(cos(theta), sin(theta)) * ring_r;
            let w = exp(-fi * 0.14);
            let suv = clamp(uv + offset * inv_size * 1.6, mp_uv_min, mp_uv_max);
            let s = textureSampleLevel(screen_texture, screen_sampler, suv, 0.0).rgb;
            let lum = rgb_to_luma(s);
            let excess = max(lum - 0.82, 0.0);
            accum = accum + s * (excess / max(lum, 1e-4)) * w;
            weight_sum = weight_sum + w;
        }
        var halo = (accum / max(weight_sum, 1e-4)) * glow_intensity;
        if settings.bloom_tint.w > 0.5 {
            halo = halo * settings.bloom_tint.rgb;
        }
        color = vec4<f32>(color.rgb * mix(1.0, main_ratio, 0.25) + halo, color.a);
    }

    return color;
}

@fragment
fn grading_pass(in: FullscreenVertexOutput) -> @location(0) vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(screen_texture));
    let inv_size = 1.0 / max(tex_size, vec2<f32>(1.0));
    let vp_origin = view.viewport.xy;
    let vp_size = max(view.viewport.zw, vec2<f32>(1.0));
    let vp_uv = clamp((in.position.xy - vp_origin) / vp_size, vec2<f32>(0.0), vec2<f32>(1.0));
    let vp_uv_min = (vp_origin + vec2<f32>(0.5)) * inv_size;
    let vp_uv_max = max(vp_uv_min, (vp_origin + vp_size - vec2<f32>(0.5)) * inv_size);
    let sample_uv = clamp(in.position.xy * inv_size, vp_uv_min, vp_uv_max);
    let src = textureSampleLevel(screen_texture, screen_sampler, sample_uv, 0.0);
    var rgb = src.rgb;

    // 0. Feathered frosted-glass edge blur for 2D HUD margins (left / right / top).
    let blur_radius = settings.edge_blur_params.w;
    if blur_radius > 0.01 {
        let lw = max(settings.edge_blur_params.x, 0.0);
        let rw = max(settings.edge_blur_params.y, 0.0);
        let th = max(settings.edge_blur_params.z, 0.0);
        let mask_l = select(0.0, 1.0 - smoothstep(lw * 0.45, lw, vp_uv.x), lw > 0.001);
        let mask_r = select(0.0, 1.0 - smoothstep(rw * 0.45, rw, 1.0 - vp_uv.x), rw > 0.001);
        let mask_t = select(0.0, 1.0 - smoothstep(th * 0.35, th, vp_uv.y), th > 0.001);
        let edge_mask = clamp(max(max(mask_l, mask_r), mask_t * 0.85), 0.0, 1.0);
        if edge_mask > 0.002 {
            var blur_acc = rgb * 0.18;
            var w_sum = 0.18;
            let golden = 2.39996323;
            let rad = blur_radius * clamp(vp_size.y / 720.0, 0.5, 3.0) * edge_mask;
            for (var i = 0; i < 16; i = i + 1) {
                let fi = f32(i);
                let frac = sqrt((fi + 0.5) / 16.0);
                let ang = fi * golden;
                let off = vec2<f32>(cos(ang), sin(ang)) * (rad * frac) * inv_size;
                let suv = clamp(sample_uv + off, vp_uv_min, vp_uv_max);
                let w = exp(-frac * frac * 2.2);
                blur_acc = blur_acc + textureSampleLevel(screen_texture, screen_sampler, suv, 0.0).rgb * w;
                w_sum = w_sum + w;
            }
            let blurred = blur_acc / max(w_sum, 1e-4);
            rgb = mix(rgb, blurred, smoothstep(0.0, 0.55, edge_mask));
            rgb = mix(rgb, settings.edge_blur_tint.rgb, edge_mask * settings.edge_blur_tint.w);
        }
    }

    // 1. Brightness (-1..1 offset) & Contrast (0..5 around 0.5 midpoint).
    let contrast = max(settings.color_params.x, 0.0);
    let sat_factor = max(settings.color_params.y, 0.0);
    let hue_rad = settings.color_params.z;
    let hue_mix = clamp(settings.color_params.w, 0.0, 1.0);
    let brightness = settings.tone_params.x;

    if settings.bloom_tint.w > 0.5 {
        let hl_w = smoothstep(0.62, 1.0, rgb_to_luma(rgb)) * 0.45;
        rgb = mix(rgb, rgb * settings.bloom_tint.rgb, hl_w);
    }

    rgb = max(rgb + vec3<f32>(brightness), vec3<f32>(0.0));
    rgb = max((rgb - vec3<f32>(0.5)) * contrast + vec3<f32>(0.5), vec3<f32>(0.0));

    // 2. Saturation (-100..100 -> 0..2) and Hue rotation + intensity.
    let luma = vec3<f32>(rgb_to_luma(rgb));
    rgb = max(mix(luma, rgb, sat_factor), vec3<f32>(0.0));
    if hue_mix > 0.001 && abs(hue_rad) > 0.0001 {
        let rotated = max(rotate_hue(rgb, hue_rad), vec3<f32>(0.0));
        rgb = mix(rgb, rotated, hue_mix);
    }

    // 3. 3D LUT color grading (.cube / .3dl).
    if settings.flags.w > 0.5 && settings.tone_params.y > 0.001 {
        let lut_coord = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
        let graded = textureSampleLevel(lut_texture, lut_sampler, lut_coord, 0.0).rgb;
        rgb = mix(rgb, graded, clamp(settings.tone_params.y, 0.0, 1.0));
    }

    // 4. Vignette (centered in viewport-local UV, runs even when Tonemapping::None).
    if settings.vignette_color.w > 0.5 && settings.tone_params.z > 0.0 {
        let centered = (vp_uv - vec2<f32>(0.5)) * 2.0;
        let dist_sq = dot(centered, centered);
        let weight = clamp(settings.tone_params.z * 0.08, 0.0, 2.0);
        let vig = clamp(1.0 - dist_sq * weight, 0.0, 1.0);
        rgb = mix(settings.vignette_color.rgb, rgb, vig);
    }

    // 5. Interleaved gradient noise Dithering (runs even when Tonemapping::None).
    if settings.gtao_params.w > 0.5 && settings.tone_params.w > 0.0 {
        let noise = interleaved_gradient_noise(in.position.xy) - 0.5;
        rgb = max(rgb + vec3<f32>(noise * (settings.tone_params.w / 255.0)), vec3<f32>(0.0));
    }

    return vec4<f32>(rgb, src.a);
}
