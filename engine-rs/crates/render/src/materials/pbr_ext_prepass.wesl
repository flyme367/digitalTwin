import bevy_pbr::{
    render::{
        pbr_prepass_functions,
        pbr_bindings,
        pbr_types,
        pbr_functions,
        pbr_functions::SampleBias,
        mesh_bindings::mesh,
        mesh_view_bindings::view,
    },
    prepass::io as prepass_io,
};

@if(BINDLESS)
import bevy_render::bindless::{bindless_samplers_filtering, bindless_textures_2d};

@if(BINDLESS)
import bevy_pbr::render::pbr_bindings::material_indices;

struct PbrExtUniform {
    params0: vec4<f32>,
    params1: vec4<f32>,
    weather_params: vec4<f32>,
    sss_and_flags: vec4<f32>,
    ao_meta: vec4<f32>,
    ao_centers_radius: array<vec4<f32>, 8>,
    ao_extents_intensity: array<vec4<f32>, 8>,
    clip_planes: array<vec4<f32>, 4>,
    clip_and_vf_meta: vec4<f32>,
    vf_view_proj: mat4x4<f32>,
    ao_bake_params: vec4<f32>,
    ao_bake_bounds: vec4<f32>,
    highlight_color: vec4<f32>,
    tech_sweep_params: vec4<f32>,
    tech_sweep_color: vec4<f32>,
    uv_scroll_params: vec4<f32>,
    extra_uv_and_spin: vec4<f32>,
    decal_meta: vec4<f32>,
    decal_world_to_local: mat4x4<f32>,
    holo_grid_params: vec4<f32>,
    holo_fresnel_color: vec4<f32>,
    holo_liquid_params: vec4<f32>,
    holo_liquid_color: vec4<f32>,
    vf_extra_view_projs: array<mat4x4<f32>, 3>,
    vf_extra_metas: array<vec4<f32>, 3>,
    vf_uv_rects: array<vec4<f32>, 4>,
    sss_sun_dir: vec4<f32>,
    motion_and_extra: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(100) var<uniform> pbr_ext: PbrExtUniform;
@group(constants::MATERIAL_BIND_GROUP) @binding(101) var ext_alpha_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(102) var ext_alpha_sampler: sampler;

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

fn prepass_alpha_discard_pbr_ext(in: prepass_io::VertexOutput) {
@if(MAY_DISCARD) {
@if(BINDLESS) {
    let slot = mesh[in.instance_index].material_and_lightmap_bind_group_slot & 0xffffu;
    var output_color: vec4<f32> = pbr_bindings::material_array[material_indices[slot].material].base_color;
    let flags = pbr_bindings::material_array[material_indices[slot].material].flags;
    let alpha_cutoff = pbr_bindings::material_array[material_indices[slot].material].alpha_cutoff;
    let uv_transform = pbr_bindings::material_array[material_indices[slot].material].uv_transform;
}
@else {
    var output_color: vec4<f32> = pbr_bindings::material.base_color;
    let flags = pbr_bindings::material.flags;
    let alpha_cutoff = pbr_bindings::material.alpha_cutoff;
    let uv_transform = pbr_bindings::material.uv_transform;
}

@if(VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B)
    let raw_base_uv = in.uv_b;
@elif(VERTEX_UVS_A)
    let raw_base_uv = in.uv;
@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A)
    let base_uv = (uv_transform * vec3(raw_base_uv, 1.0)).xy;

@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A) {
    if (flags & pbr_types::STANDARD_MATERIAL_FLAGS_BASE_COLOR_TEXTURE_BIT) != 0u {
@if(BINDLESS)
        let texture = bindless_textures_2d[material_indices[slot].base_color_texture];
@else
        let texture = pbr_bindings::base_color_texture;
@if(BINDLESS)
        let sampler_ = bindless_samplers_filtering[material_indices[slot].base_color_sampler];
@else
        let sampler_ = pbr_bindings::base_color_sampler;
        output_color = output_color * textureSampleBias(
            texture,
            sampler_,
            base_uv,
            view.mip_bias
        );
    }
}

    output_color.a = select(pbr_ext.ao_meta.w, output_color.a, pbr_ext.params0.w > 0.5);

@if((VERTEX_UVS_B && STANDARD_MATERIAL_BASE_COLOR_UV_B) || VERTEX_UVS_A) {
    let ext_alpha_uv = select(
        base_uv,
        raw_base_uv * pbr_ext.uv_scroll_params.zw,
        pbr_ext.uv_scroll_params.z > 0.0 && pbr_ext.uv_scroll_params.w > 0.0,
    );
    let ext_alpha_sample = textureSampleLevel(ext_alpha_texture, ext_alpha_sampler, ext_alpha_uv, 0.0);
    if pbr_ext.weather_params.z > 0.5 {
        let mask_a = max(ext_alpha_sample.r, ext_alpha_sample.a);
        output_color.a *= mask_a;
    }
}

    pbr_prepass_functions::prepass_alpha_discard(flags, alpha_cutoff, output_color);
}
}

@if(PREPASS_FRAGMENT)
@fragment
fn fragment(
    in: prepass_io::VertexOutput,
    @builtin(front_facing) is_front: bool,
) -> prepass_io::FragmentOutput {
    discard_clipped_pbr(in.world_position.xyz);

@if(BINDLESS)
    let slot = mesh[in.instance_index].material_and_lightmap_bind_group_slot & 0xffffu;
@if(BINDLESS)
    let flags = pbr_bindings::material_array[material_indices[slot].material].flags;
@if(BINDLESS)
    let uv_transform = pbr_bindings::material_array[material_indices[slot].material].uv_transform;
@if(!BINDLESS)
    let flags = pbr_bindings::material.flags;
@if(!BINDLESS)
    let uv_transform = pbr_bindings::material.uv_transform;

@if(VISIBILITY_RANGE_DITHER)
    pbr_functions::visibility_range_dither(in.position, in.visibility_range_dither);

    prepass_alpha_discard_pbr_ext(in);

    var out: prepass_io::FragmentOutput;

@if(UNCLIPPED_DEPTH_ORTHO_EMULATION)
    out.frag_depth = in.unclipped_depth;

@if(NORMAL_PREPASS)
    if (flags & pbr_types::STANDARD_MATERIAL_FLAGS_UNLIT_BIT) == 0u {
        let double_sided = (flags & pbr_types::STANDARD_MATERIAL_FLAGS_DOUBLE_SIDED_BIT) != 0u;
        let mesh_flags = mesh[in.instance_index].flags;
        let is_logically_front = pbr_functions::winding_corrected_front_facing(mesh_flags, is_front);
        let world_normal = pbr_functions::prepare_world_normal(
            in.world_normal,
            double_sided,
            is_logically_front,
        );
        var normal = world_normal;

@if(VERTEX_UVS) {
@if(VERTEX_TANGENTS) {
@if(STANDARD_MATERIAL_NORMAL_MAP) {
@if(STANDARD_MATERIAL_NORMAL_MAP_UV_B)
        let uv = (uv_transform * vec3(in.uv_b, 1.0)).xy;
@else
        let uv = (uv_transform * vec3(in.uv, 1.0)).xy;
        var bias: SampleBias;
        bias.mip_bias = view.mip_bias;
@if(BINDLESS)
        let texture = bindless_textures_2d[material_indices[slot].normal_map_texture];
@else
        let texture = pbr_bindings::normal_map_texture;
@if(BINDLESS)
        let sampler_ = bindless_samplers_filtering[material_indices[slot].normal_map_sampler];
@else
        let sampler_ = pbr_bindings::normal_map_sampler;
        let Nt = textureSampleBias(texture, sampler_, uv, bias.mip_bias).rgb;
        let TBN = pbr_functions::calculate_tbn_mikktspace(normal, in.world_tangent);
        let mapped_n = pbr_functions::apply_normal_mapping(
            flags,
            TBN,
            double_sided,
            is_logically_front,
            Nt,
        );
        let flip = f32(!double_sided || is_logically_front) * 2.0 - 1.0;
        let geom_n = normalize(in.world_normal) * flip;
        let n_strength = clamp(pbr_ext.params0.y, 0.0, 4.0);
        let n_dot = dot(mapped_n, geom_n);
        let n_para = geom_n * max(n_dot, 0.0001);
        let n_tan = mapped_n - geom_n * n_dot;
        normal = normalize(n_para + n_tan * n_strength);
}
}
}
        out.normal = vec4(normal * 0.5 + vec3(0.5), 1.0);
    } else {
        out.normal = vec4(in.world_normal * 0.5 + vec3(0.5), 1.0);
    }

@if(MOTION_VECTOR_PREPASS) {
    let prev_world_pos = select(
        in.world_position,
        in.previous_world_position,
        pbr_ext.motion_and_extra.x > 0.5,
    );
    out.motion_vector = pbr_prepass_functions::calculate_motion_vector(
        in.world_position,
        prev_world_pos
    );
}

    return out;
}
@else
@fragment
fn fragment(in: prepass_io::VertexOutput) {
    discard_clipped_pbr(in.world_position.xyz);
    prepass_alpha_discard_pbr_ext(in);
}
