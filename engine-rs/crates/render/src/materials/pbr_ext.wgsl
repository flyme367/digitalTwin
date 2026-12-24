@if(BINDLESS)
import bevy_render::bindless::{bindless_samplers_filtering, bindless_textures_2d};

import bevy_pbr::render::{
    pbr_types,
    pbr_bindings,
    pbr_functions,
    pbr_functions::alpha_discard,
    pbr_fragment::pbr_input_from_standard_material,
    mesh_bindings::mesh,
    mesh_functions,
};
@if(BINDLESS)
import bevy_pbr::render::pbr_bindings::material_indices;
import bevy_pbr::decal::clustered::apply_decals;

@if(PREPASS_PIPELINE)
import bevy_pbr::prepass::io::{VertexOutput, FragmentOutput};
@if(PREPASS_PIPELINE)
import bevy_pbr::deferred::functions::deferred_output;
@else
import bevy_pbr::render::{
    forward_io::{VertexOutput, FragmentOutput},
    pbr_functions::{apply_pbr_lighting, main_pass_post_lighting_processing},
    pbr_types::STANDARD_MATERIAL_FLAGS_UNLIT_BIT,
};

struct PbrExtUniform {
    // x: albedo_strength, y: normal_strength, z: normal_space_is_object, w: albedo_alpha_channel
    params0: vec4<f32>,
    // x: receive_snow, y: receive_water, z: receive_ao_region, w: receive_video_fusion
    params1: vec4<f32>,
    // x: wetness, y: snow_cover, z: has_alpha_tex, w: has_lightmap_tex
    weather_params: vec4<f32>,
    // xyz: sss_color linear, w: sss_enabled
    sss_and_flags: vec4<f32>,
    // x: ao_region_count, y: lightmap_active, z: disable_lighting, w: effective_alpha
    ao_meta: vec4<f32>,
    ao_centers_radius: array<vec4<f32>, 8>,
    ao_extents_intensity: array<vec4<f32>, 8>,
    clip_planes: array<vec4<f32>, 4>,
    // x: clip_plane_count, y: vf_active (0/1), z: vf_alpha, w: vf_depth_bias
    clip_and_vf_meta: vec4<f32>,
    vf_view_proj: mat4x4<f32>,
    // x: selection_rim (0..1), y: bake_active (0/1), z: bake_y_min, w: bake_y_max
    ao_bake_params: vec4<f32>,
    // xy: min_xz, zw: size_xz
    ao_bake_bounds: vec4<f32>,
    // xyz: custom highlight linear RGB, w: has_custom_highlight
    highlight_color: vec4<f32>,
    // x: sweep_enabled, y: sweep_speed, z: sweep_height_span, w: time_sec
    tech_sweep_params: vec4<f32>,
    // xyz: sweep linear RGB, w: vertical_grad_strength
    tech_sweep_color: vec4<f32>,
    // xy: uv_speed, zw: alpha_uv_scale
    uv_scroll_params: vec4<f32>,
    // xy: normal_uv_scale, z: hud_spin_rad_per_sec, w: elapsed_sec
    extra_uv_and_spin: vec4<f32>,
    // x: receive_decals (0/1), y: decal_opacity (0..1), z: decal_active (0/1), w: lightmap_level
    decal_meta: vec4<f32>,
    decal_world_to_local: mat4x4<f32>,
    // x: enabled (0/1), y: density_u, z: density_v, w: line_width
    holo_grid_params: vec4<f32>,
    // xyz: linear grid/fresnel emissive RGB, w: fresnel_power
    holo_fresnel_color: vec4<f32>,
    // x: enabled (0/1), y: level_0_1, z: y_min, w: y_max
    holo_liquid_params: vec4<f32>,
    // xyz: linear liquid/meniscus emissive RGB, w: time_sec
    holo_liquid_color: vec4<f32>,
    // Extra VideoFusion projector matrices (slots 1..=3, up to 4 simultaneous projectors).
    vf_extra_view_projs: array<mat4x4<f32>, 3>,
    // Extra VideoFusion metadata (vf_active, vf_alpha, vf_depth_bias, 0.0) for slots 1..=3.
    vf_extra_metas: array<vec4<f32>, 3>,
    // UV atlas sub-rectangles (u_min, v_min, u_scale, v_scale) for VideoFusion slots 0..=3.
    vf_uv_rects: array<vec4<f32>, 4>,
    // xyz: active directional light / sun direction (towards light), w: SSS scattering strength.
    sss_sun_dir: vec4<f32>,
    // x: per_object_motion_blur (1.0 = per-object + camera velocity, 0.0 = camera-only velocity).
    motion_and_extra: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(100) var<uniform> pbr_ext: PbrExtUniform;
@group(constants::MATERIAL_BIND_GROUP) @binding(101) var ext_alpha_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(102) var ext_alpha_sampler: sampler;
@group(constants::MATERIAL_BIND_GROUP) @binding(103) var ext_lightmap_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(104) var ext_lightmap_sampler: sampler;
@group(constants::MATERIAL_BIND_GROUP) @binding(105) var ext_vf_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(106) var ext_vf_sampler: sampler;
@group(constants::MATERIAL_BIND_GROUP) @binding(107) var ext_ao_bake_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(108) var ext_ao_bake_sampler: sampler;
@group(constants::MATERIAL_BIND_GROUP) @binding(109) var ext_decal_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(110) var ext_decal_sampler: sampler;

fn discard_clipped_pbr(world_pos: vec3<f32>) {
    let plane_count = min(i32(pbr_ext.clip_and_vf_meta.x), 4);
    for (var i: i32 = 0; i < 4; i = i + 1) {
        if i >= plane_count {
            break;
        }
        let p = pbr_ext.clip_planes[i];
        if dot(world_pos, p.xyz) + p.w < 0.0 {
            discard;
        }
    }
}

fn apply_video_fusion_slot(
    world_pos: vec3<f32>,
    surf_n: vec3<f32>,
    view_proj: mat4x4<f32>,
    vf_alpha: f32,
    depth_bias: f32,
    uv_rect: vec4<f32>,
    base_rgb: vec3<f32>,
) -> vec3<f32> {
    if uv_rect.z <= 0.0 || uv_rect.w <= 0.0 {
        return base_rgb;
    }
    let clip_pos = view_proj * vec4<f32>(world_pos, 1.0);
    if clip_pos.w <= 0.0001 {
        return base_rgb;
    }
    let clip_offset = view_proj * vec4<f32>(world_pos + surf_n * 0.05, 1.0);
    let facing_delta = clip_pos.w - clip_offset.w;
    if facing_delta < -0.002 {
        return base_rgb;
    }
    let facing_fade = smoothstep(-0.002, 0.008, facing_delta);
    let ndc = clip_pos.xyz / clip_pos.w;
    let local_uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if local_uv.x < 0.0
        || local_uv.x > 1.0
        || local_uv.y < 0.0
        || local_uv.y > 1.0
        || ndc.z < -depth_bias
        || ndc.z > 1.0
    {
        return base_rgb;
    }
    let sample_uv = uv_rect.xy + local_uv * uv_rect.zw;
    let vf_tex = textureSampleLevel(ext_vf_texture, ext_vf_sampler, sample_uv, 0.0);
    let blend_a = clamp(vf_tex.a * vf_alpha * facing_fade, 0.0, 1.0);
    return mix(base_rgb, vf_tex.rgb, blend_a);
}

fn evaluate_ao_region_mask(world_pos: vec3<f32>) -> f32 {
    let count = i32(pbr_ext.ao_meta.x);
    var mask = 0.0;
    for (var i = 0; i < 8; i = i + 1) {
        if i >= count {
            break;
        }
        let cr = pbr_ext.ao_centers_radius[i];
        let ei = pbr_ext.ao_extents_intensity[i];
        if ei.w <= 0.001 {
            continue;
        }
        let local_d = world_pos - cr.xyz;
        let q = abs(local_d) - ei.xyz;
        let outside_dist = length(max(q, vec3<f32>(0.0)));
        let radius = max(cr.w, 0.05);
        if outside_dist < radius {
            let t = clamp(outside_dist / radius, 0.0, 1.0);
            let smooth_k = 1.0 - (t * t * (3.0 - 2.0 * t));
            mask = max(mask, smooth_k);
        }
    }
    return clamp(mask, 0.0, 1.0);
}

fn evaluate_ao_regions_crevice_fallback(world_pos: vec3<f32>, world_normal: vec3<f32>) -> f32 {
    let count = i32(pbr_ext.ao_meta.x);
    var factor = 1.0;
    let n_up = clamp(world_normal.y, -1.0, 1.0);
    // Only horizontal wall-bases and downward overhangs receive unbaked analytic crevice AO;
    // open flat upward ground (`n_up >= 0.85`) stays clean and bright instead of uniformly grey.
    let crevice_only = clamp(1.0 - smoothstep(0.15, 0.85, n_up), 0.0, 1.0);
    if crevice_only <= 0.001 {
        return 1.0;
    }
    let ground_band = 1.0 - smoothstep(0.05, 1.85, abs(world_pos.y));
    for (var i = 0; i < 8; i = i + 1) {
        if i >= count {
            break;
        }
        let cr = pbr_ext.ao_centers_radius[i];
        let ei = pbr_ext.ao_extents_intensity[i];
        let local_d = world_pos - cr.xyz;
        let q = abs(local_d) - ei.xyz;
        let outside_dist = length(max(q, vec3<f32>(0.0)));
        let radius = max(cr.w, 0.05);
        if outside_dist < radius {
            let t = clamp(outside_dist / radius, 0.0, 1.0);
            let smooth_k = 1.0 - (t * t * (3.0 - 2.0 * t));
            let darken = clamp(ei.w * 0.42 * crevice_only * (0.35 + 0.65 * ground_band), 0.0, 0.85);
            factor = factor * clamp(1.0 - smooth_k * darken, 0.12, 1.0);
        }
    }
    return clamp(factor, 0.12, 1.0);
}

@fragment
fn fragment(
    in: VertexOutput,
    @builtin(front_facing) is_front: bool,
) -> FragmentOutput {
    discard_clipped_pbr(in.world_position.xyz);

    var pbr_input = pbr_input_from_standard_material(in, is_front);

@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A) {
    if abs(pbr_ext.extra_uv_and_spin.z) > 1e-5
        && (pbr_input.material.flags & pbr_types::STANDARD_MATERIAL_FLAGS_BASE_COLOR_TEXTURE_BIT) != 0u
    {
        @if(BINDLESS)
        let hud_slot = mesh[in.instance_index].material_and_lightmap_bind_group_slot & 0xffffu;
        @if(BINDLESS)
        let hud_mat_base = pbr_bindings::material_array[material_indices[hud_slot].material].base_color;
        @else
        let hud_mat_base = pbr_bindings::material.base_color;
        @if(BINDLESS)
        let hud_tex_obj = bindless_textures_2d[material_indices[hud_slot].base_color_texture];
        @else
        let hud_tex_obj = pbr_bindings::base_color_texture;
        @if(BINDLESS)
        let hud_samp_obj = bindless_samplers_filtering[material_indices[hud_slot].base_color_sampler];
        @else
        let hud_samp_obj = pbr_bindings::base_color_sampler;
        @if(VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B)
        let hud_raw_uv = in.uv_b;
        @else
        let hud_raw_uv = in.uv;

        let hud_uv = (pbr_input.material.uv_transform * vec3<f32>(hud_raw_uv, 1.0)).xy;
        let centered = hud_uv - vec2<f32>(0.5, 0.5);
        let r_uv = length(centered);
        let ang = pbr_ext.extra_uv_and_spin.z * pbr_ext.extra_uv_and_spin.w;
        let ca = cos(ang);
        let sa = sin(ang);
        let uv_cw = vec2<f32>(centered.x * ca - centered.y * sa, centered.x * sa + centered.y * ca) + vec2<f32>(0.5, 0.5);
        let uv_ccw = vec2<f32>(centered.x * ca + centered.y * sa, -centered.x * sa + centered.y * ca) + vec2<f32>(0.5, 0.5);

        let outer_sample = textureSampleLevel(hud_tex_obj, hud_samp_obj, hud_uv, 1.0);
        let arcs_sample = 0.5 * textureSampleLevel(hud_tex_obj, hud_samp_obj, uv_cw, 1.0)
                        + 0.5 * textureSampleLevel(hud_tex_obj, hud_samp_obj, uv_ccw, 1.0);
        let band_mix = smoothstep(0.425, 0.445, r_uv);
        pbr_input.material.base_color = hud_mat_base * mix(arcs_sample, outer_sample, band_mix);
    }
}

@if(VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B)
    let raw_alpha_uv = in.uv_b;
@elif(VERTEX_UVS_A)
    let raw_alpha_uv = in.uv;
@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A)
    let ext_alpha_uv = select(
        (pbr_input.material.uv_transform * vec3<f32>(raw_alpha_uv, 1.0)).xy,
        raw_alpha_uv * pbr_ext.uv_scroll_params.zw,
        pbr_ext.uv_scroll_params.z > 0.0 && pbr_ext.uv_scroll_params.w > 0.0,
    );
@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A)
    let ext_alpha_sample = textureSampleLevel(ext_alpha_texture, ext_alpha_sampler, ext_alpha_uv, 0.0);

@if(VERTEX_UVS_B)
    let ext_lm_uv = (pbr_input.material.uv_transform * vec3<f32>(in.uv_b, 1.0)).xy;
@elif(VERTEX_UVS_A)
    let ext_lm_uv = (pbr_input.material.uv_transform * vec3<f32>(in.uv, 1.0)).xy;
@if(VERTEX_UVS_A || VERTEX_UVS_B)
    let ext_lm_sample = textureSampleLevel(ext_lightmap_texture, ext_lightmap_sampler, ext_lm_uv, 0.0);

    // Albedo strength & alpha channel gating.
    pbr_input.material.base_color = vec4<f32>(
        pbr_input.material.base_color.rgb * max(pbr_ext.params0.x, 0.0),
        select(pbr_ext.ao_meta.w, pbr_input.material.base_color.a, pbr_ext.params0.w > 0.5),
    );

@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A)
    if abs(pbr_ext.weather_params.z) > 1e-4 {
        let alpha_lvl = abs(pbr_ext.weather_params.z);
        let raw_mask = select(
            max(ext_alpha_sample.r, ext_alpha_sample.a),
            dot(ext_alpha_sample.rgb, vec3<f32>(0.2126, 0.7152, 0.0722)),
            pbr_ext.weather_params.z < 0.0,
        );
        pbr_input.material.base_color.a *= clamp(raw_mask * alpha_lvl, 0.0, 1.0);
    }

    pbr_input.material.base_color = alpha_discard(
        pbr_input.material.flags,
        pbr_input.material.alpha_cutoff,
        pbr_input.material.base_color
    );

    // Normal strength & normal space modulation (params0.z > 0.5 => TwinNormalSpace::Object).
@if(!LOAD_PREPASS_NORMALS && !MESHLET_MESH_MATERIAL_PASS && STANDARD_MATERIAL_NORMAL_MAP) {
    let double_sided = (pbr_input.material.flags & pbr_types::STANDARD_MATERIAL_FLAGS_DOUBLE_SIDED_BIT) != 0u;
    let is_logically_front = pbr_functions::winding_corrected_front_facing(pbr_input.flags, is_front);
    let flip = f32(!double_sided || is_logically_front) * 2.0 - 1.0;
    let geom_n = normalize(pbr_input.world_normal) * flip;
    var target_n = normalize(pbr_input.N);
@if(VERTEX_UVS_A || (VERTEX_UVS_B && STANDARD_MATERIAL_NORMAL_MAP_UV_B)) {
    let has_custom_nm_scale = pbr_ext.extra_uv_and_spin.x > 0.0 && pbr_ext.extra_uv_and_spin.y > 0.0;
    if pbr_ext.params0.z > 0.5 || has_custom_nm_scale {
        @if(BINDLESS)
        let slot = mesh[in.instance_index].material_and_lightmap_bind_group_slot & 0xffffu;
        @if(BINDLESS)
        let nm_tex = bindless_textures_2d[material_indices[slot].normal_map_texture];
        @else
        let nm_tex = pbr_bindings::normal_map_texture;
        @if(BINDLESS)
        let nm_samp = bindless_samplers_filtering[material_indices[slot].normal_map_sampler];
        @else
        let nm_samp = pbr_bindings::normal_map_sampler;
        @if(VERTEX_UVS_B && STANDARD_MATERIAL_NORMAL_MAP_UV_B)
        let raw_nm_uv = in.uv_b;
        @else
        let raw_nm_uv = in.uv;
        let nm_uv = select(
            (pbr_input.material.uv_transform * vec3<f32>(raw_nm_uv, 1.0)).xy,
            raw_nm_uv * pbr_ext.extra_uv_and_spin.xy,
            has_custom_nm_scale,
        );
        let obj_texel = textureSampleLevel(nm_tex, nm_samp, nm_uv, 0.0).rgb;
        if pbr_ext.params0.z > 0.5 {
            let obj_n = obj_texel * 2.0 - 1.0;
            if any(obj_n != vec3<f32>(0.0)) {
                let world_obj_n = mesh_functions::mesh_normal_local_to_world(
                    normalize(obj_n),
                    in.instance_index,
                );
                target_n = normalize(world_obj_n * flip);
            }
        } else {
            @if(VERTEX_TANGENTS) {
                let nt = obj_texel * 2.0 - 1.0;
                let world_t = normalize(in.world_tangent.xyz);
                let world_b = normalize(cross(geom_n, world_t)) * in.world_tangent.w * flip;
                target_n = normalize(nt.x * world_t + nt.y * world_b + nt.z * geom_n);
            }
        }
    }
}
    // Scale only the tangential slope relative to geom_n so bump-texture-level (0..3+) preserves
    // relief contrast without flipping steep brick/stone/wood/metal normals.
    let n_strength = clamp(pbr_ext.params0.y, 0.0, 4.0);
    let n_dot = dot(target_n, geom_n);
    let n_para = geom_n * max(n_dot, 0.0001);
    let n_tan = target_n - geom_n * n_dot;
    pbr_input.N = normalize(n_para + n_tan * n_strength);
}

    // Geometric contact & horizon baked AoRegion shading (supports `4x2` 8-volume slot atlas, 5-tap cross filter, & wall-foot normal push).
    if pbr_ext.params1.z > 0.5 {
        let wp = pbr_input.world_position.xyz;
        let n_dir = normalize(pbr_input.N);
        let up_surface_w = smoothstep(0.35, 0.85, n_dir.y);
        var combined_ao = 1.0;
        if pbr_ext.ao_bake_params.y > 1.5 {
            let count = min(i32(pbr_ext.ao_meta.x), 8);
            let tile_res = max(pbr_ext.ao_bake_params.z, 16.0);
            let horiz_len = length(n_dir.xz);
            for (var i = 0; i < 8; i = i + 1) {
                if i >= count {
                    break;
                }
                let cr = pbr_ext.ao_centers_radius[i];
                let ei = pbr_ext.ao_extents_intensity[i];
                let local_d = wp - cr.xyz;
                let q = abs(local_d) - ei.xyz;
                let outside_dist = length(max(q, vec3<f32>(0.0)));
                let radius = max(cr.w, 0.05);
                if outside_dist < radius {
                    let t_edge = clamp(outside_dist / radius, 0.0, 1.0);
                    let vol_mask = 1.0 - (t_edge * t_edge * (3.0 - 2.0 * t_edge));
                    let size_xz = max(ei.xz * 2.0, vec2<f32>(0.1));
                    let min_xz = cr.xz - ei.xz;
                    let cell_world = max(size_xz.x, size_xz.y) / tile_res;
                    let wall_push = select(
                        vec2<f32>(0.0),
                        (n_dir.xz / max(horiz_len, 1e-4)) * (cell_world * 1.15 * clamp(1.0 - abs(n_dir.y), 0.0, 1.0)),
                        horiz_len > 0.25,
                    );
                    let local_uv = ((wp.xz + wall_push) - min_xz) / size_xz;
                    if local_uv.x >= 0.0 && local_uv.x <= 1.0 && local_uv.y >= 0.0 && local_uv.y <= 1.0 {
                        let margin = 0.75 / tile_res;
                        let clamped_uv = clamp(local_uv, vec2<f32>(margin), vec2<f32>(1.0 - margin));
                        let tile_origin = vec2<f32>(f32(i % 4) * 0.25, f32(i / 4) * 0.5);
                        let tile_scale = vec2<f32>(0.25, 0.5);
                        let uv_c = tile_origin + clamped_uv * tile_scale;
                        let step_uv = (0.85 / tile_res) * tile_scale;
                        let uv_min = tile_origin + vec2<f32>(margin) * tile_scale;
                        let uv_max = tile_origin + vec2<f32>(1.0 - margin) * tile_scale;
                        let s_c = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, uv_c, 0.0).rg;
                        let s_px = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(uv_c + vec2<f32>(step_uv.x, 0.0), uv_min, uv_max), 0.0).r;
                        let s_nx = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(uv_c - vec2<f32>(step_uv.x, 0.0), uv_min, uv_max), 0.0).r;
                        let s_pz = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(uv_c + vec2<f32>(0.0, step_uv.y), uv_min, uv_max), 0.0).r;
                        let s_nz = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(uv_c - vec2<f32>(0.0, step_uv.y), uv_min, uv_max), 0.0).r;
                        let baked_ao = s_c.x * 0.40 + (s_px + s_nx + s_pz + s_nz) * 0.15;
                        let border_d = min(min(local_uv.x, 1.0 - local_uv.x), min(local_uv.y, 1.0 - local_uv.y));
                        let border_fade = smoothstep(0.0, 0.14, border_d);
                        let floor_y = max(cr.y - ei.y, 0.0) + (1.0 - s_c.y) * max(ei.y * 2.0, 0.1);
                        let h_above_floor = max(wp.y - floor_y, 0.0);
                        let wall_vert_ao = 0.34 * (1.0 - smoothstep(0.0, 0.85, h_above_floor));
                        let height_mask = mix(wall_vert_ao, 1.0, up_surface_w);
                        let crevice_gain = mix(0.92, 1.12, up_surface_w);
                        let occl = clamp((1.0 - baked_ao) * crevice_gain * vol_mask * border_fade * height_mask, 0.0, 0.90);
                        combined_ao = min(combined_ao, clamp(1.0 - occl, 0.10, 1.0));
                    }
                }
            }
        } else if pbr_ext.ao_bake_params.y > 0.5 {
            let tex_dim = vec2<f32>(max(textureDimensions(ext_ao_bake_texture, 0), vec2<u32>(2u)));
            let size_xz = max(pbr_ext.ao_bake_bounds.zw, vec2<f32>(0.001));
            let cell_world = max(size_xz.x, size_xz.y) / max(tex_dim.x, 16.0);
            let horiz_len = length(n_dir.xz);
            let wall_push = select(
                vec2<f32>(0.0),
                (n_dir.xz / max(horiz_len, 1e-4)) * (cell_world * 1.15 * clamp(1.0 - abs(n_dir.y), 0.0, 1.0)),
                horiz_len > 0.25,
            );
            let b_uv = ((wp.xz + wall_push) - pbr_ext.ao_bake_bounds.xy) / size_xz;
            if wp.y >= (pbr_ext.ao_bake_params.z - 0.5)
                && wp.y <= (pbr_ext.ao_bake_params.w + 0.5)
                && b_uv.x >= 0.0
                && b_uv.x <= 1.0
                && b_uv.y >= 0.0
                && b_uv.y <= 1.0
            {
                let texel = 0.85 / tex_dim;
                let s_c = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, b_uv, 0.0).rg;
                let s_px = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(b_uv + vec2<f32>(texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
                let s_nx = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(b_uv - vec2<f32>(texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
                let s_pz = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(b_uv + vec2<f32>(0.0, texel.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
                let s_nz = textureSampleLevel(ext_ao_bake_texture, ext_ao_bake_sampler, clamp(b_uv - vec2<f32>(0.0, texel.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
                let baked_ao = s_c.x * 0.40 + (s_px + s_nx + s_pz + s_nz) * 0.15;
                let border_d = min(min(b_uv.x, 1.0 - b_uv.x), min(b_uv.y, 1.0 - b_uv.y));
                let border_fade = smoothstep(0.0, 0.14, border_d);
                let span_y = max(pbr_ext.ao_bake_params.w - pbr_ext.ao_bake_params.z, 0.1);
                let floor_y = max(pbr_ext.ao_bake_params.z, 0.0) + (1.0 - s_c.y) * span_y;
                let h_above_floor = max(wp.y - floor_y, 0.0);
                let wall_vert_ao = 0.34 * (1.0 - smoothstep(0.0, 0.85, h_above_floor));
                let height_mask = mix(wall_vert_ao, 1.0, up_surface_w);
                let vol_mask = select(1.0, evaluate_ao_region_mask(wp), pbr_ext.ao_meta.x > 0.5);
                let crevice_gain = mix(0.92, 1.12, up_surface_w);
                let occl = clamp((1.0 - baked_ao) * crevice_gain * vol_mask * border_fade * height_mask, 0.0, 0.90);
                combined_ao = clamp(1.0 - occl, 0.10, 1.0);
            } else if pbr_ext.ao_meta.x > 0.5 {
                combined_ao = evaluate_ao_regions_crevice_fallback(wp, n_dir);
            }
        } else if pbr_ext.ao_meta.x > 0.5 {
            combined_ao = evaluate_ao_regions_crevice_fallback(wp, n_dir);
        }
        if combined_ao < 0.999 {
            pbr_input.diffuse_occlusion *= combined_ao;
            pbr_input.specular_occlusion *= mix(1.0, combined_ao, 0.88);
            let direct_weight = mix(0.24, 0.84, up_surface_w);
            let ao_albedo = mix(1.0, pow(clamp(combined_ao, 0.0, 1.0), 1.38), direct_weight);
            pbr_input.material.base_color = vec4<f32>(
                pbr_input.material.base_color.rgb * ao_albedo,
                pbr_input.material.base_color.a,
            );
        }
    }

    // VideoFusion projective texture receiver (`receive_video_fusion`) with backface guard — up to 4 simultaneous projectors.
    if pbr_ext.params1.w > 0.5 && pbr_ext.clip_and_vf_meta.y > 0.5 {
        let surf_n = normalize(pbr_input.world_normal);
        var vf_rgb = apply_video_fusion_slot(
            in.world_position.xyz,
            surf_n,
            pbr_ext.vf_view_proj,
            pbr_ext.clip_and_vf_meta.z,
            pbr_ext.clip_and_vf_meta.w,
            pbr_ext.vf_uv_rects[0],
            pbr_input.material.base_color.rgb,
        );
        for (var vf_i: i32 = 0; vf_i < 3; vf_i = vf_i + 1) {
            let vf_meta = pbr_ext.vf_extra_metas[vf_i];
            if vf_meta.x > 0.5 {
                vf_rgb = apply_video_fusion_slot(
                    in.world_position.xyz,
                    surf_n,
                    pbr_ext.vf_extra_view_projs[vf_i],
                    vf_meta.y,
                    vf_meta.z,
                    pbr_ext.vf_uv_rects[vf_i + 1],
                    vf_rgb,
                );
            }
        }
        pbr_input.material.base_color = vec4<f32>(vf_rgb, pbr_input.material.base_color.a);
    }

    // Weather wetness / puddle receiver.
    let wetness = clamp(pbr_ext.weather_params.x, 0.0, 1.0);
    if pbr_ext.params1.y > 0.5 && wetness > 0.01 {
        let dark = 1.0 - 0.28 * wetness;
        pbr_input.material.base_color = vec4<f32>(
            pbr_input.material.base_color.rgb * dark,
            pbr_input.material.base_color.a,
        );
        pbr_input.material.perceptual_roughness = clamp(
            pbr_input.material.perceptual_roughness * (1.0 - 0.72 * wetness),
            0.06,
            1.0,
        );
        pbr_input.material.reflectance = max(
            pbr_input.material.reflectance,
            vec3<f32>(0.35 + 0.55 * wetness),
        );
    }

    // Weather snow accumulation receiver (upward-facing surfaces accumulate more snow).
    let snow_cover = clamp(pbr_ext.weather_params.y, 0.0, 1.0);
    if pbr_ext.params1.x > 0.5 && snow_cover > 0.01 {
        let up_mask = smoothstep(0.25, 0.85, pbr_input.N.y);
        let snow_mix = clamp(snow_cover * 0.82 * up_mask, 0.0, 0.9);
        pbr_input.material.base_color = vec4<f32>(
            mix(pbr_input.material.base_color.rgb, vec3<f32>(0.86, 0.90, 0.98), snow_mix),
            pbr_input.material.base_color.a,
        );
        pbr_input.material.perceptual_roughness = max(
            pbr_input.material.perceptual_roughness,
            mix(pbr_input.material.perceptual_roughness, 0.62, snow_mix),
        );
    }

    // Real-time view- and light-dependent Subsurface Scattering (wrap diffuse + backlit transmission + grazing rim).
    if pbr_ext.sss_and_flags.w > 0.5 {
        let sss_n = normalize(pbr_input.N);
        let sss_v = normalize(pbr_input.V);
        let raw_l = pbr_ext.sss_sun_dir.xyz;
        let sss_l = select(
            normalize(vec3<f32>(0.4, 0.78, 0.48)),
            normalize(raw_l),
            dot(raw_l, raw_l) > 1e-4,
        );
        let sss_strength = clamp(pbr_ext.sss_sun_dir.w, 0.1, 4.0);
        let ndotl = dot(sss_n, sss_l);
        let wrap = 0.55;
        let wrap_diffuse = clamp((ndotl + wrap) / (1.0 + wrap), 0.0, 1.0);
        let terminator_band = clamp(wrap_diffuse - max(ndotl, 0.0), 0.0, 1.0);
        let half_back = normalize(sss_l + sss_n * 0.35);
        let v_dot_back = clamp(dot(sss_v, -half_back), 0.0, 1.0);
        let backlit = pow(v_dot_back, 3.0) * 0.65;
        let rim_fresnel = pow(1.0 - clamp(abs(dot(sss_n, sss_v)), 0.0, 1.0), 2.5);
        let sky_fill = clamp(sss_l.y * 0.5 + 0.5, 0.15, 1.0);
        let sss_term = (terminator_band * 0.42 + backlit * sky_fill + rim_fresnel * 0.18 * wrap_diffuse) * sss_strength;
        let scatter_tint = pbr_ext.sss_and_flags.rgb * mix(vec3<f32>(1.0), pbr_input.material.base_color.rgb, 0.35);
        pbr_input.material.emissive += vec4<f32>(scatter_tint * sss_term, 0.0);
    }

    // City Builder white-box vertical architectural gradient + upward tech scanline (`白模扫光`).
    if pbr_ext.tech_sweep_params.x > 0.5 {
        let wp_y = in.world_position.y;
        let span = max(pbr_ext.tech_sweep_params.z, 1.0);
        let h_norm = clamp(wp_y / span, 0.0, 1.0);
        let grad_k = clamp(pbr_ext.tech_sweep_color.w, 0.0, 1.0);
        let vert_grad = mix(1.0, mix(0.42, 1.08, h_norm), grad_k);
        pbr_input.material.base_color = vec4<f32>(
            pbr_input.material.base_color.rgb * vert_grad,
            pbr_input.material.base_color.a,
        );
        let sweep_phase = fract(wp_y / span - pbr_ext.tech_sweep_params.w * pbr_ext.tech_sweep_params.y);
        let band = pow(clamp(1.0 - abs(sweep_phase - 0.5) * 2.0, 0.0, 1.0), 14.0);
        let crest = smoothstep(0.92, 1.0, h_norm) * 0.35;
        pbr_input.material.emissive += vec4<f32>(
            pbr_ext.tech_sweep_color.rgb * (band * 2.2 + crest),
            0.0,
        );
    }

@if(VERTEX_UVS_A)
    let holo_base_uv = in.uv;
@else
    let holo_base_uv = in.world_position.xy * 0.25 + vec2<f32>(in.world_position.z * 0.25, 0.0);
    let holo_uv_fw = fwidth(holo_base_uv);

    // Holographic latitude/longitude wireframe grid + Fresnel rim glow.
    if pbr_ext.holo_grid_params.x > 0.5 {
        let density = max(pbr_ext.holo_grid_params.yz, vec2<f32>(1.0));
        let line_w = clamp(pbr_ext.holo_grid_params.w, 0.004, 0.25);
        let grid_p = holo_base_uv * density;
        let cell_dist = abs(fract(grid_p - vec2<f32>(0.5)) - vec2<f32>(0.5));
        let fw = clamp(holo_uv_fw * density, vec2<f32>(0.014), vec2<f32>(0.32));
        let line_u = 1.0 - smoothstep(line_w, line_w + fw.x * 1.35, cell_dist.x);
        let line_v = 1.0 - smoothstep(line_w, line_w + fw.y * 1.35, cell_dist.y);
        let line_mask = max(line_u, line_v);
        let h_n = normalize(pbr_input.N);
        let h_v = normalize(pbr_input.V);
        let fresnel = pow(
            1.0 - clamp(abs(dot(h_n, h_v)), 0.0, 1.0),
            max(pbr_ext.holo_fresnel_color.w, 0.3),
        );
        let glow_factor = line_mask * 1.05 + fresnel * 0.85 + 0.14;
        pbr_input.material.emissive += vec4<f32>(pbr_ext.holo_fresnel_color.rgb * glow_factor, 0.0);
        if pbr_input.material.base_color.a < 0.99 {
            pbr_input.material.base_color.a = clamp(
                pbr_input.material.base_color.a + line_mask * 0.42 + fresnel * 0.28,
                0.0,
                0.98,
            );
        }
    }

    // World-space holographic liquid-level fill cutoff with animated glowing meniscus rim.
    if pbr_ext.holo_liquid_params.x > 0.5 {
        let wp = in.world_position.xyz;
        let y_min = pbr_ext.holo_liquid_params.z;
        let y_span = max(pbr_ext.holo_liquid_params.w - y_min, 0.01);
        let h_rel = clamp((wp.y - y_min) / y_span, 0.0, 1.0);
        let t_liq = pbr_ext.holo_liquid_color.w;
        let wave = 0.018 * sin(wp.x * 2.2 + t_liq * 2.3) * cos(wp.z * 2.2 - t_liq * 1.8)
            + 0.008 * sin((wp.x - wp.z) * 1.6 + t_liq * 3.1);
        let surf = clamp(pbr_ext.holo_liquid_params.y + wave, 0.0, 1.02);
        let fill = 1.0 - smoothstep(surf - 0.024, surf + 0.010, h_rel);
        let meniscus = exp(-abs(h_rel - surf) * 44.0) * smoothstep(0.0, 0.04, surf);
        let bottom_boost = mix(1.05, 0.48, clamp(h_rel / max(surf, 0.05), 0.0, 1.0));
        let liq_emit = fill * bottom_boost + meniscus * 1.45;
        pbr_input.material.emissive += vec4<f32>(pbr_ext.holo_liquid_color.rgb * liq_emit, 0.0);
        if pbr_input.material.base_color.a < 0.99 {
            pbr_input.material.base_color.a = clamp(
                pbr_input.material.base_color.a + fill * 0.36 + meniscus * 0.32,
                0.0,
                0.98,
            );
        }
    }

    // Projected 3D Decal receiver (`receive-decal` / `receiveDecals` on mesh).
    if pbr_ext.decal_meta.x > 0.5 && pbr_ext.decal_meta.z > 0.5 {
        let d_local = (pbr_ext.decal_world_to_local * vec4<f32>(in.world_position.xyz, 1.0)).xyz;
        if abs(d_local.x) <= 0.5 && abs(d_local.y) <= 0.5 && abs(d_local.z) <= 0.5 {
            let d_uv = vec2<f32>(d_local.x + 0.5, d_local.z + 0.5);
            let y_fade = smoothstep(0.5, 0.4, abs(d_local.y));
            let d_tex = textureSampleLevel(ext_decal_texture, ext_decal_sampler, d_uv, 0.0);
            let d_alpha = clamp(d_tex.a * pbr_ext.decal_meta.y * y_fade, 0.0, 1.0);
            pbr_input.material.base_color = vec4<f32>(
                mix(pbr_input.material.base_color.rgb, d_tex.rgb, d_alpha),
                pbr_input.material.base_color.a,
            );
        }
    }

    if pbr_ext.ao_meta.z > 0.5 {
        pbr_input.material.flags |= pbr_types::STANDARD_MATERIAL_FLAGS_UNLIT_BIT;
    }

    if pbr_ext.decal_meta.x > 0.5 {
        apply_decals(&pbr_input);
    }

@if(PREPASS_PIPELINE && !LIGHTMAP && (VERTEX_UVS_A || VERTEX_UVS_B))
    if pbr_ext.ao_meta.y > 0.5 && pbr_ext.weather_params.w > 0.5 {
        let lm_level_d = max(pbr_ext.decal_meta.w, 0.0);
        pbr_input.material.emissive += vec4<f32>(
            ext_lm_sample.rgb * pbr_input.material.base_color.rgb * lm_level_d,
            0.0,
        );
    }

@if(PREPASS_PIPELINE)
    let out = deferred_output(in, pbr_input);
@if(!PREPASS_PIPELINE)
    var out: FragmentOutput;
@if(!PREPASS_PIPELINE)
    if (pbr_input.material.flags & STANDARD_MATERIAL_FLAGS_UNLIT_BIT) == 0u {
        out.color = apply_pbr_lighting(pbr_input);
@if(!LIGHTMAP && (VERTEX_UVS_A || VERTEX_UVS_B))
        if pbr_ext.ao_meta.y > 0.5 && pbr_ext.weather_params.w > 0.5 {
            let lm_level = max(pbr_ext.decal_meta.w, 0.0);
            out.color = vec4<f32>(
                out.color.rgb + ext_lm_sample.rgb * pbr_input.material.base_color.rgb * lm_level,
                out.color.a,
            );
        }
    } else {
        out.color = pbr_input.material.base_color;
    }
@if(!PREPASS_PIPELINE) {
    let sel_rim = pbr_ext.ao_bake_params.x;
    if sel_rim > 0.01 {
        let n_unit = normalize(pbr_input.N);
        let v_unit = normalize(pbr_input.V);
        let ndotv = clamp(abs(dot(n_unit, v_unit)), 0.0, 1.0);
        let rim = pow(1.0 - ndotv, 2.4);
        let has_custom = pbr_ext.highlight_color.w > 0.5;
        let glow_col = select(
            vec3<f32>(1.0, 0.78, 0.14),
            pbr_ext.highlight_color.rgb,
            has_custom,
        );
        let base_fill = select(0.06, 0.10, has_custom);
        let edge_boost = clamp(rim * 0.78, 0.0, 0.85);
        out.color = vec4<f32>(
            out.color.rgb + glow_col * (base_fill + (1.0 - base_fill) * edge_boost) * sel_rim,
            out.color.a,
        );
    }
}
@if(!PREPASS_PIPELINE)
    out.color = main_pass_post_lighting_processing(pbr_input, out.color);

    return out;
}
