use std::f32::consts::PI;

use egui::{
    Color32,
    ecolor::{gamma_u8_from_linear_f32, linear_f32_from_gamma_u8},
};

use super::{Face, Point};

pub(super) fn difference(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}

fn dot(a: Point, b: Point) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(vector: Point) -> Point {
    let length = dot(vector, vector).sqrt().max(f32::EPSILON);
    vector.map(|component| component / length)
}

pub(super) fn face_normal(points: &[Point], view: Point) -> Point {
    let [a, b, c, ..] = points else {
        return [0.0; 3];
    };
    let a = difference(*b, *a);
    let b = difference(*c, points[0]);
    let normal = unit([
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]);
    if dot(normal, view) < 0.0 {
        normal.map(|v| -v)
    } else {
        normal
    }
}

pub(super) fn shade(
    tint: Color32,
    face: &Face,
    eye: Point,
    highlight: bool,
    opacity: f32,
) -> Color32 {
    let [red, green, blue, alpha] = tint.to_srgba_unmultiplied();
    if alpha == 0 {
        return Color32::TRANSPARENT;
    }
    let base = [red, green, blue].map(linear_f32_from_gamma_u8);
    let (roughness, metallic) = if highlight {
        (0.24_f32, 0.18)
    } else {
        (0.34_f32, 0.14)
    };
    let roughness_squared = roughness.powi(4);
    let view = unit(difference(eye, face.center));
    let normal = face.normal;
    let normal_view = dot(normal, view).clamp(0.001, 1.0);
    let specular = base.map(|v| (0.16 * 0.45_f32.powi(2)) * (1.0 - metallic) + v * metallic);
    let diffuse = base.map(|v| v * (1.0 - metallic));
    let ambient = environment_brdf(1.0, normal_view);
    let reflected = environment_brdf(roughness, normal_view);
    let mut luminance = std::array::from_fn::<_, 3, _>(|i| {
        420.0 * (diffuse[i] * ambient[0] + ambient[1] + specular[i] * reflected[0] + reflected[1])
    });

    // The chart uses the reference's key, rim and fill lights and Bevy's default exposure.
    let point = difference([3.2, 2.2, 4.5], face.center);
    let distance_squared = dot(point, point).max(0.25);
    for (direction, intensity, spectrum) in [
        ([-4.0, 7.0, 6.0], 4200.0, [255, 255, 255]),
        ([6.0, 4.0, -5.0], 1650.0, [199, 230, 255]),
        (
            point,
            2800.0 / (4.0 * PI * distance_squared),
            [255, 245, 235],
        ),
    ] {
        let light = unit(direction);
        let normal_light = dot(normal, light).clamp(0.0, 1.0);
        if normal_light == 0.0 {
            continue;
        }
        let halfway = unit(std::array::from_fn(|i| view[i] + light[i]));
        let normal_half = dot(normal, halfway).clamp(0.0, 1.0);
        let light_half = dot(light, halfway).clamp(0.0, 1.0);
        let ggx = roughness_squared
            / (PI * (1.0 + normal_half.powi(2) * (roughness_squared - 1.0)).powi(2));
        let visibility =
            |cos: f32| (cos.powi(2) * (1.0 - roughness_squared) + roughness_squared).sqrt();
        let geometry =
            0.5 / (normal_light * visibility(normal_view) + normal_view * visibility(normal_light));
        let grazing = 0.5 + 2.0 * roughness.powi(2) * light_half.powi(2);
        let scatter = |cos: f32| 1.0 + (grazing - 1.0) * (1.0 - cos).powi(5);
        let diffuse_weight = scatter(normal_light) * scatter(normal_view) / PI;
        let fresnel = (1.0 - light_half).powi(5);
        for i in 0..3 {
            let reflectance = specular[i] + (1.0 - specular[i]) * fresnel;
            let response = diffuse[i] * diffuse_weight + reflectance * ggx * geometry;
            luminance[i] +=
                response * normal_light * intensity * linear_f32_from_gamma_u8(spectrum[i]);
        }
    }
    let exposure = (-9.7_f32).exp2() / 1.2;
    let [r, g, b] = luminance.map(|v| gamma_u8_from_linear_f32((v * exposure).min(1.0)));
    Color32::from_rgba_unmultiplied(r, g, b, (f32::from(alpha) * opacity).round() as u8)
}

fn environment_brdf(roughness: f32, normal_view: f32) -> [f32; 2] {
    let x = 1.0 - roughness;
    let y = 0.0425 - 0.0275 * roughness;
    let scale = x.powi(2).min((-9.28 * normal_view).exp2()) * x + y;
    [
        (-1.04 * scale + 1.04 - 0.572 * roughness).max(0.00005),
        (1.04 * scale + 0.022 * roughness - 0.04).max(0.00005),
    ]
}
