import bevy_core_pipeline::fullscreen_vertex_shader::FullscreenVertexOutput;
import bevy_render::view::View;

struct BackdropBlurRect {
    // Normalized [min_u, min_v, max_u, max_v] viewport bounds.
    bounds_uv: vec4<f32>,
    // x: blur_radius_px, y: corner_radius_px, z: alpha_mul, w: tint_alpha
    params: vec4<f32>,
    // rgb: linear frosted tint color, w: glass sheen alpha
    tint_rgba: vec4<f32>,
};

struct BackdropBlurUniform {
    // x: rect_count (0..16), y: viewport_width_px, z: viewport_height_px, w: scale_factor
    blur_meta: vec4<f32>,
    rects: array<BackdropBlurRect, 16>,
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var underlay_texture: texture_2d<f32>;
@group(0) @binding(2) var screen_sampler: sampler;
@group(0) @binding(3) var<uniform> blur: BackdropBlurUniform;

@if(VERTICAL_COMPOSITE) {
@group(0) @binding(4) var horiz_texture: texture_2d<f32>;
}

fn sd_rounded_box(p: vec2<f32>, half_size: vec2<f32>, radius: f32) -> f32 {
    let r = clamp(radius, 0.0, min(half_size.x, half_size.y));
    let q = abs(p) - half_size + vec2<f32>(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0))) - r;
}

@fragment
fn backdrop_blur_h(in: FullscreenVertexOutput) -> @location(0) vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(underlay_texture));
    let inv_size = 1.0 / max(tex_size, vec2<f32>(1.0));
    let vp_origin = view.viewport.xy;
    let vp_size = max(view.viewport.zw, vec2<f32>(1.0));
    let vp_uv = clamp((in.position.xy - vp_origin) / vp_size, vec2<f32>(0.0), vec2<f32>(1.0));
    let uv_min = vec2<f32>(0.5) * inv_size;
    let uv_max = max(uv_min, (tex_size - vec2<f32>(0.5)) * inv_size);
    let sample_uv = clamp(vp_uv, uv_min, uv_max);

    let rect_count = min(i32(blur.blur_meta.x + 0.5), 16);
    var inside_rad = 0.0;
    var pad_rad = 0.0;
    for (var r = 0; r < 16; r = r + 1) {
        if r >= rect_count {
            break;
        }
        let rect = blur.rects[r];
        let rad = rect.params.x;
        if rad <= 0.01 || rect.params.z <= 0.002 {
            continue;
        }
        let pad_u = 1.5 * inv_size.x;
        if vp_uv.x >= rect.bounds_uv.x - pad_u && vp_uv.x <= rect.bounds_uv.z + pad_u {
            if vp_uv.y >= rect.bounds_uv.y && vp_uv.y <= rect.bounds_uv.w {
                inside_rad = max(inside_rad, rad);
            } else {
                // Expand vertically by `rad` only for pixels not already covered by another
                // active blur rect so inner cards never leak a horizontal blur halo into an
                // enclosing smaller-radius foreboard blur.
                let pad_v = rad * inv_size.y;
                if vp_uv.y >= rect.bounds_uv.y - pad_v && vp_uv.y <= rect.bounds_uv.w + pad_v {
                    pad_rad = max(pad_rad, rad);
                }
            }
        }
    }
    let max_rad = select(pad_rad, inside_rad, inside_rad > 0.01);

    let center = textureSampleLevel(underlay_texture, screen_sampler, sample_uv, 0.0);
    if max_rad <= 0.01 {
        return center;
    }

    let sigma = max(max_rad * 0.45, 0.75);
    let inv_two_sigma_sq = 0.5 / (sigma * sigma);
    let step_u = (max_rad / 6.0) * inv_size.x;

    var accum = center.rgb;
    var w_sum = 1.0;
    for (var i = 1; i <= 6; i = i + 1) {
        let fi = f32(i);
        let dist_px = fi * (max_rad / 6.0);
        let w = exp(-(dist_px * dist_px) * inv_two_sigma_sq);
        let du = fi * step_u;
        let uv_l = clamp(sample_uv - vec2<f32>(du, 0.0), uv_min, uv_max);
        let uv_r = clamp(sample_uv + vec2<f32>(du, 0.0), uv_min, uv_max);
        let s_l = textureSampleLevel(underlay_texture, screen_sampler, uv_l, 0.0).rgb;
        let s_r = textureSampleLevel(underlay_texture, screen_sampler, uv_r, 0.0).rgb;
        accum = accum + (s_l + s_r) * w;
        w_sum = w_sum + 2.0 * w;
    }

    return vec4<f32>(accum / max(w_sum, 1e-4), 1.0);
}

@if(VERTICAL_COMPOSITE)
@fragment
fn backdrop_blur_v_composite(in: FullscreenVertexOutput) -> @location(0) vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(underlay_texture));
    let inv_size = 1.0 / max(tex_size, vec2<f32>(1.0));
    let vp_origin = view.viewport.xy;
    let vp_size = max(view.viewport.zw, vec2<f32>(1.0));
    let vp_uv = clamp((in.position.xy - vp_origin) / vp_size, vec2<f32>(0.0), vec2<f32>(1.0));
    let uv_min = vec2<f32>(0.5) * inv_size;
    let uv_max = max(uv_min, (tex_size - vec2<f32>(0.5)) * inv_size);
    let sample_uv = clamp(vp_uv, uv_min, uv_max);

    let horiz_size = vec2<f32>(textureDimensions(horiz_texture));
    let inv_horiz = 1.0 / max(horiz_size, vec2<f32>(1.0));
    let h_uv_min = (vp_origin + vec2<f32>(0.5)) * inv_horiz;
    let h_uv_max = max(h_uv_min, (vp_origin + vp_size - vec2<f32>(0.5)) * inv_horiz);
    let h_sample_uv = clamp(in.position.xy * inv_horiz, h_uv_min, h_uv_max);

    let crisp = textureSampleLevel(underlay_texture, screen_sampler, sample_uv, 0.0);
    var out_rgb = crisp.rgb;

    let rect_count = min(i32(blur.blur_meta.x + 0.5), 16);
    for (var r = 0; r < 16; r = r + 1) {
        if r >= rect_count {
            break;
        }
        let rect = blur.rects[r];
        let rad = rect.params.x;
        let alpha_mul = clamp(rect.params.z, 0.0, 1.0);
        if rad <= 0.01 || alpha_mul <= 0.002 {
            continue;
        }

        let bmin_px = rect.bounds_uv.xy * vp_size;
        let bmax_px = rect.bounds_uv.zw * vp_size;
        let half_px = max((bmax_px - bmin_px) * 0.5, vec2<f32>(0.5));
        let center_px = (bmin_px + bmax_px) * 0.5;
        let local_px = vp_uv * vp_size - center_px;
        let dist_px = sd_rounded_box(local_px, half_px, rect.params.y);
        let cov = (1.0 - smoothstep(-0.75, 0.75, dist_px)) * alpha_mul;
        if cov <= 0.002 {
            continue;
        }

        let sigma = max(rad * 0.45, 0.75);
        let inv_two_sigma_sq = 0.5 / (sigma * sigma);
        let step_v = (rad / 6.0) * inv_horiz.y;

        var accum = textureSampleLevel(horiz_texture, screen_sampler, h_sample_uv, 0.0).rgb;
        var w_sum = 1.0;
        for (var i = 1; i <= 6; i = i + 1) {
            let fi = f32(i);
            let dist_tap = fi * (rad / 6.0);
            let w = exp(-(dist_tap * dist_tap) * inv_two_sigma_sq);
            let dv = fi * step_v;
            let uv_t = clamp(h_sample_uv - vec2<f32>(0.0, dv), h_uv_min, h_uv_max);
            let uv_b = clamp(h_sample_uv + vec2<f32>(0.0, dv), h_uv_min, h_uv_max);
            let s_t = textureSampleLevel(horiz_texture, screen_sampler, uv_t, 0.0).rgb;
            let s_b = textureSampleLevel(horiz_texture, screen_sampler, uv_b, 0.0).rgb;
            accum = accum + (s_t + s_b) * w;
            w_sum = w_sum + 2.0 * w;
        }

        var frosted = accum / max(w_sum, 1e-4);
        let tint_alpha = clamp(rect.params.w, 0.0, 0.85);
        if tint_alpha > 0.001 {
            frosted = mix(frosted, rect.tint_rgba.rgb, tint_alpha);
        }
        let sheen = clamp(rect.tint_rgba.w, 0.0, 0.25);
        if sheen > 0.001 {
            frosted = frosted + vec3<f32>(sheen);
        }
        out_rgb = mix(out_rgb, frosted, cov);
    }

    return vec4<f32>(out_rgb, 1.0);
}
