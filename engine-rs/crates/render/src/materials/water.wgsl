import bevy_pbr::render::{
    pbr_types,
    pbr_functions::alpha_discard,
    pbr_fragment::pbr_input_from_standard_material,
};
import bevy_pbr::decal::clustered::apply_decals;

@if(PREPASS_PIPELINE)
import bevy_pbr::prepass::io::{VertexOutput, FragmentOutput};
@if(PREPASS_PIPELINE)
import bevy_pbr::deferred::functions::deferred_output;
@else
import bevy_pbr::render::{
    forward_io::{Vertex, VertexOutput, FragmentOutput, decompress_vertex},
    mesh_functions,
    skinning,
    view_transformations::position_world_to_clip,
    pbr_functions::{apply_pbr_lighting, main_pass_post_lighting_processing},
    pbr_types::STANDARD_MATERIAL_FLAGS_UNLIT_BIT,
};

struct WaterExtensionUniform {
    // x: time_sec * anim_speed, y: foam_width, z: depth_alpha_factor, w: max_transparent_depth
    time_and_foam: vec4<f32>,
    // x: flow_dir.x, y: flow_dir.y, z: main_dir_ratio, w: wave_amplitude
    flow_and_wave: vec4<f32>,
    // xy: flow_uv_scale, zw: flow_uv_offset
    flow_uv: vec4<f32>,
    // x: water_kind_id (0=Ocean,1=Lake,2=Pool,3=River), y: wave_kind_id (0=Gerstner,1=Fft),
    // z: map_mode (0=None, 1=FlowMap, 2=ShallowWaterSim), w: adaptive_bloom
    mode_flags: vec4<f32>,
    // rgb: linear refraction_color, w: ssr_thickness
    refraction_color: vec4<f32>,
    // rgb: linear scatter_color, w: wireframe (0/1)
    scatter_color: vec4<f32>,
    // x: crest_foam_strength, y: bankside_foam_strength, z: waveshape_id (0=Gerstner,1=Fft,2=NormalMap), w: flags
    surface_params: vec4<f32>,
    // xyz: wave_strength, w: water_type_id (0=Ocean,1=River,2=Stream,3=Pool)
    wave_strength: vec4<f32>,
    // xy: normal_uv_scale, zw: normal_uv_offset
    normal_uv: vec4<f32>,
    // x: has_normal_tex (0/1), y: normal_strength, z: effective_opacity, w: is_night (0/1)
    optical_params: vec4<f32>,
    // xyz: active scene sun direction, w: shallow_water heatmap_max_speed (>0 enables velocity heatmap)
    sun_dir_and_heatmap: vec4<f32>,
    // rgb: linear heatmap_start_color, w: twilight_warmth (0..1)
    heatmap_start_color: vec4<f32>,
    // rgb: linear heatmap_end_color, w: reserved
    heatmap_end_color: vec4<f32>,
    // rgb: linear reflection_color, w: ssr_enabled (0/1)
    reflection_params: vec4<f32>,
    // rgb: linear reflectance_color (F0 tint), w: f0_coeff (0..1)
    specular_params: vec4<f32>,
    // x: specular_intensity (0..1), y: compute_irradiance_frag (0/1), z: bankside_foam_thickness_m, w: has_metric_edge (0/1)
    optical_ext: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(100) var<uniform> water_ext: WaterExtensionUniform;
@group(constants::MATERIAL_BIND_GROUP) @binding(101) var water_flow_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(102) var water_flow_sampler: sampler;
@group(constants::MATERIAL_BIND_GROUP) @binding(103) var water_normal_texture: texture_2d<f32>;
@group(constants::MATERIAL_BIND_GROUP) @binding(104) var water_normal_sampler: sampler;

fn rot2d(v: vec2<f32>, c: f32, s: f32) -> vec2<f32> {
    return vec2<f32>(v.x * c - v.y * s, v.x * s + v.y * c);
}

fn water_hash21(p: vec2<f32>) -> f32 {
    let q = fract(p * vec2<f32>(123.34, 456.21));
    let r = q + dot(q, q + 45.32);
    return fract(r.x * r.y);
}

fn water_noise2(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let a = water_hash21(i);
    let b = water_hash21(i + vec2<f32>(1.0, 0.0));
    let c = water_hash21(i + vec2<f32>(0.0, 1.0));
    let d = water_hash21(i + vec2<f32>(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn water_fbm2(p_in: vec2<f32>) -> f32 {
    var p = p_in;
    var sum = 0.0;
    var amp = 0.5;
    let rot = mat2x2<f32>(0.80, -0.60, 0.60, 0.80);
    for (var i = 0; i < 3; i = i + 1) {
        sum += amp * water_noise2(p);
        p = rot * p * 2.07 + vec2<f32>(17.3, 9.2);
        amp *= 0.5;
    }
    return sum;
}

// Sharp multi-scale cellular lace foam noise matching live ShanHaiBi ocean whitecaps.
fn water_foam_lace(p_in: vec2<f32>, flow: vec2<f32>, t: f32) -> f32 {
    let n1 = water_noise2(p_in * 0.55 - flow * t * 0.18);
    let n2 = water_noise2(rot2d(p_in * 1.45, 0.8, 0.6) - flow * t * 0.28 + vec2<f32>(n1 * 1.2, -n1 * 0.9));
    let n3 = water_noise2(p_in * 3.4 + vec2<f32>(t * 0.14, -t * 0.11));
    let web = n1 * 0.42 + n2 * 0.38 + n3 * 0.20;
    return clamp(web, 0.0, 1.0);
}

fn water_caustic(uv_xz: vec2<f32>, t: f32) -> f32 {
    let p1 = uv_xz * 1.35 + vec2<f32>(t * 0.22, -t * 0.17);
    let p2 = mat2x2<f32>(0.80, -0.60, 0.60, 0.80) * uv_xz * 1.85 + vec2<f32>(-t * 0.19, t * 0.26);
    let c1 = abs(sin(p1.x + cos(p1.y * 1.3 + t * 0.7)) + cos(p1.y - sin(p1.x * 1.1 - t * 0.5)));
    let c2 = abs(sin(p2.x - cos(p2.y * 1.2 - t * 0.6)) + cos(p2.y + sin(p2.x * 1.4 + t * 0.8)));
    let web = min(c1, c2) * 0.5;
    return pow(clamp(1.0 - web, 0.0, 1.0), 4.5);
}

// 6-wave directional Gerstner or 8-octave Phillips/JONSWAP spectral displacement for vertex pass.
fn evaluate_wave_surface(xz: vec2<f32>, t: f32) -> vec4<f32> {
    let amp = max(water_ext.flow_and_wave.w, 0.0);
    if amp <= 0.0001 {
        return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }

    let flow = normalize(water_ext.flow_and_wave.xy + vec2<f32>(0.0001, 0.0));
    let ortho = vec2<f32>(-flow.y, flow.x);
    let is_fft = water_ext.mode_flags.y > 0.5 || (water_ext.surface_params.z >= 0.5 && water_ext.surface_params.z < 1.5);
    let main_ratio = clamp(water_ext.flow_and_wave.z, 0.0, 1.0);
    let wt = water_ext.wave_strength.w;
    let freq_scale = select(1.0, select(1.45, select(2.15, 2.6, wt > 2.5), wt > 1.5), wt > 0.5);

    var disp = vec3<f32>(0.0);
    var d_dx = vec3<f32>(1.0, 0.0, 0.0);
    var d_dz = vec3<f32>(0.0, 0.0, 1.0);

    if !is_fft {
        let dirs = array<vec2<f32>, 6>(
            flow,
            normalize(mix(ortho, flow, 0.45 + 0.45 * main_ratio)),
            normalize(flow * 0.82 - ortho * 0.57),
            normalize(flow * 0.54 + ortho * 0.84),
            normalize(-flow * 0.28 + ortho * 0.96),
            normalize(flow * 0.93 + ortho * 0.36),
        );
        let freqs = array<f32, 6>(0.095, 0.165, 0.29, 0.51, 0.88, 1.48);
        let amps = array<f32, 6>(0.34, 0.24, 0.17, 0.12, 0.08, 0.05);
        let steepness = array<f32, 6>(0.48, 0.42, 0.36, 0.30, 0.24, 0.18);

        for (var i = 0; i < 6; i = i + 1) {
            let d = dirs[i];
            let k = freqs[i] * freq_scale;
            let a = amp * amps[i];
            let q = steepness[i] / max(k * a * 6.0, 1.0);
            let omega = sqrt(9.81 * k);
            let phase = dot(d, xz) * k - t * omega;
            let s = sin(phase);
            let c = cos(phase);

            disp.x += q * a * d.x * c;
            disp.z += q * a * d.y * c;
            disp.y += a * s;

            let wa = k * a;
            d_dx += vec3<f32>(-q * d.x * d.x * wa * s, d.x * wa * c, -q * d.x * d.y * wa * s);
            d_dz += vec3<f32>(-q * d.x * d.y * wa * s, d.y * wa * c, -q * d.y * d.y * wa * s);
        }
    } else {
        // 8-octave golden-angle directional Phillips/JONSWAP ocean spectrum.
        let dirs = array<vec2<f32>, 8>(
            flow,
            normalize(mix(ortho, flow, 0.62 + 0.30 * main_ratio)),
            normalize(flow * 0.78 - ortho * 0.62),
            normalize(flow * 0.41 + ortho * 0.91),
            normalize(-flow * 0.36 + ortho * 0.93),
            normalize(flow * 0.92 - ortho * 0.39),
            normalize(-flow * 0.71 - ortho * 0.70),
            normalize(flow * 0.64 + ortho * 0.77),
        );
        let freqs = array<f32, 8>(0.072, 0.118, 0.185, 0.295, 0.465, 0.735, 1.18, 1.88);
        let amps = array<f32, 8>(0.28, 0.21, 0.16, 0.12, 0.09, 0.065, 0.045, 0.03);

        for (var i = 0; i < 8; i = i + 1) {
            let d = dirs[i];
            let k = freqs[i] * freq_scale;
            let a = amp * amps[i];
            let omega = sqrt(9.81 * k) * 0.92;
            let phase = dot(d, xz) * k - t * omega + f32(i) * 2.39996;
            let s = sin(phase);
            let c = cos(phase);

            disp.y += a * s;
            disp.x += 0.26 * a * d.x * c;
            disp.z += 0.26 * a * d.y * c;

            d_dx.y += a * k * d.x * c;
            d_dz.y += a * k * d.y * c;
        }
    }

    let n = normalize(cross(d_dz, d_dx));
    return vec4<f32>(disp, n.x);
}

fn evaluate_wave_normal(xz: vec2<f32>, t: f32) -> vec3<f32> {
    let eps = 0.25;
    let h0 = evaluate_wave_surface(xz, t).y;
    let hx = evaluate_wave_surface(xz + vec2<f32>(eps, 0.0), t).y;
    let hz = evaluate_wave_surface(xz + vec2<f32>(0.0, eps), t).y;
    return normalize(vec3<f32>(h0 - hx, eps, h0 - hz));
}

// Analytical multi-scale fragment wave synthesis (Gerstner trochoidal swells + FFT Phillips spectrum + capillary chop).
// Returns vec4(slope_x, slope_z, crest_signal, wave_height_norm).
fn evaluate_procedural_water_waves(
    wp: vec2<f32>,
    flow: vec2<f32>,
    t: f32,
    aa_fade: f32,
    is_fft: bool,
    water_type_id: f32,
    ws: vec3<f32>,
) -> vec4<f32> {
    let ortho = vec2<f32>(-flow.y, flow.x);
    let main_ratio = clamp(water_ext.flow_and_wave.z, 0.0, 1.0);
    let horiz_ws = max(0.5 * (ws.x + ws.z), 0.05);
    let vert_ws = max(ws.y, 0.0);

    // Per-waterType physical dispersion tuning matching live ShanHaiBi v4.7.14:
    // 0=Ocean (broad swells + sharp chop), 1=River (directional current), 2=Stream (fine quick ripples), 3=Pool (calm crisp ripples).
    let is_river_wt = abs(water_type_id - 1.0) < 0.5;
    let is_stream_wt = abs(water_type_id - 2.0) < 0.5;
    let is_pool_wt = water_type_id > 2.5;

    let scale_k = select(1.0, select(1.45, select(2.35, 2.20, is_pool_wt), is_stream_wt), water_type_id > 0.5);
    let slope_gain = select(0.36, select(0.34, select(0.28, 0.14, is_pool_wt), is_stream_wt), water_type_id > 0.5);
    let speed_gain = select(1.05, select(1.42, select(1.68, 0.72, is_pool_wt), is_stream_wt), water_type_id > 0.5);

    var slope = vec2<f32>(0.0);
    var crest_accum = 0.0;
    var height_accum = 0.0;

    // Gentle low-frequency warp breaks directional swells into natural short-crested sea state.
    let warp_n = water_noise2(wp * 0.055 * scale_k - flow * t * 0.06);
    let warp_v = vec2<f32>(warp_n - 0.5, water_noise2(wp * 0.055 * scale_k + vec2<f32>(19.7, -11.3) - flow * t * 0.05) - 0.5) * 3.4 / max(scale_k, 0.5);
    let p_swell = wp + warp_v * select(1.0, 0.45, is_river_wt || is_stream_wt);

    if !is_fft {
        // 6-wave directional Gerstner trochoidal swells with crisp ridges and broad troughs.
        let dirs = array<vec2<f32>, 6>(
            flow,
            normalize(mix(ortho, flow, 0.58 + 0.32 * main_ratio)),
            normalize(flow * 0.84 - ortho * 0.54),
            normalize(flow * 0.52 + ortho * 0.85),
            normalize(-flow * 0.24 + ortho * 0.97),
            normalize(flow * 0.94 + ortho * 0.34),
        );
        let ks = array<f32, 6>(0.18, 0.31, 0.54, 0.92, 1.55, 2.65);
        let weights = array<f32, 6>(0.30, 0.24, 0.19, 0.14, 0.085, 0.055);

        for (var i = 0; i < 6; i = i + 1) {
            let d = dirs[i];
            let k = ks[i] * scale_k / max(horiz_ws, 0.25);
            let w_amp = weights[i] * vert_ws;
            let omega = sqrt(9.81 * k) * speed_gain;
            let phase = dot(d, p_swell) * k - t * omega + f32(i) * 1.91;
            let s = sin(phase);
            let c = cos(phase);
            let sharp_s = 0.5 + 0.5 * s;
            let ridge = pow(sharp_s, 1.75);
            let d_ridge = 1.75 * pow(max(sharp_s, 0.001), 0.75) * 0.5 * c;
            let octave_aa = mix(1.0, aa_fade, clamp(f32(i) * 0.20, 0.0, 1.0));

            slope += d * (d_ridge * w_amp * 2.0 * octave_aa);
            height_accum += (ridge - 0.36) * w_amp;
            crest_accum += pow(sharp_s, 3.4) * weights[i] * (0.65 + 0.35 * vert_ws);
        }
    } else {
        // 8-octave golden-angle Phillips/JONSWAP non-repeating directional ocean spectrum.
        let dirs = array<vec2<f32>, 8>(
            flow,
            normalize(mix(ortho, flow, 0.65 + 0.25 * main_ratio)),
            normalize(flow * 0.77 - ortho * 0.64),
            normalize(flow * 0.38 + ortho * 0.92),
            normalize(-flow * 0.34 + ortho * 0.94),
            normalize(flow * 0.91 - ortho * 0.41),
            normalize(-flow * 0.68 - ortho * 0.73),
            normalize(flow * 0.62 + ortho * 0.78),
        );
        let ks = array<f32, 8>(0.14, 0.23, 0.37, 0.60, 0.96, 1.54, 2.48, 4.05);
        let weights = array<f32, 8>(0.24, 0.19, 0.16, 0.13, 0.10, 0.075, 0.055, 0.042);

        for (var i = 0; i < 8; i = i + 1) {
            let d = dirs[i];
            let k = ks[i] * scale_k;
            let w_amp = weights[i] * 1.02;
            let omega = sqrt(9.81 * k) * speed_gain * 0.92;
            let phase = dot(d, p_swell) * k - t * omega + f32(i) * 2.39996;
            let s = sin(phase);
            let c = cos(phase);
            let sharp_s = 0.5 + 0.5 * s;
            let ridge = pow(sharp_s, 1.6);
            let d_ridge = 1.6 * pow(max(sharp_s, 0.001), 0.6) * 0.5 * c;
            let octave_aa = mix(1.0, aa_fade, clamp(f32(i) * 0.15, 0.0, 1.0));

            slope += d * (d_ridge * w_amp * 2.2 * octave_aa);
            height_accum += (ridge - 0.38) * w_amp;
            crest_accum += pow(sharp_s, 3.2) * weights[i];
        }
    }

    // High-frequency anisotropic wind capillary harmonics (no coarse circular noise domes).
    let cap_dirs = array<vec2<f32>, 4>(
        normalize(flow * 0.96 + ortho * 0.28),
        normalize(flow * 0.74 - ortho * 0.67),
        normalize(flow * 0.31 + ortho * 0.95),
        normalize(-flow * 0.52 + ortho * 0.85),
    );
    let cap_ks = array<f32, 4>(3.4, 5.6, 8.9, 13.8);
    let cap_ws = array<f32, 4>(0.11, 0.08, 0.055, 0.038);
    var cap_slope = vec2<f32>(0.0);
    let p_cap = wp + warp_v * 0.35;
    for (var j = 0; j < 4; j = j + 1) {
        let cd = cap_dirs[j];
        let ck = cap_ks[j] * scale_k;
        let c_phase = dot(cd, p_cap) * ck - t * (2.6 + f32(j) * 0.95) * speed_gain + f32(j) * 2.13;
        let c_fade = pow(aa_fade, 1.0 + f32(j) * 0.45);
        cap_slope += cd * (cos(c_phase) * cap_ws[j] * c_fade);
    }
    let cap_slope_world = cap_slope * clamp(vert_ws, 0.25, 1.8);

    let total_slope = (slope * 0.85 + cap_slope_world * 0.62) * slope_gain;
    let crest_breakup = water_fbm2(wp * 0.42 * scale_k - flow * t * 0.16);
    let crest_signal = clamp(crest_accum * 1.48 + (crest_breakup - 0.52) * 0.45, 0.0, 1.5);
    return vec4<f32>(total_slope.x, total_slope.y, crest_signal, height_accum);
}

@if(!PREPASS_PIPELINE)
@vertex
fn vertex(vertex_no_morph: Vertex) -> VertexOutput {
    var out: VertexOutput;
    let vertex = decompress_vertex(vertex_no_morph, vertex_no_morph.instance_index);
    let mesh_world_from_local = mesh_functions::get_world_from_local(vertex_no_morph.instance_index);

@if(SKINNED)
    var world_from_local = skinning::skin_model(
        vertex.joint_indices,
        vertex.joint_weights,
        vertex_no_morph.instance_index
    );
@else
    var world_from_local = mesh_world_from_local;

@if(VERTEX_POSITIONS)
    var world_pos = mesh_functions::mesh_position_local_to_world(world_from_local, vec4<f32>(vertex.position, 1.0));
@else
    var world_pos = vec4<f32>(0.0, 0.0, 0.0, 1.0);

    let t = water_ext.time_and_foam.x;
    let amp = max(water_ext.flow_and_wave.w, 0.0);
    let orig_xz = world_pos.xz;
    let ws = max(water_ext.wave_strength.xyz, vec3<f32>(0.0));
    let vdisp = water_ext.surface_params.w >= 1.5;
    let map_mode = water_ext.mode_flags.z;
    // Strict 1:1 ShanHaiBi parity: 3D vertex displacement activates ONLY when `使用顶点位移` is ON.
    if vdisp && amp > 0.0001 {
        let raw_wave = evaluate_wave_surface(orig_xz, t);
        let wave = vec4<f32>(raw_wave.xyz * ws, raw_wave.w);
        world_pos.y += wave.y;
        world_pos.x += wave.x;
        world_pos.z += wave.z;
    } else if map_mode < 1.5 {
        world_pos.y += 0.012;
    }

    out.world_position = world_pos;
    out.position = position_world_to_clip(out.world_position.xyz);

@if(VERTEX_NORMALS && SKINNED)
    out.world_normal = skinning::skin_normals(world_from_local, vertex.normal);
@elif(VERTEX_NORMALS)
    out.world_normal = mesh_functions::mesh_normal_local_to_world(
        vertex.normal,
        vertex_no_morph.instance_index
    );
@else
    out.world_normal = vec3<f32>(0.0, 1.0, 0.0);

    if vdisp && amp > 0.0001 {
        let wave_n = evaluate_wave_normal(orig_xz, t);
        out.world_normal = normalize(mix(normalize(out.world_normal), wave_n, 0.72));
    }

@if(VERTEX_UVS_A)
    out.uv = vertex.uv;
@if(VERTEX_UVS_B)
    out.uv_b = vertex.uv_b;

@if(VERTEX_TANGENTS)
    out.world_tangent = mesh_functions::mesh_tangent_local_to_world(
        world_from_local,
        vertex.tangent,
        vertex_no_morph.instance_index
    );

@if(VERTEX_COLORS)
    out.color = vertex.color;

@if(VERTEX_OUTPUT_INSTANCE_INDEX)
    out.instance_index = vertex_no_morph.instance_index;

@if(VISIBILITY_RANGE_DITHER)
    out.visibility_range_dither = mesh_functions::get_visibility_range_dither_level(
        vertex_no_morph.instance_index, mesh_world_from_local[3]);

    return out;
}

@fragment
fn fragment(
    in: VertexOutput,
    @builtin(front_facing) is_front: bool,
) -> FragmentOutput {
    let t = water_ext.time_and_foam.x;
    let flow = normalize(water_ext.flow_and_wave.xy + vec2<f32>(0.0001, 0.0));
    let ortho = vec2<f32>(-flow.y, flow.x);
    let main_ratio = clamp(water_ext.flow_and_wave.z, 0.0, 1.0);
    let map_mode = water_ext.mode_flags.z;

@if(VERTEX_UVS_A)
    let mesh_uv = in.uv;
@else
    let mesh_uv = fract(in.world_position.xz * 0.08);

@if(VERTEX_UVS_B && !PREPASS_PIPELINE)
    let metric_uv = in.uv_b;
@else
    let metric_uv = vec2<f32>(999.0, 0.0);

    // Top-level uniform-control-flow texture fetches for WebGPU + WebGL2 safety.
    let base_uv = mesh_uv * water_ext.flow_uv.xy + water_ext.flow_uv.zw;
    let flow_sample_raw = textureSampleLevel(water_flow_texture, water_flow_sampler, base_uv, 0.0);
    let sim_tex = textureSampleLevel(water_flow_texture, water_flow_sampler, clamp(base_uv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);

    // Dual half-cycle phase advection for seamless FlowMap looping when `use-flowmap` is ON.
    let fm_vec = (flow_sample_raw.rg * 2.0 - 1.0) * 0.35;
    let fm_phase0 = fract(t * 0.24);
    let fm_phase1 = fract(t * 0.24 + 0.5);
    let fm_blend = abs(2.0 * fm_phase0 - 1.0);

    let normal_base_uv = mesh_uv * water_ext.normal_uv.xy + water_ext.normal_uv.zw;
    let use_flowmap = map_mode > 0.5 && map_mode < 1.5;
    let normal_uv_a = select(
        rot2d(normal_base_uv * 0.52, 0.951, 0.309) - (flow * 0.38 + ortho * 0.62) * t * 0.022,
        normal_base_uv - fm_vec * fm_phase0,
        use_flowmap,
    );
    let normal_uv_b = select(
        normal_base_uv - flow * t * 0.038,
        normal_base_uv - fm_vec * fm_phase1,
        use_flowmap,
    );
    let normal_uv_c = rot2d(normal_base_uv * 1.88, 0.899, -0.438) - (flow * main_ratio - ortho * (1.0 - main_ratio) * 0.72) * t * 0.028;
    let n_tex_a = textureSample(water_normal_texture, water_normal_sampler, normal_uv_a);
    let n_tex_b = textureSample(water_normal_texture, water_normal_sampler, normal_uv_b);
    let n_tex_c = textureSample(water_normal_texture, water_normal_sampler, normal_uv_c);

    var pbr_input = pbr_input_from_standard_material(in, is_front);
    let V = normalize(pbr_input.V);

    // Screen-space derivative anti-aliasing for crisp distant ripples & specular glints without moire.
    let wp = in.world_position.xz;
    let wp_fw = max(fwidth(wp * 0.5), vec2<f32>(0.001));
    let aa_fade = clamp(1.0 - length(wp_fw) * 0.16, 0.14, 1.0);
    let view_grazing = clamp(abs(V.y) * 2.4, 0.22, 1.0);

    // Water body classification & surface parameters.
    let water_kind_id = water_ext.mode_flags.x;
    let water_type_id = water_ext.wave_strength.w;
    let waveshape_id = water_ext.surface_params.z;
    let is_fft = water_ext.mode_flags.y > 0.5 || (waveshape_id >= 0.5 && waveshape_id < 1.5);
    let is_normal_map_water = waveshape_id >= 1.5;
    let is_ocean = water_kind_id < 0.5;
    let is_pool = (water_kind_id >= 1.5 && water_kind_id < 2.5) || water_type_id > 2.5;
    let is_stream = abs(water_type_id - 2.0) < 0.5;
    let is_ribbon_river = water_kind_id >= 2.5;
    let is_river = is_ribbon_river || abs(water_type_id - 1.0) < 0.5;
    let ws = max(water_ext.wave_strength.xyz, vec3<f32>(0.0));

    var ripple_n = vec3<f32>(0.0, 1.0, 0.0);
    var crest_signal = 0.0;
    var wave_h_norm = 0.0;

    if water_ext.optical_params.x > 0.5 {
        // NormalMap mode: animated flowing normal texture (or dual-phase FlowMap advected normals).
        let n_strength = clamp(water_ext.optical_params.y, 0.0, 4.0);
        let slope_a = n_tex_a.xy * 2.0 - 1.0;
        let slope_b = n_tex_b.xy * 2.0 - 1.0;
        let slope_c = n_tex_c.xy * 2.0 - 1.0;
        let combined_slope = select(
            (slope_a * 0.40 + slope_b * 0.46 + slope_c * 0.24 * aa_fade),
            mix(slope_a, slope_b, fm_blend) * 0.85 + slope_c * 0.18 * aa_fade,
            use_flowmap,
        ) * n_strength * mix(0.45, 0.82, aa_fade * view_grazing);
        ripple_n = normalize(vec3<f32>(combined_slope.x, 1.0, combined_slope.y));
        crest_signal = clamp((slope_a.x + slope_b.y) * 0.5 + 0.35, 0.0, 1.2);
    } else {
        // Procedural multi-scale Gerstner / FFT wave swells + capillary wind chop.
        let wave_eval = evaluate_procedural_water_waves(
            wp,
            flow,
            t,
            aa_fade * view_grazing,
            is_fft,
            water_type_id,
            ws,
        );
        ripple_n = normalize(vec3<f32>(-wave_eval.x, 1.0, -wave_eval.y));
        crest_signal = wave_eval.z;
        wave_h_norm = wave_eval.w;
    }

    let base_n = normalize(pbr_input.N);
    if abs(base_n.y) > 0.85 {
        pbr_input.N = normalize(mix(base_n, ripple_n * sign(base_n.y), 0.86));
    } else {
        pbr_input.N = normalize(base_n + vec3<f32>(ripple_n.x, 0.0, ripple_n.z) * 0.78);
    }

    let ndotv = clamp(dot(pbr_input.N, V), 0.001, 1.0);
    let f0_coeff = clamp(water_ext.specular_params.w, 0.0, 1.0);
    let f0_base = mix(0.015, 0.048, f0_coeff);
    let fresnel_raw = f0_base + (1.0 - f0_base) * pow(1.0 - ndotv, 4.4);
    let fresnel = clamp(fresnel_raw * mix(0.18, 1.0, f0_coeff), 0.015, 0.94);

    let max_depth = max(water_ext.time_and_foam.w, 0.2);
    let depth_alpha = clamp(water_ext.time_and_foam.z, 0.0, 1.0);
    let crest_foam_strength = clamp(water_ext.surface_params.x, 0.0, 2.0);
    let bankside_foam_strength = clamp(water_ext.surface_params.y, 0.0, 2.0);
    let surface_flags = water_ext.surface_params.w;
    let foam_on = (surface_flags % 2.0) >= 0.5;
    let bank_thickness_m = max(water_ext.optical_ext.z, 0.05);
    let has_metric_edge = water_ext.optical_ext.w > 0.5;
    let edge_dist_m = select(999.0, max(metric_uv.x, 0.0), has_metric_edge);

    var depth_norm = 0.65;
    var foam_factor = 0.0;
    var shallow_wet_alpha = 1.0;
    var caustic_boost = 0.0;
    var shallow_border_alpha = 0.0;

    if map_mode > 1.5 {
        // ShallowWater packed Rgba8Unorm: R=height, G=vel_x, B=vel_z, A=foam.
        let raw_h = sim_tex.r * max_depth;
        depth_norm = 1.0 - exp(-raw_h / max(max_depth * 0.14, 0.30));
        shallow_wet_alpha = smoothstep(0.004, 0.042, raw_h);
        let edge_u = min(mesh_uv.x, 1.0 - mesh_uv.x);
        let edge_v = min(mesh_uv.y, 1.0 - mesh_uv.y);
        shallow_border_alpha = select(0.0, 0.18, min(edge_u, edge_v) < 0.006);
        let vel = (sim_tex.gb * 2.0 - 1.0) * 0.55;
        pbr_input.N = normalize(vec3<f32>(pbr_input.N.x - vel.x, 1.0, pbr_input.N.z - vel.y));
        let lace = water_foam_lace(wp * 0.85, flow, t);
        let foam_mask_lace = smoothstep(0.32, 0.78, lace);
        foam_factor = clamp(sim_tex.a * (0.24 + 0.58 * foam_mask_lace), 0.0, 0.56) * bankside_foam_strength;
        caustic_boost = water_caustic(wp * 0.55, t) * 0.20 * shallow_wet_alpha * (1.0 - depth_norm * 0.45);
    } else {
        // Physical Beer-Lambert optical path depth: shallow clear margins transitioning to deep center.
        let edge_depth_factor = select(
            1.0,
            smoothstep(0.0, max(bank_thickness_m * 3.5, 2.5), edge_dist_m),
            has_metric_edge && !is_ocean,
        );
        let base_body_depth = select(
            select(14.0, 4.5, is_pool),
            select(24.0, 9.0, is_river || is_stream),
            is_ocean || is_river || is_stream,
        );
        let optical_depth = mix(1.4, base_body_depth, edge_depth_factor) / max(ndotv, 0.22);
        depth_norm = clamp(1.0 - exp(-optical_depth / max_depth), 0.0, 1.0);

        let lace = water_foam_lace(wp * 0.92, flow, t);
        let fine_speck = water_noise2(wp * 3.45 - flow * t * 0.55);

        // 1. Delicate lacy wave-crest whitecaps (crisp on open Ocean, restrained on calm River/Lake, off on Pool/Stream/NormalMap).
        if !is_normal_map_water && !is_pool && !is_stream && crest_foam_strength > 0.001 {
            let whitecap_raw = crest_signal + (lace - 0.58) * 0.42 + (fine_speck - 0.52) * 0.22;
            let wc_lo = select(1.04, 0.96, is_ocean);
            let wc_hi = select(1.38, 1.28, is_ocean);
            let wc_gain = select(0.24, 0.58, is_ocean);
            let whitecap_patch = smoothstep(wc_lo, wc_hi, whitecap_raw) * smoothstep(0.40, 0.78, fine_speck);
            foam_factor = max(foam_factor, whitecap_patch * wc_gain * crest_foam_strength * mix(0.45, 1.0, aa_fade));
        }

        // 2. Metric shoreline & riverbank foam controlled by `bankside-foam-strength` & `bankside-foam-thickness`.
        // Recessed slightly inward from the feathered shallow edge and broken into sparse wispy lapping flecks
        // so Lake/River boundaries blend naturally without a continuous chalky white outline.
        if !is_pool && !is_stream && !is_ocean && bankside_foam_strength > 0.001 {
            let flow_coord = dot(wp, flow);
            let shore_wash = sin(edge_dist_m * 2.4 - t * 2.2 + lace * 4.2) * 0.22;
            let eff_width = max(bank_thickness_m, 0.15);
            let wisp_noise = lace * 0.56 + fine_speck * 0.44;
            if has_metric_edge && edge_dist_m < eff_width * 1.45 {
                let inner_clear = smoothstep(eff_width * 0.08, eff_width * 0.30, edge_dist_m);
                let outer_falloff = smoothstep(eff_width * (0.92 + shore_wash * 0.35), eff_width * 0.24, edge_dist_m);
                let bank_band = inner_clear * outer_falloff;
                let bank_foam = bank_band * smoothstep(0.56, 0.86, wisp_noise);
                foam_factor = max(foam_factor, bank_foam * 0.22 * bankside_foam_strength);
            } else if is_ribbon_river {
                let bank_u = min(mesh_uv.x, 1.0 - mesh_uv.x);
                let inner_clear = smoothstep(0.015, 0.055, bank_u);
                let outer_falloff = smoothstep(0.14 + lace * 0.04, 0.045, bank_u);
                let bank_band = inner_clear * outer_falloff * smoothstep(0.56, 0.86, wisp_noise);
                foam_factor = max(foam_factor, bank_band * 0.22 * bankside_foam_strength);
            }
            if is_river {
                let cross_coord = dot(wp, ortho);
                let streak = smoothstep(0.80, 0.96, water_fbm2(vec2<f32>(cross_coord * 0.85, flow_coord * 0.08 - t * 0.85)));
                foam_factor = max(foam_factor, streak * 0.09 * min(eff_width, 2.0) * bankside_foam_strength);
            }
        }

        // 3. Underwater caustics for Pool & clear shallow margins.
        if is_pool && !is_normal_map_water {
            caustic_boost = water_caustic(wp * 0.68, t * 0.85) * 0.16 * (1.0 - depth_norm * 0.35);
        }
    }
    if !foam_on {
        foam_factor = 0.0;
    }

    // Active sun direction & atmospheric twilight state.
    let raw_sun = water_ext.sun_dir_and_heatmap.xyz;
    let active_sun_dir = select(
        vec3<f32>(0.35, 0.78, 0.52),
        normalize(raw_sun),
        dot(raw_sun, raw_sun) > 0.05,
    );
    let is_night = water_ext.optical_params.w > 0.5;
    let twilight = clamp(water_ext.heatmap_start_color.w, 0.0, 1.0);
    let ssr_enabled = water_ext.reflection_params.w > 0.5;
    let refl_tint = water_ext.reflection_params.rgb;
    let f0_tint = water_ext.specular_params.rgb;
    let spec_intensity = clamp(water_ext.optical_ext.x, 0.0, 2.0);
    let irr_frag = water_ext.optical_ext.y > 0.5;

    // Deep Beer-Lambert absorption + directional wave facet shading + wave-crest subsurface scattering.
    let shallow_col = water_ext.refraction_color.rgb;
    let deep_col = water_ext.scatter_color.rgb * select(0.42, 0.72, is_pool);
    var water_body_col = mix(shallow_col * select(0.76, 1.05, is_pool), deep_col, depth_norm);
    water_body_col += vec3<f32>(0.22, 0.74, 0.88) * caustic_boost;

    // Backlit subsurface scattering glow on wave crests (turquoise translucency).
    let sss_view = pow(max(dot(V, normalize(-active_sun_dir + pbr_input.N * 0.42)), 0.0), 3.0);
    let sss_crest = clamp(wave_h_norm * 2.2 + 0.25, 0.0, 1.0) * select(1.0, 0.18, is_night);
    water_body_col += shallow_col * (0.28 * sss_view * sss_crest);

    // Optional ShallowWater multi-stop velocity heatmap (`heatmap-enabled`).
    if map_mode > 1.5 && water_ext.sun_dir_and_heatmap.w > 0.001 {
        let speed_mps = length((sim_tex.gb * 2.0 - 1.0) * 2.5);
        let speed_t = clamp(speed_mps / max(water_ext.sun_dir_and_heatmap.w, 0.05), 0.0, 1.0);
        let mid_col = mix(
            vec3<f32>(0.04, 0.78, 0.58),
            (water_ext.heatmap_start_color.rgb + water_ext.heatmap_end_color.rgb) * 0.5,
            0.35,
        );
        let hm_col = select(
            mix(water_ext.heatmap_start_color.rgb, mid_col, speed_t * 2.0),
            mix(mid_col, water_ext.heatmap_end_color.rgb, (speed_t - 0.5) * 2.0),
            speed_t >= 0.5,
        );
        water_body_col = mix(water_body_col, hm_col, 0.85 * shallow_wet_alpha);
    }

    // Directional wave-slope shading for crisp wave relief across ocean & river facets.
    let ndotl = max(dot(pbr_input.N, active_sun_dir), 0.0);
    let facet = clamp(0.76 + 0.36 * ndotl, 0.62, 1.18);
    water_body_col *= facet * select(1.0, 0.38, is_night);

    // Physically-based sky-dome & grazing horizon reflection (matches live ShanHaiBi ocean look).
    let refl_dir = reflect(-V, pbr_input.N);
    let elev = clamp(refl_dir.y, 0.0, 1.0);
    var sky_refl = vec3<f32>(0.0);
    if is_night {
        sky_refl = mix(
            vec3<f32>(0.032, 0.068, 0.135),
            vec3<f32>(0.006, 0.015, 0.038),
            smoothstep(0.0, 0.48, elev),
        );
    } else {
        let sky_horizon = mix(vec3<f32>(0.68, 0.78, 0.88), vec3<f32>(0.90, 0.58, 0.38), twilight * 0.65);
        let sky_mid = mix(vec3<f32>(0.22, 0.38, 0.56), vec3<f32>(0.36, 0.30, 0.45), twilight * 0.45);
        let sky_zenith = vec3<f32>(0.045, 0.125, 0.25);
        sky_refl = mix(
            sky_horizon,
            mix(sky_mid, sky_zenith, smoothstep(0.10, 0.58, elev)),
            smoothstep(0.0, 0.24, elev),
        );
    }
    if irr_frag {
        // `贴合法线贴图` (`compute-irradiance-fragment`): couple sky hemisphere irradiance tightly to wave normals.
        let norm_sky = mix(vec3<f32>(0.10, 0.20, 0.30), vec3<f32>(0.45, 0.62, 0.76), clamp(pbr_input.N.y * 0.5 + 0.5, 0.0, 1.0));
        sky_refl = mix(sky_refl, norm_sky, 0.28);
    }
    sky_refl *= refl_tint;
    let ssr_scale = select(0.45, 1.0, ssr_enabled);
    let refl_weight = clamp(fresnel * 0.92 * ssr_scale, 0.03, 0.90);
    let lit_water = mix(water_body_col, sky_refl, refl_weight);

    // Crisp dual-lobe solar specular sparkles & sun-path sheen (matching live ShanHaiBi sparkling facets).
    let half_vec = normalize(V + active_sun_dir);
    let ndoth = max(dot(pbr_input.N, half_vec), 0.0);
    let sun_tint = mix(vec3<f32>(1.0, 0.98, 0.94), vec3<f32>(1.0, 0.72, 0.44), twilight * 0.72) * f0_tint;
    let foam_mask = 1.0 - clamp(foam_factor * 1.15, 0.0, 1.0);
    let day_spec_gate = select(1.0, 0.18, is_night);
    let sparkle_glint = pow(ndoth, 720.0) * 1.15 * mix(0.35, 1.0, aa_fade);
    let broad_sheen = pow(ndoth, 96.0) * 0.14;
    let sun_spec = sun_tint * (sparkle_glint + broad_sheen) * spec_intensity * mix(0.2, 1.0, f0_coeff) * foam_mask * day_spec_gate;

    // Gentle grazing horizon atmospheric blend for vast Ocean planes (smoothly meets sky dome).
    let ocean_edge_haze = select(0.0, smoothstep(60.0, 2.0, edge_dist_m) * 0.75, is_ocean && has_metric_edge);
    let horizon_haze = select(0.0, max(smoothstep(0.085, 0.0, ndotv) * 0.76, ocean_edge_haze), is_ocean);
    let foam_col = mix(vec3<f32>(0.84, 0.91, 0.95), vec3<f32>(0.24, 0.32, 0.42), select(0.0, 0.78, is_night));
    let raw_rgb = mix(lit_water + sun_spec, foam_col, clamp(foam_factor, 0.0, 0.62));
    let final_rgb = mix(raw_rgb, sky_refl, horizon_haze);

    // Organic soft shallow-water edge feathering for Lake, River, and Pool boundaries (no hard cut or white rim).
    let shore_noise = water_noise2(wp * 1.35 - flow * t * 0.12);
    let shore_feather_m = select(0.55, 0.18, is_pool) * (0.82 + 0.36 * shore_noise);
    let shore_edge_alpha = select(
        1.0,
        smoothstep(0.0, shore_feather_m, edge_dist_m),
        has_metric_edge && !is_ocean,
    );

    let effective_opacity = clamp(water_ext.optical_params.z, 0.05, 1.0);
    var base_alpha = 0.95;
    if map_mode > 1.5 {
        let wet_alpha = shallow_wet_alpha * mix(0.76, 0.94, clamp(depth_norm * 0.8 + fresnel * 0.35 + foam_factor * 0.35, 0.0, 1.0));
        base_alpha = max(wet_alpha, shallow_border_alpha) * effective_opacity;
    } else if is_normal_map_water {
        let opacity_ratio = clamp(effective_opacity / 0.7471, 0.05, 1.0);
        base_alpha = mix(0.92, 0.99, fresnel) * opacity_ratio;
    } else if is_ocean {
        let ocean_edge_alpha = select(1.0, smoothstep(0.0, 14.0, edge_dist_m), has_metric_edge);
        base_alpha = mix(0.94, 0.995, clamp(depth_norm * 0.55 + fresnel * 0.45 + foam_factor * 0.35, 0.0, 1.0)) * effective_opacity * ocean_edge_alpha;
    } else if is_pool {
        base_alpha = mix(0.58, 0.90, clamp(depth_norm * 0.65 + fresnel * 0.52, 0.0, 1.0)) * effective_opacity * shore_edge_alpha;
    } else {
        base_alpha = mix(0.64, 0.96, clamp(depth_norm * 0.62 + fresnel * 0.38 + foam_factor * 0.25, 0.0, 1.0)) * effective_opacity * shore_edge_alpha;
    }

@if(VERTEX_COLORS)
    let vertex_alpha = clamp(in.color.a, 0.0, 1.0);
@else
    let vertex_alpha = 1.0;

    base_alpha *= vertex_alpha;
    pbr_input.material.base_color = vec4<f32>(final_rgb * 0.22, base_alpha);
    let water_radiance = (final_rgb * 0.84 + sun_spec * 0.25) * select(shore_edge_alpha, shallow_wet_alpha, map_mode > 1.5);
    pbr_input.material.emissive = vec4<f32>(
        (pbr_input.material.emissive.rgb + water_radiance) * vertex_alpha,
        pbr_input.material.emissive.a,
    );

    // Wireframe overlay rendered safely on both WebGPU and WebGL2 without PolygonMode::Line.
    if water_ext.scatter_color.w > 0.5 {
        let grid_uv = abs(fract(wp * 0.5 - 0.5) - 0.5) / wp_fw;
        let line = (1.0 - clamp(min(grid_uv.x, grid_uv.y), 0.0, 1.0)) * vertex_alpha;
        pbr_input.material.base_color = vec4<f32>(
            mix(pbr_input.material.base_color.rgb, vec3<f32>(0.65, 0.92, 1.0), line * 0.85),
            max(pbr_input.material.base_color.a, line * 0.9),
        );
    }

    // Suppress duplicate Bevy PBR GGX specular (preventing blown-out white sun blobs) while keeping
    // shadow-receiving diffuse lighting; analytical sky_refl + sun_spec drive crisp water optics.
    pbr_input.material.perceptual_roughness = 0.88;
    pbr_input.material.reflectance = vec3<f32>(0.0);

    pbr_input.material.base_color = alpha_discard(
        pbr_input.material.flags,
        pbr_input.material.alpha_cutoff,
        pbr_input.material.base_color
    );

    apply_decals(&pbr_input);

@if(PREPASS_PIPELINE)
    let out = deferred_output(in, pbr_input);
@if(!PREPASS_PIPELINE)
    var out: FragmentOutput;
@if(!PREPASS_PIPELINE)
    if (pbr_input.material.flags & STANDARD_MATERIAL_FLAGS_UNLIT_BIT) == 0u {
        out.color = apply_pbr_lighting(pbr_input);
        let peak = max(out.color.r, max(out.color.g, out.color.b));
        if peak > 0.92 {
            let compressed = 0.92 + (peak - 0.92) / (1.0 + (peak - 0.92) * 2.2);
            out.color = vec4<f32>(out.color.rgb * (compressed / peak), out.color.a);
        }
    } else {
        out.color = pbr_input.material.base_color;
    }
@if(!PREPASS_PIPELINE)
    out.color = main_pass_post_lighting_processing(pbr_input, out.color);

    return out;
}
