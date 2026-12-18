import bevy_pbr::render::forward_io::VertexOutput;
import bevy_pbr::render::mesh_view_bindings::view;

struct TyndallBeamUniform {
    // rgb: linear beam color, a: peak alpha weight
    color: vec4<f32>,
    // x: rim_power, y: axial_falloff, z: is_cone (1.0=SpotLight cone, 0.0=PointLight sphere), w: time_sec
    params: vec4<f32>,
};

@group(constants::MATERIAL_BIND_GROUP) @binding(0) var<uniform> beam: TyndallBeamUniform;

fn tb_hash(p: vec3<f32>) -> f32 {
    var q = fract(p * 0.3183099 + 0.1);
    q *= 17.0;
    return fract(q.x * q.y * q.z * (q.x + q.y + q.z));
}

fn tb_noise(x: vec3<f32>) -> f32 {
    let i = floor(x);
    let f = fract(x);
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(
            mix(tb_hash(i + vec3<f32>(0.0, 0.0, 0.0)), tb_hash(i + vec3<f32>(1.0, 0.0, 0.0)), u.x),
            mix(tb_hash(i + vec3<f32>(0.0, 1.0, 0.0)), tb_hash(i + vec3<f32>(1.0, 1.0, 0.0)), u.x),
            u.y,
        ),
        mix(
            mix(tb_hash(i + vec3<f32>(0.0, 0.0, 1.0)), tb_hash(i + vec3<f32>(1.0, 0.0, 1.0)), u.x),
            mix(tb_hash(i + vec3<f32>(0.0, 1.0, 1.0)), tb_hash(i + vec3<f32>(1.0, 1.0, 1.0)), u.x),
            u.y,
        ),
        u.z,
    );
}

@fragment
fn fragment(in: VertexOutput) -> @location(0) vec4<f32> {
    let world_p = in.world_position.xyz;
    let v_vec = view.world_position - world_p;
    let cam_dist = length(v_vec);
    let v_dir = v_vec / max(cam_dist, 1e-4);
    let n_dir = normalize(in.world_normal);

    // Grazing Fresnel rim fade eliminates hard geometric cone/sphere silhouette edges from all angles.
    let ndotv = clamp(abs(dot(n_dir, v_dir)), 0.0, 1.0);
    let rim_soft = pow(ndotv, max(beam.params.x, 1.2));
    // Soft near-camera fade prevents camera-clip popping when flying through light shafts.
    let near_cam_fade = smoothstep(0.15, 1.15, cam_dist);

    var axial = 1.0;
    if beam.params.z > 0.5 {
        let t = clamp(in.uv.y, 0.0, 1.0);
        // Continuous bright focal source right at the spotlight aperture (`t -> 0`), eliminating any detached gap below the lens.
        let aperture_in = smoothstep(0.0, 0.015, t);
        let source_core = 1.0 + 0.55 * exp(-t * 4.5);
        let far_out = pow(clamp(1.0 - t, 0.0, 1.0), max(beam.params.y, 1.05));
        axial = aperture_in * source_core * far_out;
    }

    // Dual-octave suspended atmospheric air-mote scattering drift.
    let t_sec = beam.params.w;
    let dust_p0 = world_p * 0.58 + vec3<f32>(t_sec * 0.13, -t_sec * 0.08, t_sec * 0.10);
    let dust_p1 = world_p * 1.45 + vec3<f32>(-t_sec * 0.19, -t_sec * 0.14, t_sec * 0.16);
    let fbm = 0.68 * tb_noise(dust_p0) + 0.32 * tb_noise(dust_p1);
    let mote = 0.86 + 0.22 * fbm;

    let weight = clamp(beam.color.a * rim_soft * axial * near_cam_fade * mote, 0.0, 1.0);
    if weight <= 0.0008 {
        discard;
    }
    // AlphaMode::Add (`BLEND_PREMULTIPLIED_ALPHA`: `src = One, dst = OneMinusSrcAlpha`): pre-multiply RGB by weight and set alpha = 0.0 for pure additive volumetric shaft glow.
    return vec4<f32>(beam.color.rgb * weight * 1.55, 0.0);
}
