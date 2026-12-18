//! Procedural sculpted 3D meshes and anti-aliased RGBA livery/facial/weave textures
//! for the 5 official third-person avatar presets (`Robot`, `Ambulance`,
//! `BlackCar`, `HotAirBalloon`, `Worker`).

use std::f32::consts::{PI, TAU};

use bevy::{
    asset::RenderAssetUsages,
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    mesh::{Indices, PrimitiveTopology},
    prelude::{Image, Mesh, Vec2, Vec3},
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};

/// Single longitudinal cross-section ring for [`build_loft_mesh`].
#[derive(Debug, Clone, Copy)]
pub struct LoftRing {
    /// Local height (`Y`) of this ring.
    pub y: f32,
    /// Horizontal half-width (`±X`) of the cross-section.
    pub rx: f32,
    /// Forward (`+Z`) half-depth from ring center.
    pub rz_front: f32,
    /// Backward (`-Z`) half-depth from ring center.
    pub rz_back: f32,
    /// Lateral `X` center offset.
    pub offset_x: f32,
    /// Longitudinal `Z` center offset.
    pub offset_z: f32,
    /// Superellipse factor in `[0.0, 0.9]`: `0.0` is pure ellipse, higher values square corners smoothly.
    pub squareness: f32,
    /// Lateral hem arch (`+dy * cos^2(theta)`): lifts/lowers `±X` hips, deltoids, or cuffs smoothly.
    pub y_arch_side: f32,
    /// Fore/aft hem tilt (`+dy * sin(theta)`): angles elbow/knee/collar rims without horizontal tin-can lids.
    pub y_arch_fb: f32,
    /// Rear spine chevron arch (`+dy * max(-sin(theta), 0)^2`): forms upward lumbar chevron seams (`/\`).
    pub y_chevron_back: f32,
    /// Anterior (`+Z`) sternum/lapel furrow indentation depth.
    pub front_groove: f32,
    /// Posterior (`-Z`) spinal furrow indentation depth.
    pub back_groove: f32,
    /// Anterior (`+Z`) narrow centerline facial nose/chin ridge projection.
    pub nose_ridge: f32,
}

impl LoftRing {
    /// Creates a symmetric elliptical ring centered on the `Y` axis.
    #[must_use]
    pub const fn new(y: f32, rx: f32, rz: f32) -> Self {
        Self {
            y,
            rx,
            rz_front: rz,
            rz_back: rz,
            offset_x: 0.0,
            offset_z: 0.0,
            squareness: 0.0,
            y_arch_side: 0.0,
            y_arch_fb: 0.0,
            y_chevron_back: 0.0,
            front_groove: 0.0,
            back_groove: 0.0,
            nose_ridge: 0.0,
        }
    }

    /// Adjusts front/back asymmetry and superellipse corner squareness.
    #[must_use]
    pub const fn with_profile(
        mut self,
        rz_front: f32,
        rz_back: f32,
        offset_z: f32,
        squareness: f32,
    ) -> Self {
        self.rz_front = rz_front;
        self.rz_back = rz_back;
        self.offset_z = offset_z;
        self.squareness = squareness;
        self
    }

    /// Shifts lateral `X` center offset.
    #[must_use]
    pub const fn with_offset_x(mut self, offset_x: f32) -> Self {
        self.offset_x = offset_x;
        self
    }

    /// Applies 3D angular hem sculpting (`±X` hip/shoulder arch, fore-aft cuff tilt, and `-Z` lumbar chevron).
    #[must_use]
    pub const fn with_hem_sculpt(
        mut self,
        y_arch_side: f32,
        y_arch_fb: f32,
        y_chevron_back: f32,
    ) -> Self {
        self.y_arch_side = y_arch_side;
        self.y_arch_fb = y_arch_fb;
        self.y_chevron_back = y_chevron_back;
        self
    }

    /// Sculpts anatomical anterior sternum/lapel groove, posterior spinal groove, and/or facial nose ridge.
    #[must_use]
    pub const fn with_anatomy(
        mut self,
        front_groove: f32,
        back_groove: f32,
        nose_ridge: f32,
    ) -> Self {
        self.front_groove = front_groove;
        self.back_groove = back_groove;
        self.nose_ridge = nose_ridge;
        self
    }
}

/// Evaluates signed power `sign(v) * |v|^p` cleanly.
#[inline]
fn spow(v: f32, p: f32) -> f32 {
    if v.abs() < 1e-6 {
        0.0
    } else {
        v.signum() * v.abs().powf(p)
    }
}

/// Builds a smooth closed organic loft mesh from cross-section [`LoftRing`] slices.
#[must_use]
pub fn build_loft_mesh(
    rings: &[LoftRing],
    radial_segs: usize,
    cap_bottom: bool,
    cap_top: bool,
) -> Mesh {
    if rings.len() < 2 {
        return finalize_triangle_mesh(Vec::new(), Vec::new(), Vec::new(), Vec::new());
    }

    let san_finite = |v: f32| if v.is_finite() { v } else { 0.0 };
    let san_clamp = |v: f32, lim: f32| {
        if v.is_finite() {
            v.clamp(-lim, lim)
        } else {
            0.0
        }
    };
    let san_radius = |v: f32| if v.is_finite() { v.max(1e-4) } else { 1e-4 };
    let san_squareness = |v: f32| {
        if v.is_finite() {
            v.clamp(0.0, 0.9)
        } else {
            0.0
        }
    };

    let segs = radial_segs.max(8);
    let ring_count = rings.len();
    let stride = segs + 1;

    let mut positions = Vec::with_capacity(ring_count * stride + 2 * (stride + 1));
    let mut normals = Vec::with_capacity(ring_count * stride + 2 * (stride + 1));
    let mut uvs = Vec::with_capacity(ring_count * stride + 2 * (stride + 1));
    let mut indices = Vec::with_capacity((ring_count - 1) * segs * 6 + segs * 6);

    let y_min = san_finite(rings[0].y);
    let y_last = san_finite(rings[ring_count - 1].y);
    let y_span_raw = (y_last - y_min).abs();
    let y_span = if y_span_raw.is_finite() {
        y_span_raw.max(1e-4)
    } else {
        1e-4
    };

    for r in rings {
        let base_ry = san_finite(r.y);
        let v_raw = (base_ry - y_min) / y_span;
        let v = if v_raw.is_finite() {
            v_raw.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let p = 1.0 - 0.56 * san_squareness(r.squareness);
        let ox = san_finite(r.offset_x);
        let oz = san_finite(r.offset_z);
        let rx = san_radius(r.rx);
        let rz_front = san_radius(r.rz_front);
        let rz_back = san_radius(r.rz_back);
        let y_side = san_clamp(r.y_arch_side, 2.0);
        let y_fb = san_clamp(r.y_arch_fb, 2.0);
        let y_chev = san_clamp(r.y_chevron_back, 2.0);
        let fg = san_clamp(r.front_groove, 1.0);
        let bg = san_clamp(r.back_groove, 1.0);
        let nose = san_clamp(r.nose_ridge, 1.0);

        for si in 0..=segs {
            let u = si as f32 / segs as f32;
            let theta = u * TAU;
            let (c, s) = (theta.cos(), theta.sin());
            let rz = if s >= 0.0 { rz_front } else { rz_back };
            let back_s = (-s).max(0.0);
            let front_s = s.max(0.0);
            let ry_raw = base_ry + y_side * (c * c) + y_fb * s + y_chev * (back_s * back_s);
            let ry = if ry_raw.is_finite() { ry_raw } else { base_ry };
            let dz_anat = nose * front_s.powi(12) - fg * front_s.powi(6) + bg * back_s.powi(6);
            let x_raw = ox + spow(c, p) * rx;
            let z_raw = oz + spow(s, p) * rz + dz_anat;
            let x = if x_raw.is_finite() { x_raw } else { ox };
            let z = if z_raw.is_finite() { z_raw } else { oz };
            positions.push([x, ry, z]);
            normals.push([0.0, 0.0, 0.0]);
            uvs.push([u, 1.0 - v]);
        }
    }

    let side_verts = ring_count * stride;
    for ri in 0..(ring_count - 1) {
        for si in 0..segs {
            let a = (ri * stride + si) as u32;
            let b = a + 1;
            let c = ((ri + 1) * stride + si) as u32;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }

    // Accumulate area-weighted smooth normals on the lofted side surface.
    let mut acc = vec![Vec3::ZERO; side_verts];
    for tri in indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        let p0 = Vec3::from(positions[i0]);
        let p1 = Vec3::from(positions[i1]);
        let p2 = Vec3::from(positions[i2]);
        let fnrm = (p1 - p0).cross(p2 - p0);
        if fnrm.is_finite() {
            acc[i0] += fnrm;
            acc[i1] += fnrm;
            acc[i2] += fnrm;
        }
    }
    // Weld normals across the UV wrap seam (`si = 0` and `si = segs`).
    for ri in 0..ring_count {
        let i0 = ri * stride;
        let i_last = i0 + segs;
        let welded = (acc[i0] + acc[i_last]).normalize_or(Vec3::X);
        let welded = if welded.is_finite() { welded } else { Vec3::X };
        normals[i0] = welded.to_array();
        normals[i_last] = welded.to_array();
        for si in 1..segs {
            let idx = i0 + si;
            let n = acc[idx].normalize_or(Vec3::Y);
            normals[idx] = if n.is_finite() { n } else { Vec3::Y }.to_array();
        }
    }

    if cap_bottom {
        let mut center = Vec3::ZERO;
        for &p in positions.iter().take(segs) {
            center += Vec3::from(p);
        }
        center /= segs as f32;
        let center_idx = positions.len() as u32;
        positions.push(center.to_array());
        normals.push([0.0, -1.0, 0.0]);
        uvs.push([0.5, 0.5]);
        let base_ring_start = positions.len() as u32;
        for si in 0..=segs {
            positions.push(positions[si]);
            normals.push([0.0, -1.0, 0.0]);
            let u = si as f32 / segs as f32;
            let th = u * TAU;
            uvs.push([0.5 + 0.5 * th.cos(), 0.5 + 0.5 * th.sin()]);
        }
        for si in 0..segs as u32 {
            indices.extend_from_slice(&[
                center_idx,
                base_ring_start + si,
                base_ring_start + si + 1,
            ]);
        }
    }

    if cap_top {
        let top_src = (ring_count - 1) * stride;
        let mut center = Vec3::ZERO;
        for &p in positions.iter().skip(top_src).take(segs) {
            center += Vec3::from(p);
        }
        center /= segs as f32;
        let center_idx = positions.len() as u32;
        positions.push(center.to_array());
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([0.5, 0.5]);
        let top_ring_start = positions.len() as u32;
        for si in 0..=segs {
            positions.push(positions[top_src + si]);
            normals.push([0.0, 1.0, 0.0]);
            let u = si as f32 / segs as f32;
            let th = u * TAU;
            uvs.push([0.5 + 0.5 * th.cos(), 0.5 + 0.5 * th.sin()]);
        }
        for si in 0..segs as u32 {
            indices.extend_from_slice(&[center_idx, top_ring_start + si + 1, top_ring_start + si]);
        }
    }

    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Longitudinal slice (`Z`) for [`build_vehicle_hull_mesh`].
#[derive(Debug, Clone, Copy)]
pub struct VehicleStation {
    /// Longitudinal `Z` position along the vehicle (`-Z` rear -> `+Z` front).
    pub z: f32,
    /// Centerline roof/hood height (`Y`).
    pub y_top: f32,
    /// Outer crown / roof-edge corner height (`Y`).
    pub y_crown: f32,
    /// Upper shoulder height (`Y`) below window/pillar tumblehome.
    pub y_shoulder: f32,
    /// Side beltline height (`Y`).
    pub y_belt: f32,
    /// Lower rocker / wheel-arch sill height (`Y`).
    pub y_sill: f32,
    /// Centerline underbody floor height (`Y`).
    pub y_bottom: f32,
    /// Half-width at roof crown edge (`±X`).
    pub w_crown: f32,
    /// Half-width at shoulder (`±X`).
    pub w_shoulder: f32,
    /// Half-width at beltline (`±X`).
    pub w_belt: f32,
    /// Half-width at lower rocker / sill (`±X`).
    pub w_sill: f32,
}

impl VehicleStation {
    fn sanitized(self) -> Self {
        let clamp_coord = |v: f32| {
            if v.is_finite() {
                v.clamp(-10_000.0, 10_000.0)
            } else {
                0.0
            }
        };
        Self {
            z: clamp_coord(self.z),
            y_top: clamp_coord(self.y_top),
            y_crown: clamp_coord(self.y_crown),
            y_shoulder: clamp_coord(self.y_shoulder),
            y_belt: clamp_coord(self.y_belt),
            y_sill: clamp_coord(self.y_sill),
            y_bottom: clamp_coord(self.y_bottom),
            w_crown: clamp_coord(self.w_crown).max(0.0),
            w_shoulder: clamp_coord(self.w_shoulder).max(0.0),
            w_belt: clamp_coord(self.w_belt).max(0.0),
            w_sill: clamp_coord(self.w_sill).max(0.0),
        }
    }

    fn lerp_smooth(a: Self, b: Self, t: f32) -> Self {
        let s = t * t * (3.0 - 2.0 * t);
        let mix = |x: f32, y: f32| x + (y - x) * s;
        Self {
            z: a.z + (b.z - a.z) * t,
            y_top: mix(a.y_top, b.y_top),
            y_crown: mix(a.y_crown, b.y_crown),
            y_shoulder: mix(a.y_shoulder, b.y_shoulder),
            y_belt: mix(a.y_belt, b.y_belt),
            y_sill: mix(a.y_sill, b.y_sill),
            y_bottom: mix(a.y_bottom, b.y_bottom),
            w_crown: mix(a.w_crown, b.w_crown),
            w_shoulder: mix(a.w_shoulder, b.w_shoulder),
            w_belt: mix(a.w_belt, b.w_belt),
            w_sill: mix(a.w_sill, b.w_sill),
        }
    }

    fn loop_points(self) -> [[f32; 2]; 21] {
        // Ordered strictly CCW around X-Y cross-section when viewed from `+Z`.
        let y_lerp = |f: f32| self.y_top + (self.y_crown - self.y_top) * f;
        let w_pillar = self.w_crown * 0.44 + self.w_shoulder * 0.56;
        let y_pillar = self.y_crown * 0.54 + self.y_shoulder * 0.46;
        [
            [0.0, self.y_top],
            [-self.w_crown * 0.78, y_lerp(0.06)],
            [-self.w_crown * 0.91, y_lerp(0.34)],
            [-self.w_crown * 0.975, y_lerp(0.70)],
            [-self.w_crown, self.y_crown],
            [-w_pillar, y_pillar],
            [-self.w_shoulder, self.y_shoulder],
            [-self.w_belt, self.y_belt],
            [-self.w_sill, self.y_sill],
            [-self.w_sill * 0.78, self.y_bottom],
            [0.0, self.y_bottom],
            [self.w_sill * 0.78, self.y_bottom],
            [self.w_sill, self.y_sill],
            [self.w_belt, self.y_belt],
            [self.w_shoulder, self.y_shoulder],
            [w_pillar, y_pillar],
            [self.w_crown, self.y_crown],
            [self.w_crown * 0.975, y_lerp(0.70)],
            [self.w_crown * 0.91, y_lerp(0.34)],
            [self.w_crown * 0.78, y_lerp(0.06)],
            [0.0, self.y_top],
        ]
    }
}

/// Subdivides longitudinal [`VehicleStation`] slices smoothly so fastback roofs, C-pillars, and fenders
/// curve continuously without faceted polygon kinks.
#[must_use]
pub fn subdivide_vehicle_stations(
    stations: &[VehicleStation],
    sub_steps: usize,
) -> Vec<VehicleStation> {
    let steps = sub_steps.clamp(1, 8);
    if stations.len() < 2 || steps <= 1 {
        return stations
            .iter()
            .copied()
            .map(VehicleStation::sanitized)
            .collect();
    }
    let clean: Vec<VehicleStation> = stations
        .iter()
        .copied()
        .map(VehicleStation::sanitized)
        .collect();
    let mut out = Vec::with_capacity((clean.len() - 1) * steps + 1);
    for pair in clean.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let seg_steps = if (b.z - a.z).abs() < 0.18 { 1 } else { steps };
        for k in 0..seg_steps {
            out.push(VehicleStation::lerp_smooth(
                a,
                b,
                k as f32 / seg_steps as f32,
            ));
        }
    }
    if let Some(&last) = clean.last() {
        out.push(last);
    }
    out
}

fn sample_station_at_z(stations: &[VehicleStation], z: f32) -> VehicleStation {
    if stations.is_empty() {
        return VehicleStation {
            z,
            y_top: 1.0,
            y_crown: 0.95,
            y_shoulder: 0.85,
            y_belt: 0.65,
            y_sill: 0.25,
            y_bottom: 0.20,
            w_crown: 0.6,
            w_shoulder: 0.75,
            w_belt: 0.85,
            w_sill: 0.80,
        };
    }
    if z <= stations[0].z {
        let mut s = stations[0];
        s.z = z;
        return s;
    }
    for pair in stations.windows(2) {
        if z <= pair[1].z {
            let dz = (pair[1].z - pair[0].z).max(1e-5);
            let t = ((z - pair[0].z) / dz).clamp(0.0, 1.0);
            let mix = |x: f32, y: f32| x + (y - x) * t;
            return VehicleStation {
                z,
                y_top: mix(pair[0].y_top, pair[1].y_top),
                y_crown: mix(pair[0].y_crown, pair[1].y_crown),
                y_shoulder: mix(pair[0].y_shoulder, pair[1].y_shoulder),
                y_belt: mix(pair[0].y_belt, pair[1].y_belt),
                y_sill: mix(pair[0].y_sill, pair[1].y_sill),
                y_bottom: mix(pair[0].y_bottom, pair[1].y_bottom),
                w_crown: mix(pair[0].w_crown, pair[1].w_crown),
                w_shoulder: mix(pair[0].w_shoulder, pair[1].w_shoulder),
                w_belt: mix(pair[0].w_belt, pair[1].w_belt),
                w_sill: mix(pair[0].w_sill, pair[1].w_sill),
            };
        }
    }
    let mut s = stations[stations.len() - 1];
    s.z = z;
    s
}

/// Builds a conformal curved side livery/window panel hugging the exact flank of `stations` (`±X`)
/// at `outward_m` clearance so zero floating gap can ever appear from any camera angle.
#[must_use]
pub fn build_conformal_vehicle_side_panel(
    stations: &[VehicleStation],
    z_start: f32,
    z_end: f32,
    v_bot_belt_to_crown: f32,
    v_top_belt_to_crown: f32,
    right_side: bool,
    outward_m: f32,
) -> Mesh {
    let clean: Vec<VehicleStation> = stations
        .iter()
        .copied()
        .map(VehicleStation::sanitized)
        .collect();
    if clean.len() < 2 {
        return finalize_triangle_mesh(Vec::new(), Vec::new(), Vec::new(), Vec::new());
    }
    let z0 = z_start.min(z_end);
    let z1 = z_start.max(z_end);
    let nz = 20usize;
    let ny = 6usize;
    let sign = if right_side { 1.0_f32 } else { -1.0_f32 };
    let off = if outward_m.is_finite() {
        outward_m.clamp(0.001, 0.2)
    } else {
        0.003
    };

    let sample_flank = |st: VehicleStation, frac: f32| -> (f32, f32) {
        let f = frac.clamp(0.0, 1.0);
        if f <= 0.55 {
            let t = f / 0.55;
            (
                st.w_belt + (st.w_shoulder - st.w_belt) * t,
                st.y_belt + (st.y_shoulder - st.y_belt) * t,
            )
        } else {
            let t = (f - 0.55) / 0.45;
            (
                st.w_shoulder + (st.w_crown - st.w_shoulder) * t,
                st.y_shoulder + (st.y_crown - st.y_shoulder) * t,
            )
        }
    };

    let stride = ny + 1;
    let mut positions = Vec::with_capacity((nz + 1) * stride);
    let mut uvs = Vec::with_capacity((nz + 1) * stride);
    let mut indices = Vec::with_capacity(nz * ny * 6);

    for iz in 0..=nz {
        let uz = iz as f32 / nz as f32;
        let z = z0 + (z1 - z0) * uz;
        let st = sample_station_at_z(&clean, z);
        for iy in 0..=ny {
            let vy = iy as f32 / ny as f32;
            let frac = v_top_belt_to_crown + (v_bot_belt_to_crown - v_top_belt_to_crown) * vy;
            let (w, y) = sample_flank(st, frac);
            positions.push([sign * (w + off), y, z]);
            let u_tex = if right_side { uz } else { 1.0 - uz };
            uvs.push([u_tex, vy]);
        }
    }

    for iz in 0..nz {
        for iy in 0..ny {
            let a = (iz * stride + iy) as u32;
            let b = a + 1;
            let c = ((iz + 1) * stride + iy) as u32;
            let d = c + 1;
            if right_side {
                indices.extend_from_slice(&[a, c, b, b, c, d]);
            } else {
                indices.extend_from_slice(&[a, b, c, b, d, c]);
            }
        }
    }

    let mut acc = vec![Vec3::ZERO; positions.len()];
    for tri in indices.as_chunks::<3>().0 {
        let p0 = Vec3::from(positions[tri[0] as usize]);
        let p1 = Vec3::from(positions[tri[1] as usize]);
        let p2 = Vec3::from(positions[tri[2] as usize]);
        let n = (p1 - p0).cross(p2 - p0);
        if n.is_finite() {
            for &vi in tri {
                acc[vi as usize] += n;
            }
        }
    }
    let normals: Vec<[f32; 3]> = acc
        .into_iter()
        .map(|n| n.normalize_or(Vec3::new(sign, 0.0, 0.0)).to_array())
        .collect();
    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Builds a conformal curved windshield / fastback glass shell hugging the upper deck of `stations`
/// across `[z_start..z_end]` so curved coupe glass never clips flat triangles through the C-pillars.
#[must_use]
pub fn build_conformal_vehicle_glass(
    stations: &[VehicleStation],
    z_start: f32,
    z_end: f32,
    width_ratio: f32,
    outward_m: f32,
) -> Mesh {
    let clean: Vec<VehicleStation> = stations
        .iter()
        .copied()
        .map(VehicleStation::sanitized)
        .collect();
    if clean.len() < 2 {
        return finalize_triangle_mesh(Vec::new(), Vec::new(), Vec::new(), Vec::new());
    }
    let z0 = z_start.min(z_end);
    let z1 = z_start.max(z_end);
    let wr = if width_ratio.is_finite() {
        width_ratio.clamp(0.2, 0.98)
    } else {
        0.86
    };
    let off = if outward_m.is_finite() {
        outward_m.clamp(0.001, 0.1)
    } else {
        0.004
    };
    let nz = 16usize;
    let nx = 12usize;
    let stride = nx + 1;
    let mut positions = Vec::with_capacity((nz + 1) * stride);
    let mut uvs = Vec::with_capacity((nz + 1) * stride);
    let mut indices = Vec::with_capacity(nz * nx * 6);

    for iz in 0..=nz {
        let uz = iz as f32 / nz as f32;
        let z = z0 + (z1 - z0) * uz;
        let st = sample_station_at_z(&clean, z);
        let dz_eps = 0.04_f32;
        let st_prev = sample_station_at_z(&clean, (z - dz_eps).max(z0));
        let st_next = sample_station_at_z(&clean, (z + dz_eps).min(z1));
        let dy_dz = (st_next.y_top - st_prev.y_top) / ((st_next.z - st_prev.z).abs().max(1e-4));
        let surf_n_yz = Vec2::new(1.0, -dy_dz).normalize_or(Vec2::X);
        let half_w = st.w_crown * wr;
        for ix in 0..=nx {
            let ux = ix as f32 / nx as f32;
            let x_norm = ux * 2.0 - 1.0; // -1..+1
            let x = x_norm * half_w;
            let arch_drop = (st.y_top - st.y_crown) * (x_norm * x_norm) * (wr * wr + 0.12);
            let y = st.y_top - arch_drop + off * surf_n_yz.x;
            let z_off = z + off * surf_n_yz.y;
            positions.push([x, y, z_off]);
            uvs.push([ux, uz]);
        }
    }
    for iz in 0..nz {
        for ix in 0..nx {
            let a = (iz * stride + ix) as u32;
            let b = a + 1;
            let c = ((iz + 1) * stride + ix) as u32;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }
    let mut acc = vec![Vec3::ZERO; positions.len()];
    for tri in indices.as_chunks::<3>().0 {
        let p0 = Vec3::from(positions[tri[0] as usize]);
        let p1 = Vec3::from(positions[tri[1] as usize]);
        let p2 = Vec3::from(positions[tri[2] as usize]);
        let n = (p1 - p0).cross(p2 - p0);
        if n.is_finite() {
            for &vi in tri {
                acc[vi as usize] += n;
            }
        }
    }
    let normals: Vec<[f32; 3]> = acc
        .into_iter()
        .map(|n| n.normalize_or(Vec3::Y).to_array())
        .collect();
    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Builds a closed sculpted vehicle body shell from [`VehicleStation`] slices (`Z` strictly increasing)
/// with automatic crease splitting where adjacent faces exceed `~54°`.
#[must_use]
pub fn build_vehicle_hull_mesh(stations: &[VehicleStation]) -> Mesh {
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    if stations.len() < 2 {
        return finalize_triangle_mesh(positions, Vec::new(), uvs, indices);
    }

    let stations: Vec<VehicleStation> = stations
        .iter()
        .copied()
        .map(VehicleStation::sanitized)
        .collect();
    let z_min = stations[0].z;
    let z_span = (stations[stations.len() - 1].z - z_min).abs().max(1e-4);

    let ring_len = 21usize;
    let mut raw_pos = Vec::with_capacity(stations.len() * ring_len);
    let mut raw_uv = Vec::with_capacity(stations.len() * ring_len);

    for st in &stations {
        let u_z = ((st.z - z_min) / z_span).clamp(0.0, 1.0);
        let pts = st.loop_points();
        for (pi, [x, y]) in pts.into_iter().enumerate() {
            raw_pos.push([x, y, st.z]);
            raw_uv.push([u_z, pi as f32 / (ring_len - 1) as f32]);
        }
    }

    let mut tri_list: Vec<[usize; 3]> = Vec::new();
    for si in 0..(stations.len() - 1) {
        let row0 = si * ring_len;
        let row1 = (si + 1) * ring_len;
        for pi in 0..(ring_len - 1) {
            let a = row0 + pi;
            let b = row0 + pi + 1;
            let c = row1 + pi;
            let d = row1 + pi + 1;
            tri_list.push([a, b, c]);
            tri_list.push([b, d, c]);
        }
    }

    let push_cap = |st: &VehicleStation,
                    is_front: bool,
                    raw_pos: &mut Vec<[f32; 3]>,
                    raw_uv: &mut Vec<[f32; 2]>,
                    tris: &mut Vec<[usize; 3]>| {
        let pts = st.loop_points();
        let center_y = 0.5 * (st.y_top + st.y_bottom);
        let c_idx = raw_pos.len();
        raw_pos.push([0.0, center_y, st.z]);
        raw_uv.push([0.5, 0.5]);
        let start = raw_pos.len();
        for [x, y] in pts {
            raw_pos.push([x, y, st.z]);
            raw_uv.push([0.5 + x * 0.4, 0.5 + (y - center_y) * 0.4]);
        }
        for pi in 0..(ring_len - 1) {
            if is_front {
                tris.push([c_idx, start + pi, start + pi + 1]);
            } else {
                tris.push([c_idx, start + pi + 1, start + pi]);
            }
        }
    };
    push_cap(
        &stations[0],
        false,
        &mut raw_pos,
        &mut raw_uv,
        &mut tri_list,
    );
    push_cap(
        &stations[stations.len() - 1],
        true,
        &mut raw_pos,
        &mut raw_uv,
        &mut tri_list,
    );

    let crease_cos = 54.0_f32.to_radians().cos();
    let face_normals: Vec<Vec3> = tri_list
        .iter()
        .map(|&[i0, i1, i2]| {
            let p0 = Vec3::from(raw_pos[i0]);
            let p1 = Vec3::from(raw_pos[i1]);
            let p2 = Vec3::from(raw_pos[i2]);
            (p1 - p0).cross(p2 - p0)
        })
        .collect();

    let mut vert_tris: Vec<Vec<usize>> = vec![Vec::new(); raw_pos.len()];
    for (ti, tri) in tri_list.iter().enumerate() {
        for &vi in tri {
            vert_tris[vi].push(ti);
        }
    }

    for si in 0..stations.len() {
        let p0 = si * ring_len;
        let p1 = p0 + ring_len - 1;
        let combined: Vec<usize> = vert_tris[p0]
            .iter()
            .chain(vert_tris[p1].iter())
            .copied()
            .collect();
        vert_tris[p0] = combined.clone();
        vert_tris[p1] = combined;
    }

    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(tri_list.len() * 3);
    positions.reserve(tri_list.len() * 3);
    uvs.reserve(tri_list.len() * 3);
    indices.reserve(tri_list.len() * 3);

    for (ti, &[i0, i1, i2]) in tri_list.iter().enumerate() {
        let fnrm = face_normals[ti];
        if !fnrm.is_finite() || fnrm.length_squared() < 1e-12 {
            continue;
        }
        let fn_unit = fnrm.normalize_or(Vec3::Y);
        for vi in [i0, i1, i2] {
            let mut sum = Vec3::ZERO;
            for &oti in &vert_tris[vi] {
                let ofn = face_normals[oti];
                if !ofn.is_finite() || ofn.length_squared() < 1e-12 {
                    continue;
                }
                let ofn_unit = ofn.normalize_or(Vec3::Y);
                if fn_unit.dot(ofn_unit) >= crease_cos {
                    sum += ofn;
                }
            }
            let out_n = sum.normalize_or(fn_unit);
            let idx = positions.len() as u32;
            positions.push(raw_pos[vi]);
            normals.push(out_n.to_array());
            uvs.push(raw_uv[vi]);
            indices.push(idx);
        }
    }

    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Builds an outward `+Z`-facing rectangular quad for signage/livery decals (`uv (0,0)` top-left -> `(1,1)` bottom-right).
#[must_use]
pub fn build_textured_panel_quad(width: f32, height: f32) -> Mesh {
    let w = if width.is_finite() {
        width.clamp(0.0, 10_000.0)
    } else {
        0.0
    };
    let h = if height.is_finite() {
        height.clamp(0.0, 10_000.0)
    } else {
        0.0
    };
    let hw = w * 0.5;
    let hh = h * 0.5;
    let positions = vec![
        [-hw, hh, 0.0],
        [-hw, -hh, 0.0],
        [hw, -hh, 0.0],
        [hw, hh, 0.0],
    ];
    let normals = vec![[0.0, 0.0, 1.0]; 4];
    let uvs = vec![[0.0, 0.0], [0.0, 1.0], [1.0, 1.0], [1.0, 0.0]];
    let indices = vec![0, 1, 2, 0, 2, 3];
    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Builds a true 3D hollow stadium/oval ring handle in the X-Y plane (`half_w`, `half_h`, `tube_r`)
/// matching the vertical black recessed door-handle loop on `救护车(第3人称)`.
#[must_use]
pub fn build_stadium_handle_ring(half_w: f32, half_h: f32, tube_r: f32) -> Mesh {
    let hw = if half_w.is_finite() {
        half_w.clamp(0.005, 10.0)
    } else {
        0.024
    };
    let hh = if half_h.is_finite() {
        half_h.clamp(hw, 10.0)
    } else {
        0.060
    };
    let tr = if tube_r.is_finite() {
        tube_r.clamp(0.002, 1.0)
    } else {
        0.010
    };
    let straight = (hh - hw).max(0.0);
    let path_segs = 24usize;
    let tube_segs = 10usize;
    let stride = tube_segs + 1;
    let mut positions = Vec::with_capacity((path_segs + 1) * stride);
    let mut normals = Vec::with_capacity((path_segs + 1) * stride);
    let mut uvs = Vec::with_capacity((path_segs + 1) * stride);
    let mut indices = Vec::with_capacity(path_segs * tube_segs * 6);

    for pi in 0..=path_segs {
        let u = pi as f32 / path_segs as f32;
        let ang = u * TAU;
        let (ca, sa) = (ang.cos(), ang.sin());
        let cy_shift = if sa >= 0.0 { straight } else { -straight };
        let center = Vec3::new(ca * hw, cy_shift + sa * hw, 0.0);
        let radial_out = Vec3::new(ca, sa, 0.0).normalize_or(Vec3::X);
        for ti in 0..=tube_segs {
            let v = ti as f32 / tube_segs as f32;
            let phi = v * TAU;
            let (cp, sp) = (phi.cos(), phi.sin());
            let n = (radial_out * cp + Vec3::Z * sp).normalize_or(Vec3::Z);
            let p = center + n * tr;
            positions.push(p.to_array());
            normals.push(n.to_array());
            uvs.push([u, v]);
        }
    }
    for pi in 0..path_segs {
        for ti in 0..tube_segs {
            let a = (pi * stride + ti) as u32;
            let b = a + 1;
            let c = ((pi + 1) * stride + ti) as u32;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }
    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Builds an outward `+Z`-facing circular medallion disc (`radius`) gently curved along `X` and `Y`
/// (`z = -(bend_x * x^2 + bend_y * y^2)`) so circular emblems conform flush to curved armor with zero square corners.
#[must_use]
pub fn build_curved_medallion_disc(radius: f32, bend_x: f32, bend_y: f32, segs: usize) -> Mesh {
    let r = if radius.is_finite() {
        radius.clamp(1e-4, 10_000.0)
    } else {
        0.05
    };
    let bx = if bend_x.is_finite() {
        bend_x.clamp(-100.0, 100.0)
    } else {
        0.0
    };
    let by = if bend_y.is_finite() {
        bend_y.clamp(-100.0, 100.0)
    } else {
        0.0
    };
    let n_segs = segs.max(16);
    let radial_rings = 3usize;
    let stride = n_segs + 1;

    let mut positions = Vec::with_capacity(1 + radial_rings * stride);
    let mut normals = Vec::with_capacity(1 + radial_rings * stride);
    let mut uvs = Vec::with_capacity(1 + radial_rings * stride);
    let mut indices = Vec::with_capacity(n_segs * 3 + (radial_rings - 1) * n_segs * 6);

    positions.push([0.0, 0.0, 0.0]);
    normals.push([0.0, 0.0, 1.0]);
    uvs.push([0.5, 0.5]);

    for ri in 1..=radial_rings {
        let frac = ri as f32 / radial_rings as f32;
        let rr = r * frac;
        for si in 0..=n_segs {
            let theta = (si as f32 / n_segs as f32) * TAU;
            let (c, s) = (theta.cos(), theta.sin());
            let x = c * rr;
            let y = s * rr;
            let z = -(bx * x * x + by * y * y);
            let n = Vec3::new(2.0 * bx * x, 2.0 * by * y, 1.0).normalize_or(Vec3::Z);
            positions.push([x, y, z]);
            normals.push(n.to_array());
            uvs.push([0.5 + 0.5 * c * frac, 0.5 - 0.5 * s * frac]);
        }
    }

    for si in 0..n_segs as u32 {
        indices.extend_from_slice(&[0, 1 + si, 1 + si + 1]);
    }
    for ri in 0..(radial_rings - 1) {
        let r0 = 1 + (ri * stride) as u32;
        let r1 = 1 + ((ri + 1) * stride) as u32;
        for si in 0..n_segs as u32 {
            let a = r0 + si;
            let b = a + 1;
            let c = r1 + si;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, d, a, d, b]);
        }
    }

    finalize_triangle_mesh(positions, normals, uvs, indices)
}

/// Builds a contoured 3D flared wheel-arch eyebrow shell spanning `[0..PI]` around `+Y`.
#[must_use]
pub fn build_wheel_arch_flare(inner_r: f32, outer_r: f32, depth: f32, segs: usize) -> Mesh {
    let inner_r = if inner_r.is_finite() {
        inner_r.clamp(0.0, 10_000.0)
    } else {
        0.0
    };
    let outer_r = if outer_r.is_finite() {
        outer_r.clamp(inner_r, 10_000.0)
    } else {
        inner_r
    };
    let depth = if depth.is_finite() {
        depth.clamp(0.0, 10_000.0)
    } else {
        0.0
    };
    let seg_n = segs.max(8);
    let mut positions = Vec::with_capacity((seg_n + 1) * 4);
    let mut uvs = Vec::with_capacity((seg_n + 1) * 4);
    let mut tris: Vec<[usize; 3]> = Vec::with_capacity(seg_n * 8);

    let hx = depth * 0.5;
    for si in 0..=seg_n {
        let u = si as f32 / seg_n as f32;
        let ang = u * PI;
        let c = ang.cos();
        let s = ang.sin();
        positions.push([hx, s * inner_r, c * inner_r]);
        positions.push([hx * 1.08, s * outer_r, c * outer_r]);
        positions.push([-hx, s * outer_r, c * outer_r]);
        positions.push([-hx, s * inner_r, c * inner_r]);
        for k in 0..4 {
            uvs.push([u, k as f32 / 3.0]);
        }
    }
    for si in 0..seg_n {
        let r0 = si * 4;
        let r1 = (si + 1) * 4;
        for k in 0..4 {
            let kn = (k + 1) % 4;
            tris.push([r0 + k, r0 + kn, r1 + k]);
            tris.push([r0 + kn, r1 + kn, r1 + k]);
        }
    }

    build_smooth_creased_from_soup(&positions, &uvs, &tris, 45.0_f32.to_radians().cos())
}

/// Builds a sculpted 20-gore bulbous hot-air balloon envelope (`y = 1.00 .. 4.02`, peak `r = 1.56`)
/// calibrated so the official third-person camera (`followHeightOffset = 4.4, focusOffset.y = 2.0`)
/// looks slightly downward onto the puffed vertical gore cushions and deep recessed crown apex pit
/// matching Shanhaibi `热气球(第3人称)` (`3d-cam-third-person-balloon.webp`).
#[must_use]
pub fn build_balloon_envelope_mesh(gores: usize, rings: usize) -> Mesh {
    let gore_count = gores.max(12);
    let segs_per_gore = 8usize;
    let segs = gore_count * segs_per_gore;
    let ring_count = rings.max(36);
    let stride = segs + 1;

    let profile = |t: f32| -> (f32, f32) {
        if t < 0.54 {
            // Classic inverted-teardrop lower cone flaring smoothly into a broad rounded belly (`y = 2.48, r = 1.58`).
            let u = t / 0.54;
            let smooth = u * u * (3.0 - 2.0 * u);
            let y = 0.90 + u * (2.48 - 0.90);
            let cone_mix = 0.34 * u + 0.66 * smooth.powf(0.80);
            let r = 0.26 + (1.58 - 0.26) * cone_mix;
            (y, r)
        } else if t < 0.88 {
            // Plump high shoulder curving into puffed upper crown lobes (`y = 3.60, r = 0.36`)
            // sitting well below the 4.4m follow camera so the recessed crown dimple is clearly visible!
            let u = (t - 0.54) / 0.34;
            let phi = u * 1.338;
            let r = 1.58 * phi.cos().max(0.0);
            let y = 2.48 + 1.15 * phi.sin();
            (y, r)
        } else {
            // Deeply recessed central crown parachute-valve dimple (`r: 0.36 -> 0.0`, `y: 3.60 -> 3.28`).
            let u = (t - 0.88) / 0.12;
            let r = 0.365 * (1.0 - u).max(0.0);
            let dip = u * u * (2.2 - 1.2 * u);
            let y = 3.598 - 0.32 * dip;
            (y, r)
        }
    };

    let mut positions = Vec::with_capacity((ring_count + 1) * stride);
    let mut uvs = Vec::with_capacity((ring_count + 1) * stride);
    let mut indices = Vec::with_capacity(ring_count * segs * 6);

    for ri in 0..=ring_count {
        let t = ri as f32 / ring_count as f32;
        let (y, r) = profile(t);
        let puff_scale = if t < 0.04 {
            0.25 + 0.75 * (t / 0.04)
        } else if t > 0.96 {
            ((1.0 - t) / 0.04).clamp(0.0, 1.0) * 0.78
        } else {
            0.74 + 0.26 * (t * PI).sin()
        };
        let crown_lobe_lift =
            ((t - 0.44) / 0.44).clamp(0.0, 1.0) * (1.0 - ((t - 0.91) / 0.09).clamp(0.0, 1.0));

        for si in 0..=segs {
            let u = si as f32 / segs as f32;
            let theta = u * TAU;
            let (c, s) = (theta.cos(), theta.sin());
            let gore_phase = (si % segs_per_gore) as f32 / segs_per_gore as f32;
            let pillow = (gore_phase * PI).sin().powf(0.56);
            let rr = r * (1.0 + 0.082 * puff_scale * pillow);
            let yy = y + 0.068 * puff_scale * pillow * crown_lobe_lift;

            positions.push([c * rr, yy, s * rr]);
            uvs.push([u, 1.0 - t]);
        }
    }

    for ri in 0..ring_count {
        for si in 0..segs {
            let a = (ri * stride + si) as u32;
            let b = a + 1;
            let c = ((ri + 1) * stride + si) as u32;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }

    let vert_count = positions.len();
    let mut acc = vec![Vec3::ZERO; vert_count];
    for tri in indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        let p0 = Vec3::from(positions[i0]);
        let p1 = Vec3::from(positions[i1]);
        let p2 = Vec3::from(positions[i2]);
        let fnrm = (p1 - p0).cross(p2 - p0);
        if fnrm.is_finite() {
            acc[i0] += fnrm;
            acc[i1] += fnrm;
            acc[i2] += fnrm;
        }
    }
    let mut normals = vec![[0.0_f32, 1.0, 0.0]; vert_count];
    for ri in 0..=ring_count {
        let row = ri * stride;
        let seam_n = (acc[row] + acc[row + segs]).normalize_or(Vec3::Y);
        let seam_arr = if seam_n.is_finite() { seam_n } else { Vec3::Y }.to_array();
        normals[row] = seam_arr;
        normals[row + segs] = seam_arr;
        for si in 1..segs {
            let idx = row + si;
            let n = acc[idx].normalize_or(Vec3::Y);
            normals[idx] = if n.is_finite() { n } else { Vec3::Y }.to_array();
        }
    }

    finalize_triangle_mesh(positions, normals, uvs, indices)
}

fn build_smooth_creased_from_soup(
    raw_pos: &[[f32; 3]],
    raw_uv: &[[f32; 2]],
    tris: &[[usize; 3]],
    crease_cos: f32,
) -> Mesh {
    let face_normals: Vec<Vec3> = tris
        .iter()
        .map(|&[i0, i1, i2]| {
            let p0 = Vec3::from(raw_pos[i0]);
            let p1 = Vec3::from(raw_pos[i1]);
            let p2 = Vec3::from(raw_pos[i2]);
            (p1 - p0).cross(p2 - p0)
        })
        .collect();
    let mut vert_tris: Vec<Vec<usize>> = vec![Vec::new(); raw_pos.len()];
    for (ti, tri) in tris.iter().enumerate() {
        for &vi in tri {
            vert_tris[vi].push(ti);
        }
    }
    let mut positions = Vec::with_capacity(tris.len() * 3);
    let mut normals = Vec::with_capacity(tris.len() * 3);
    let mut uvs = Vec::with_capacity(tris.len() * 3);
    let mut indices = Vec::with_capacity(tris.len() * 3);
    for (ti, &[i0, i1, i2]) in tris.iter().enumerate() {
        let fnrm = face_normals[ti];
        if !fnrm.is_finite() || fnrm.length_squared() < 1e-12 {
            continue;
        }
        let fn_unit = fnrm.normalize_or(Vec3::Y);
        for vi in [i0, i1, i2] {
            let mut sum = Vec3::ZERO;
            for &oti in &vert_tris[vi] {
                let ofn = face_normals[oti];
                if !ofn.is_finite() || ofn.length_squared() < 1e-12 {
                    continue;
                }
                let ofn_unit = ofn.normalize_or(Vec3::Y);
                if fn_unit.dot(ofn_unit) >= crease_cos {
                    sum += ofn;
                }
            }
            let idx = positions.len() as u32;
            positions.push(raw_pos[vi]);
            normals.push(sum.normalize_or(fn_unit).to_array());
            uvs.push(raw_uv[vi]);
            indices.push(idx);
        }
    }
    finalize_triangle_mesh(positions, normals, uvs, indices)
}

fn finalize_triangle_mesh(
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    uvs: Vec<[f32; 2]>,
    indices: Vec<u32>,
) -> Mesh {
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    if !normals.is_empty() {
        mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    }
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

// ============================================================================
// Procedural Anti-Aliased Canvas & Avatar Textures
// ============================================================================

struct Canvas2d {
    w: u32,
    h: u32,
    rgba: Vec<u8>,
}

impl Canvas2d {
    fn new(w: u32, h: u32, bg: [u8; 4]) -> Self {
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..(w * h) {
            rgba.extend_from_slice(&bg);
        }
        Self { w, h, rgba }
    }

    #[inline]
    fn blend_pixel(&mut self, x: i32, y: i32, src: [u8; 4], coverage: f32) {
        if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
            return;
        }
        let alpha = ((src[3] as f32 / 255.0) * coverage).clamp(0.0, 1.0);
        if alpha <= 0.002 {
            return;
        }
        let idx = ((y as u32 * self.w + x as u32) * 4) as usize;
        let inv = 1.0 - alpha;
        for c in 0..3 {
            self.rgba[idx + c] =
                (self.rgba[idx + c] as f32 * inv + src[c] as f32 * alpha + 0.5) as u8;
        }
        self.rgba[idx + 3] = 255;
    }

    fn fill_rect_norm(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, color: [u8; 4]) {
        let min_x = (x0 * self.w as f32).floor().max(0.0) as i32;
        let max_x = (x1 * self.w as f32).ceil().min(self.w as f32 - 1.0) as i32;
        let min_y = (y0 * self.h as f32).floor().max(0.0) as i32;
        let max_y = (y1 * self.h as f32).ceil().min(self.h as f32 - 1.0) as i32;
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                self.blend_pixel(x, y, color, 1.0);
            }
        }
    }

    fn draw_aa_disc(&mut self, cx_n: f32, cy_n: f32, r_n: f32, color: [u8; 4]) {
        let cx = cx_n * self.w as f32;
        let cy = cy_n * self.h as f32;
        let rad = r_n * self.w.min(self.h) as f32;
        let min_x = (cx - rad - 2.0).floor() as i32;
        let max_x = (cx + rad + 2.0).ceil() as i32;
        let min_y = (cy - rad - 2.0).floor() as i32;
        let max_y = (cy + rad + 2.0).ceil() as i32;
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let d = ((x as f32 + 0.5 - cx).hypot(y as f32 + 0.5 - cy)) - rad;
                let cov = (0.75 - d).clamp(0.0, 1.0);
                self.blend_pixel(x, y, color, cov);
            }
        }
    }

    fn draw_aa_ellipse(&mut self, cx_n: f32, cy_n: f32, rx_n: f32, ry_n: f32, color: [u8; 4]) {
        let cx = cx_n * self.w as f32;
        let cy = cy_n * self.h as f32;
        let rx = (rx_n * self.w as f32).max(0.5);
        let ry = (ry_n * self.h as f32).max(0.5);
        let min_x = (cx - rx - 2.0).floor() as i32;
        let max_x = (cx + rx + 2.0).ceil() as i32;
        let min_y = (cy - ry - 2.0).floor() as i32;
        let max_y = (cy + ry + 2.0).ceil() as i32;
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let nx = (x as f32 + 0.5 - cx) / rx;
                let ny = (y as f32 + 0.5 - cy) / ry;
                let d = (nx.hypot(ny) - 1.0) * rx.min(ry);
                let cov = (0.75 - d).clamp(0.0, 1.0);
                self.blend_pixel(x, y, color, cov);
            }
        }
    }

    fn draw_aa_stroke(&mut self, p0: [f32; 2], p1: [f32; 2], half_w_px: f32, color: [u8; 4]) {
        let a = Vec2::new(p0[0] * self.w as f32, p0[1] * self.h as f32);
        let b = Vec2::new(p1[0] * self.w as f32, p1[1] * self.h as f32);
        let ab = b - a;
        let len_sq = ab.length_squared().max(1e-5);
        let pad = half_w_px + 2.0;
        let min_x = a.x.min(b.x).sub_clamp(pad) as i32;
        let max_x = (a.x.max(b.x) + pad).ceil() as i32;
        let min_y = a.y.min(b.y).sub_clamp(pad) as i32;
        let max_y = (a.y.max(b.y) + pad).ceil() as i32;
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let p = Vec2::new(x as f32 + 0.5, y as f32 + 0.5);
                let t = ((p - a).dot(ab) / len_sq).clamp(0.0, 1.0);
                let dist = (p - (a + ab * t)).length() - half_w_px;
                let cov = (0.85 - dist).clamp(0.0, 1.0);
                self.blend_pixel(x, y, color, cov);
            }
        }
    }

    fn draw_polyline(&mut self, pts: &[[f32; 2]], half_w_px: f32, color: [u8; 4]) {
        for pair in pts.windows(2) {
            self.draw_aa_stroke(pair[0], pair[1], half_w_px, color);
        }
    }

    /// Rasterizes a high-contrast ASCII bitmap glyph (`'#'` = ink) with smooth bilinear SDF anti-aliasing
    /// so Chinese & numeric signage renders with crisp printed-typography edges at arbitrary resolution.
    fn draw_bitmap_glyph(&mut self, rows: &[&[u8]], bounds: [f32; 4], color: [u8; 4]) {
        if rows.is_empty() || rows[0].is_empty() {
            return;
        }
        let gh = rows.len();
        let gw = rows[0].len();
        let [x0, y0, bw, bh] = bounds;
        let px0 = (x0 * self.w as f32).floor() as i32;
        let px1 = ((x0 + bw) * self.w as f32).ceil() as i32;
        let py0 = (y0 * self.h as f32).floor() as i32;
        let py1 = ((y0 + bh) * self.h as f32).ceil() as i32;

        let sample_cell = |gx: i32, gy: i32| -> f32 {
            if gx < 0 || gy < 0 || gx >= gw as i32 || gy >= gh as i32 {
                return 0.0;
            }
            let row = rows[gy as usize];
            if (gx as usize) < row.len() && row[gx as usize] == b'#' {
                1.0
            } else {
                0.0
            }
        };

        let inv_w = 1.0 / (bw * self.w as f32).max(1.0);
        let inv_h = 1.0 / (bh * self.h as f32).max(1.0);
        for py in py0..=py1 {
            let v = (py as f32 + 0.5 - y0 * self.h as f32) * inv_h;
            if !(-0.08..=1.08).contains(&v) {
                continue;
            }
            let gy_f = v * gh as f32 - 0.5;
            let gy0 = gy_f.floor() as i32;
            let fy = gy_f - gy0 as f32;
            for px in px0..=px1 {
                let u = (px as f32 + 0.5 - x0 * self.w as f32) * inv_w;
                if !(-0.08..=1.08).contains(&u) {
                    continue;
                }
                let gx_f = u * gw as f32 - 0.5;
                let gx0 = gx_f.floor() as i32;
                let fx = gx_f - gx0 as f32;
                let s00 = sample_cell(gx0, gy0);
                let s10 = sample_cell(gx0 + 1, gy0);
                let s01 = sample_cell(gx0, gy0 + 1);
                let s11 = sample_cell(gx0 + 1, gy0 + 1);
                let bilerp = (s00 + (s10 - s00) * fx) * (1.0 - fy) + (s01 + (s11 - s01) * fx) * fy;
                let cov = ((bilerp - 0.36) / 0.24).clamp(0.0, 1.0);
                if cov > 0.005 {
                    self.blend_pixel(px, py, color, cov);
                }
            }
        }
    }

    fn draw_digit(&mut self, ch: char, bounds: [f32; 4], stroke: f32, color: [u8; 4]) {
        const GLYPH_1: &[&[u8]] = &[
            b"....###...",
            b"..#####...",
            b".######...",
            b"....###...",
            b"....###...",
            b"....###...",
            b"....###...",
            b"....###...",
            b"....###...",
            b"....###...",
            b"....###...",
            b"....###...",
            b".#########",
            b".#########",
        ];
        const GLYPH_2: &[&[u8]] = &[
            b"..######..",
            b".########.",
            b"###....###",
            b".......###",
            b".......###",
            b"......###.",
            b"....####..",
            b"...####...",
            b"..####....",
            b".####.....",
            b"####......",
            b"###.......",
            b"##########",
            b"##########",
        ];
        const GLYPH_0: &[&[u8]] = &[
            b"..######..",
            b".########.",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b"###....###",
            b".########.",
            b"..######..",
        ];
        match ch {
            '1' => self.draw_bitmap_glyph(GLYPH_1, bounds, color),
            '2' => self.draw_bitmap_glyph(GLYPH_2, bounds, color),
            '0' => self.draw_bitmap_glyph(GLYPH_0, bounds, color),
            '8' => {
                let [x0, y0, w, h] = bounds;
                let p = |ux: f32, uy: f32| [x0 + ux * w, y0 + uy * h];
                for poly in [
                    &[
                        [0.50, 0.06],
                        [0.80, 0.14],
                        [0.82, 0.34],
                        [0.50, 0.48],
                        [0.18, 0.34],
                        [0.20, 0.14],
                        [0.50, 0.06],
                    ][..],
                    &[
                        [0.50, 0.48],
                        [0.84, 0.62],
                        [0.86, 0.84],
                        [0.50, 0.95],
                        [0.14, 0.84],
                        [0.16, 0.62],
                        [0.50, 0.48],
                    ][..],
                ] {
                    let mapped: Vec<[f32; 2]> = poly.iter().map(|[ux, uy]| p(*ux, *uy)).collect();
                    self.draw_polyline(&mapped, stroke, color);
                }
            }
            _ => {}
        }
    }

    fn into_linear_image(self, address_mode: ImageAddressMode) -> Image {
        let mut img = Image::new(
            Extent3d {
                width: self.w,
                height: self.h,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            self.rgba,
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::default(),
        );
        img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
            address_mode_u: address_mode,
            address_mode_v: address_mode,
            address_mode_w: address_mode,
            mag_filter: ImageFilterMode::Linear,
            min_filter: ImageFilterMode::Linear,
            mipmap_filter: ImageFilterMode::Linear,
            ..ImageSamplerDescriptor::linear()
        });
        img
    }
}

trait SubClamp {
    fn sub_clamp(self, pad: f32) -> f32;
}
impl SubClamp for f32 {
    fn sub_clamp(self, pad: f32) -> f32 {
        (self - pad).floor().max(0.0)
    }
}

/// Generates the prominent circular recessed royal-blue Shanhaibi medallion worn on the upper back of `Robot`
/// matching `3d-cam-third-person-robot.webp` (concave shaded recessed circular dish + bold blue `C`-whale mark).
#[must_use]
pub fn build_robot_back_emblem_image() -> Image {
    let mut cv = Canvas2d::new(256, 256, [242, 246, 252, 255]);
    // Concave recessed circular dish (`r = 0.455`) with realistic top-down inner bezel shadow
    for y in 0..256_i32 {
        let ny = (y as f32 + 0.5 - 128.0) / 128.0;
        for x in 0..256_i32 {
            let nx = (x as f32 + 0.5 - 128.0) / 128.0;
            let r = nx.hypot(ny);
            if r <= 0.92 {
                let rim_cov = ((0.92 - r) * 32.0).clamp(0.0, 1.0);
                // Top inner lip catches shadow (`~186`), lower bowl catches upward light (`~228`)
                let shade =
                    (206.0 + ny * 22.0 - (1.0 - (r / 0.92)).powi(2) * 4.0).clamp(176.0, 236.0);
                let col = [
                    (shade * 0.95) as u8,
                    (shade * 0.98) as u8,
                    (shade * 1.03).min(255.0) as u8,
                    255,
                ];
                cv.blend_pixel(x, y, col, rim_cov);
            }
        }
    }
    // Bold royal-blue ShanHaiBi stylized crescent/whale emblem centered inside recessed circular dish
    let royal_blue = [11, 48, 164, 255];
    let dish_inner = [206, 214, 228, 255];
    cv.draw_aa_disc(0.485, 0.505, 0.285, royal_blue);
    cv.draw_aa_disc(0.595, 0.455, 0.175, dish_inner);
    cv.draw_aa_stroke([0.44, 0.635], [0.71, 0.635], 10.5, royal_blue);
    cv.draw_aa_disc(0.545, 0.365, 0.046, royal_blue);
    cv.into_linear_image(ImageAddressMode::ClampToEdge)
}

/// Generates the blue Chinese-style license plate (`888888`) for `BlackCar` & `Ambulance`.
#[must_use]
pub fn build_license_plate_image(text: &str) -> Image {
    let mut cv = Canvas2d::new(256, 84, [16, 68, 162, 255]);
    cv.fill_rect_norm(0.015, 0.04, 0.985, 0.96, [238, 244, 252, 255]);
    cv.fill_rect_norm(0.032, 0.09, 0.968, 0.91, [18, 74, 174, 255]);
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len().max(1) as f32;
    let margin = 0.08;
    let span = (1.0 - margin * 2.0) / n;
    for (idx, ch) in chars.into_iter().enumerate() {
        let x0 = margin + idx as f32 * span + span * 0.12;
        cv.draw_digit(ch, [x0, 0.19, span * 0.76, 0.62], 2.3, [248, 250, 255, 255]);
    }
    cv.into_linear_image(ImageAddressMode::ClampToEdge)
}

/// Generates the Audi A7 Sportback full-width glowing ruby LED taillight signature (`512x96`):
/// segmented angled vertical ruby-amber outer wing blades tapering into a continuous laser-red center strip.
#[must_use]
pub fn build_sedan_taillight_image() -> Image {
    let w = 512u32;
    let h = 96u32;
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        let v = y as f32 / (h - 1) as f32; // 0 top .. 1 bottom
        for x in 0..w {
            let u = x as f32 / (w - 1) as f32; // 0 left .. 1 right
            let sym_x = (u - 0.5).abs() * 2.0; // 0 center .. 1 outer edge

            // Outer wing height flares smoothly from thin center blade (`v: 0.42..0.60`) to tall outer pod (`v: 0.16..0.84`)
            let wing_t = ((sym_x - 0.46) / 0.54).clamp(0.0, 1.0);
            let wing_smooth = wing_t * wing_t * (3.0 - 2.0 * wing_t);
            let half_band = 0.10 + 0.26 * wing_smooth;
            let v_center = 0.52 - 0.04 * wing_smooth;
            let v_dist = (v - v_center).abs();

            let mut r = 22.0_f32;
            let mut g = 2.0_f32;
            let mut b = 4.0_f32;

            if v_dist < half_band + 0.08 {
                let outer_glow = (1.0 - (v_dist / (half_band + 0.08))).clamp(0.0, 1.0);
                r += 110.0 * outer_glow;
                g += 6.0 * outer_glow;
                b += 8.0 * outer_glow;
            }
            // Continuous upper/mid laser-red light bar across full trunk width
            let bar_dist = (v - (0.50 - 0.12 * wing_smooth)).abs();
            if bar_dist < 0.11 {
                let core = (1.0 - bar_dist / 0.11).powf(0.65);
                r = r.max(248.0 * core);
                g = g.max(46.0 * core * core);
                b = b.max(28.0 * core);
            }
            // Angled Audi A7 vertical segmented LED fins in outer wings (`sym_x > 0.54`)
            if sym_x > 0.54 && v > 0.24 && v < 0.82 {
                let slant = (v - 0.5) * 0.09;
                let fin_phase = ((sym_x + slant - 0.54) / 0.058).fract();
                let fin_mask = (1.0 - (fin_phase - 0.5).abs() * 3.1).clamp(0.0, 1.0);
                let env = ((1.0 - ((sym_x - 0.97).max(0.0) / 0.03))
                    * (1.0 - (v_dist / half_band.max(0.05))))
                .clamp(0.0, 1.0);
                let blade = fin_mask * env.powf(0.45);
                r = r.max(255.0 * blade);
                g = g.max(76.0 * blade);
                b = b.max(32.0 * blade);
            }
            rgba.extend_from_slice(&[
                r.clamp(0.0, 255.0) as u8,
                g.clamp(0.0, 255.0) as u8,
                b.clamp(0.0, 255.0) as u8,
                255,
            ]);
        }
    }
    let mut img = Image::new(
        Extent3d {
            width: w,
            height: h,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        rgba,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::ClampToEdge,
        address_mode_v: ImageAddressMode::ClampToEdge,
        address_mode_w: ImageAddressMode::ClampToEdge,
        ..ImageSamplerDescriptor::linear()
    });
    img
}

/// Generates the portrait-proportioned rear split barn-door livery for `Ambulance`
/// (`512x560` matching `1.56m x 1.66m` warm hospital-white doors 1:1: glossy sky-reflective upper glass visor,
/// crisp printed-grade Heiti `急救` & `120`, center door split, and lower-left `8888888` license plate).
#[must_use]
pub fn build_ambulance_rear_door_image() -> Image {
    // Warm hospital ivory-white matching `3d-cam-third-person-ambulance.webp`
    let mut cv = Canvas2d::new(512, 560, [246, 242, 235, 255]);
    // Subtle recessed outer door seal
    cv.fill_rect_norm(0.0, 0.0, 1.0, 0.010, [212, 209, 203, 255]);
    cv.fill_rect_norm(0.0, 0.0, 0.009, 1.0, [212, 209, 203, 255]);
    cv.fill_rect_norm(0.991, 0.0, 1.0, 1.0, [212, 209, 203, 255]);

    // Upper panoramic sky-reflective rear glass visor (`y: 0.022..0.244`) spanning wide across both doors
    let y_start = (0.022 * 560.0) as i32;
    let y_end = (0.244 * 560.0) as i32;
    for py in y_start..y_end {
        let yn = py as f32 / 560.0;
        let t = ((yn - 0.022) / 0.222).clamp(0.0, 1.0);
        // Glossy sky-to-horizon reflection matching `3d-cam-third-person-ambulance.webp`
        let rgb = if t < 0.58 {
            let k = t / 0.58;
            [
                (122.0 + k * 124.0) as u8,
                (156.0 + k * 90.0) as u8,
                (202.0 + k * 48.0) as u8,
            ]
        } else if t < 0.72 {
            let k = (t - 0.58) / 0.14;
            [
                (246.0 - k * 36.0) as u8,
                (246.0 - k * 38.0) as u8,
                (250.0 - k * 42.0) as u8,
            ]
        } else {
            let k = (t - 0.72) / 0.28;
            [
                (210.0 - k * 38.0) as u8,
                (208.0 - k * 38.0) as u8,
                (208.0 - k * 40.0) as u8,
            ]
        };
        for px in 9..503_i32 {
            let xn = px as f32 / 512.0;
            let sheen = if (xn - yn * 0.75 - 0.40).abs() < 0.075 {
                18_i32
            } else {
                0
            };
            cv.blend_pixel(
                px,
                py,
                [
                    (i32::from(rgb[0]) + sheen).clamp(0, 255) as u8,
                    (i32::from(rgb[1]) + sheen).clamp(0, 255) as u8,
                    (i32::from(rgb[2]) + sheen).clamp(0, 255) as u8,
                    255,
                ],
                1.0,
            );
        }
    }
    // Crisp white window sill highlight & lower stamped door threshold crease
    cv.fill_rect_norm(0.014, 0.244, 0.986, 0.254, [254, 254, 255, 255]);
    cv.fill_rect_norm(0.014, 0.254, 0.986, 0.260, [198, 196, 192, 255]);
    cv.fill_rect_norm(0.014, 0.922, 0.986, 0.928, [202, 199, 194, 255]);
    cv.fill_rect_norm(0.0, 0.928, 1.0, 1.0, [235, 231, 224, 255]);

    // Bold Heiti 18x18 pixel-accurate Chinese characters "急" & "救"
    const GLYPH_JI: &[&[u8]] = &[
        b".....###..........",
        b"....#####.........",
        b"...###.#########..",
        b"..###........###..",
        b".####.......###...",
        b"..#############...",
        b".............###..",
        b"...#############..",
        b".............###..",
        b"..##############..",
        b"..................",
        b".......###........",
        b"..##..###....##...",
        b".###..###..##.###.",
        b".##...###...#.###.",
        b"##.....########..#",
        b".......########...",
        b"..................",
    ];
    const GLYPH_JIU: &[&[u8]] = &[
        b"....##.....###....",
        b"....##.##..###....",
        b"#########..###....",
        b"....##.....###....",
        b"#########..#######",
        b"..#######.###.###.",
        b"...###.##.##..###.",
        b"..#######..##.###.",
        b".###.##.#..##.##..",
        b"###.##.....#####..",
        b"....##.....#####..",
        b"...###......###...",
        b"..######...#####..",
        b".###..##..###.###.",
        b"##..####.###...###",
        b".....###.##.....##",
        b"..................",
        b"..................",
    ];

    let blue = [10, 72, 168, 255];
    let red = [184, 24, 26, 255];
    cv.draw_bitmap_glyph(GLYPH_JI, [0.058, 0.048, 0.188, 0.176], blue);
    cv.draw_bitmap_glyph(GLYPH_JIU, [0.268, 0.048, 0.188, 0.176], blue);

    // Right window bold crimson "120" (`x: 0.558..0.932`)
    cv.draw_digit('1', [0.558, 0.058, 0.098, 0.150], 5.6, red);
    cv.draw_digit('2', [0.678, 0.058, 0.110, 0.150], 5.6, red);
    cv.draw_digit('0', [0.812, 0.058, 0.112, 0.150], 5.6, red);

    // Central split barn-door vertical seam (`x = 0.496..0.504`)
    cv.fill_rect_norm(0.496, 0.010, 0.504, 0.992, [122, 122, 124, 255]);

    // Dark recessed pocket behind 3D hollow right-door stadium grab handle (`x = 0.578, y = 0.625`)
    cv.draw_aa_ellipse(0.578, 0.625, 0.022, 0.050, [28, 30, 34, 255]);

    // Recessed royal-blue license plate on lower left barn door (`x: 0.088..0.436, y: 0.742..0.840`)
    cv.fill_rect_norm(0.088, 0.742, 0.436, 0.840, [242, 246, 252, 255]);
    cv.fill_rect_norm(0.096, 0.750, 0.428, 0.832, [14, 70, 166, 255]);
    for idx in 0..7 {
        let x0 = 0.112 + idx as f32 * 0.043;
        cv.draw_digit('8', [x0, 0.762, 0.036, 0.058], 1.6, [246, 249, 255, 255]);
    }

    cv.into_linear_image(ImageAddressMode::ClampToEdge)
}

/// Generates conformal side EMS body panel livery (`warm hospital white + dark tinted upper window + crimson stripe + Red Cross`).
#[must_use]
pub fn build_ambulance_side_livery_image() -> Image {
    let mut cv = Canvas2d::new(512, 256, [246, 242, 235, 255]);
    // Tinted upper medical bay side window (`x: 0.14..0.78, y: 0.08..0.46`)
    cv.fill_rect_norm(0.135, 0.07, 0.785, 0.47, [44, 52, 64, 255]);
    cv.fill_rect_norm(0.145, 0.09, 0.775, 0.45, [22, 34, 52, 255]);
    // Continuous crimson-red EMS waist stripe + crisp blue accent pinstripe
    cv.fill_rect_norm(0.0, 0.58, 1.0, 0.71, [198, 28, 32, 255]);
    cv.fill_rect_norm(0.0, 0.73, 1.0, 0.76, [14, 74, 168, 255]);
    // Sliding side-door vertical seam
    cv.fill_rect_norm(0.28, 0.04, 0.284, 0.96, [198, 196, 192, 255]);
    cv.fill_rect_norm(0.79, 0.04, 0.794, 0.96, [198, 196, 192, 255]);
    // Bold medical Red Cross on rear quarter (`x: 0.83..0.95, y: 0.14..0.44`)
    cv.fill_rect_norm(0.874, 0.14, 0.908, 0.44, [198, 28, 32, 255]);
    cv.fill_rect_norm(0.835, 0.245, 0.947, 0.335, [198, 28, 32, 255]);
    cv.into_linear_image(ImageAddressMode::ClampToEdge)
}

/// Generates a cylindrical equirectangular human head & barbershop-fade hair texture (`256x256`)
/// for `工作人员(第3人称)`:
/// - `u = 0.25` (`+Z` front face): eyebrows, eyes (sclera/iris/pupil), nose shadow, natural lips.
/// - `u = 0.75` (`-Z` nape) & `u = 0.0/0.5` (`±X` temples): smooth barbershop brown-to-skin taper fade
///   matching `3d-cam-third-person-staff.webp` with zero harsh helmet line.
#[must_use]
pub fn build_worker_head_image() -> Image {
    let w = 256u32;
    let h = 256u32;
    let mut cv = Canvas2d::new(w, h, [222, 172, 138, 255]);

    for y in 0..h {
        let v = y as f32 / (h - 1) as f32; // 0.0 crown zenith -> 1.0 lower neck
        for x in 0..w {
            let u = x as f32 / w as f32;
            let theta = u * TAU;
            let sin_t = theta.sin(); // +1 front (+Z), -1 back (-Z)
            let cos_t = theta.cos(); // ±1 ears (±X)

            // Subtle natural skin warmth variation across cheeks/neck
            let cheek_warm = (1.0 - (v - 0.50).abs() * 2.2).clamp(0.0, 1.0) * sin_t.max(0.0);
            let mut skin_rgb = [
                (220.0 + 10.0 * cheek_warm).clamp(0.0, 255.0),
                (169.0 + 3.0 * cheek_warm - 6.0 * v).clamp(0.0, 255.0),
                (135.0 - 5.0 * v).clamp(0.0, 255.0),
            ];

            // Dynamic hairline contour around skull:
            // Forehead hairline sits high (`v = 0.26` at `sin_t = +1`), temple sideburns curve around ears (`v = 0.44`),
            // and back nape extends down (`v = 0.68` at `sin_t = -1`) with a wide soft barbershop skin-fade!
            let ear_arch = (cos_t.abs().powi(4)) * 0.08;
            let hairline_v = if sin_t >= 0.0 {
                0.44 - 0.18 * sin_t.powf(0.85) - ear_arch
            } else {
                0.44 + 0.23 * (-sin_t).powf(0.85) - ear_arch
            };
            let fade_band = if sin_t < 0.0 {
                0.06 + 0.14 * (-sin_t)
            } else {
                0.035
            };

            let hair_cov = ((hairline_v - v) / fade_band).clamp(0.0, 1.0);
            if hair_cov > 0.001 {
                let smooth_hair = hair_cov * hair_cov * (3.0 - 2.0 * hair_cov);
                // Subtle fine hair-strand micro-texture
                let strand = (((u * 180.0).sin() * (v * 95.0).cos()) * 0.08 + 1.0).clamp(0.9, 1.1);
                // Rich warm espresso-brown hair (`3d-cam-third-person-staff.webp`)
                let crown_light = (1.0 - v * 0.6).clamp(0.4, 1.0);
                let hair_rgb = [
                    (46.0 + 18.0 * crown_light) * strand,
                    (31.0 + 12.0 * crown_light) * strand,
                    (22.0 + 8.0 * crown_light) * strand,
                ];
                for c in 0..3 {
                    skin_rgb[c] = skin_rgb[c] * (1.0 - smooth_hair) + hair_rgb[c] * smooth_hair;
                }
            }

            let idx = ((y * w + x) * 4) as usize;
            cv.rgba[idx] = skin_rgb[0] as u8;
            cv.rgba[idx + 1] = skin_rgb[1] as u8;
            cv.rgba[idx + 2] = skin_rgb[2] as u8;
            cv.rgba[idx + 3] = 255;
        }
    }

    // Expressive front facial features centered around `u = 0.25` (`+Z` face):
    // Masculine dark-brown eyebrows (`v = 0.375`)
    let brow_col = [42, 28, 20, 235];
    cv.draw_aa_stroke([0.195, 0.382], [0.228, 0.374], 2.4, brow_col);
    cv.draw_aa_stroke([0.272, 0.374], [0.305, 0.382], 2.4, brow_col);

    // Eyes (`u = 0.212` right eye, `u = 0.288` left eye, `v = 0.425`)
    for ex in [0.212_f32, 0.288_f32] {
        cv.draw_aa_ellipse(ex, 0.426, 0.017, 0.014, [244, 245, 248, 255]);
        cv.draw_aa_disc(ex, 0.426, 0.010, [48, 32, 22, 255]);
        cv.draw_aa_disc(ex, 0.426, 0.005, [16, 14, 14, 255]);
        cv.draw_aa_disc(ex - 0.003, 0.422, 0.0025, [255, 255, 255, 230]);
        cv.draw_aa_stroke(
            [ex - 0.018, 0.415],
            [ex + 0.018, 0.415],
            1.2,
            [58, 38, 28, 220],
        );
    }

    // Subtle nose bridge & nostril shadow (`u = 0.25, v = 0.43..0.54`)
    cv.draw_aa_stroke([0.244, 0.43], [0.242, 0.52], 1.2, [192, 142, 110, 140]);
    cv.draw_aa_disc(0.243, 0.535, 0.0045, [142, 96, 72, 190]);
    cv.draw_aa_disc(0.257, 0.535, 0.0045, [142, 96, 72, 190]);

    // Natural calm masculine mouth & subtle chin shadow (`v = 0.605`)
    cv.draw_aa_ellipse(0.250, 0.606, 0.024, 0.011, [178, 114, 98, 210]);
    cv.draw_aa_stroke([0.226, 0.606], [0.274, 0.606], 1.1, [128, 74, 62, 210]);
    cv.draw_aa_ellipse(0.250, 0.642, 0.018, 0.006, [186, 138, 108, 110]);

    cv.into_linear_image(ImageAddressMode::Repeat)
}

/// Generates high-res crisp striped texture for the 20-gore coral-vermilion & sunny-gold hot-air balloon envelope
/// matching `3d-cam-third-person-balloon.webp`.
#[must_use]
pub fn build_balloon_envelope_image(gores: usize) -> Image {
    let w = 1024u32;
    let h = 512u32;
    let g_count = gores.max(12) as f32;
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);

    for y in 0..h {
        let t = 1.0 - (y as f32 / (h - 1) as f32);
        for x in 0..w {
            let u = x as f32 / w as f32;
            let gore_f = (u * g_count).fract();
            let seam_dist = gore_f.min(1.0 - gore_f);
            let is_gold_rib = seam_dist < 0.025 && t < 0.962;
            let is_upper_band = (0.47..=0.595).contains(&t);
            let is_lower_band = (0.235..=0.305).contains(&t);
            let is_throat_band = t <= 0.058;

            // Keep fabric bright and luminous while subtly accenting gore seam valleys & recessed crown pit
            let valley_ao = 0.91 + 0.11 * (gore_f * PI).sin().powf(0.60);
            let crown_pit_ao = if t > 0.88 {
                let k = ((t - 0.88) / 0.12).clamp(0.0, 1.0);
                1.0 - 0.55 * k * k
            } else {
                1.0
            };
            let cushion = valley_ao * crown_pit_ao;
            let mut rgb = if t > 0.966 {
                [88.0, 40.0, 36.0] // deep recessed parachute-valve crown aperture
            } else if is_upper_band || is_lower_band || is_throat_band || is_gold_rib {
                [248.0 * cushion, 178.0 * cushion, 68.0 * cushion]
            } else {
                [246.0 * cushion, 94.0 * cushion, 84.0 * cushion]
            };

            let micro = if ((x / 2 + y / 2) % 2) == 0 {
                1.010
            } else {
                0.990
            };
            for c in &mut rgb {
                *c = (*c * micro).clamp(0.0, 255.0);
            }
            rgba.extend_from_slice(&[rgb[0] as u8, rgb[1] as u8, rgb[2] as u8, 255]);
        }
    }

    let mut img = Image::new(
        Extent3d {
            width: w,
            height: h,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        rgba,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::ClampToEdge,
        address_mode_w: ImageAddressMode::ClampToEdge,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    img
}

/// Generates a warm woven dark-rattan wicker basketweave texture for the hot-air balloon gondola.
#[must_use]
pub fn build_wicker_basket_image() -> Image {
    let size = 128u32;
    let mut rgba = Vec::with_capacity((size * size * 4) as usize);
    for y in 0..size {
        for x in 0..size {
            let cell_x = x / 8;
            let cell_y = y / 8;
            let lx = (x % 8) as f32 / 7.0;
            let ly = (y % 8) as f32 / 7.0;
            let horizontal = (cell_x + cell_y).is_multiple_of(2);
            let shade = if horizontal {
                0.74 + 0.30 * (ly * PI).sin()
            } else {
                0.66 + 0.30 * (lx * PI).sin()
            };
            let r = (126.0 * shade).clamp(0.0, 255.0) as u8;
            let g = (78.0 * shade).clamp(0.0, 255.0) as u8;
            let b = (44.0 * shade).clamp(0.0, 255.0) as u8;
            rgba.extend_from_slice(&[r, g, b, 255]);
        }
    }
    let mut img = Image::new(
        Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        rgba,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::Repeat,
        address_mode_w: ImageAddressMode::Repeat,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    img
}

/// Computes signed triangle volume (`(1/6) sum(p0 . (p1 x p2))`) to assert outward CCW winding on closed meshes.
#[must_use]
pub fn signed_mesh_volume(mesh: &Mesh) -> Option<f32> {
    let positions = mesh.attribute(Mesh::ATTRIBUTE_POSITION)?;
    let pts = positions.as_float3()?;
    let indices = mesh.indices()?;
    let mut sum = 0.0_f64;
    match indices {
        Indices::U32(idx) => {
            for tri in idx.as_chunks::<3>().0 {
                let a = Vec3::from(pts[tri[0] as usize]).as_dvec3();
                let b = Vec3::from(pts[tri[1] as usize]).as_dvec3();
                let c = Vec3::from(pts[tri[2] as usize]).as_dvec3();
                sum += a.dot(b.cross(c));
            }
        }
        Indices::U16(idx) => {
            for tri in idx.as_chunks::<3>().0 {
                let a = Vec3::from(pts[tri[0] as usize]).as_dvec3();
                let b = Vec3::from(pts[tri[1] as usize]).as_dvec3();
                let c = Vec3::from(pts[tri[2] as usize]).as_dvec3();
                sum += a.dot(b.cross(c));
            }
        }
    }
    Some((sum / 6.0) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_valid_mesh(mesh: &Mesh, min_verts: usize) {
        let pos = mesh
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .expect("mesh positions")
            .as_float3()
            .expect("float3 positions");
        assert!(pos.len() >= min_verts);
        for p in pos {
            assert!(p.iter().all(|v| v.is_finite()), "non-finite position {p:?}");
        }
        let nrm = mesh
            .attribute(Mesh::ATTRIBUTE_NORMAL)
            .expect("mesh normals")
            .as_float3()
            .expect("float3 normals");
        assert_eq!(nrm.len(), pos.len());
        for n in nrm {
            let len = Vec3::from(*n).length();
            assert!(len > 0.5 && len < 1.5, "bad normal length {n:?}");
        }
        let Some(Indices::U32(idx)) = mesh.indices() else {
            panic!("expected U32 indices");
        };
        assert!(!idx.is_empty());
        for &i in idx {
            assert!((i as usize) < pos.len(), "index out of bounds");
        }
    }

    #[test]
    fn closed_loft_and_vehicle_hulls_have_positive_outward_volume() {
        let torso = build_loft_mesh(
            &[
                LoftRing::new(0.0, 0.14, 0.10).with_hem_sculpt(0.06, -0.01, 0.03),
                LoftRing::new(0.20, 0.18, 0.12).with_anatomy(0.01, 0.01, 0.0),
                LoftRing::new(0.45, 0.23, 0.15),
            ],
            16,
            true,
            true,
        );
        assert_valid_mesh(&torso, 24);
        assert!(signed_mesh_volume(&torso).expect("volume") > 0.01);

        let stations = [
            VehicleStation {
                z: -2.0,
                y_top: 0.90,
                y_crown: 0.86,
                y_shoulder: 0.80,
                y_belt: 0.65,
                y_sill: 0.25,
                y_bottom: 0.22,
                w_crown: 0.70,
                w_shoulder: 0.86,
                w_belt: 0.90,
                w_sill: 0.86,
            },
            VehicleStation {
                z: 0.0,
                y_top: 1.38,
                y_crown: 1.32,
                y_shoulder: 0.95,
                y_belt: 0.80,
                y_sill: 0.25,
                y_bottom: 0.22,
                w_crown: 0.58,
                w_shoulder: 0.78,
                w_belt: 0.92,
                w_sill: 0.88,
            },
            VehicleStation {
                z: 2.0,
                y_top: 0.62,
                y_crown: 0.58,
                y_shoulder: 0.54,
                y_belt: 0.48,
                y_sill: 0.24,
                y_bottom: 0.22,
                w_crown: 0.62,
                w_shoulder: 0.82,
                w_belt: 0.88,
                w_sill: 0.84,
            },
        ];
        let smooth_st = subdivide_vehicle_stations(&stations, 3);
        let hull = build_vehicle_hull_mesh(&smooth_st);
        assert_valid_mesh(&hull, 50);
        assert!(signed_mesh_volume(&hull).expect("hull volume") > 2.0);

        let flank_r =
            build_conformal_vehicle_side_panel(&smooth_st, -1.6, 1.2, 0.05, 0.92, true, 0.003);
        assert_valid_mesh(&flank_r, 80);
        let flank_r_nrm = flank_r
            .attribute(Mesh::ATTRIBUTE_NORMAL)
            .and_then(|a| a.as_float3())
            .expect("flank normals");
        assert!(
            flank_r_nrm.iter().all(|n| n[0] > 0.35),
            "right conformal side panel normals must point outward (+X)"
        );
        let flank_l =
            build_conformal_vehicle_side_panel(&smooth_st, -1.6, 1.2, 0.05, 0.92, false, 0.003);
        let flank_l_nrm = flank_l
            .attribute(Mesh::ATTRIBUTE_NORMAL)
            .and_then(|a| a.as_float3())
            .expect("left flank normals");
        assert!(
            flank_l_nrm.iter().all(|n| n[0] < -0.35),
            "left conformal side panel normals must point outward (-X)"
        );
        let glass = build_conformal_vehicle_glass(&smooth_st, -1.6, -0.4, 0.86, 0.015);
        assert_valid_mesh(&glass, 80);
        let handle = build_stadium_handle_ring(0.022, 0.056, 0.009);
        assert_valid_mesh(&handle, 100);
    }

    #[test]
    fn balloon_arch_quad_and_textures_are_valid() {
        let balloon = build_balloon_envelope_mesh(20, 36);
        assert_valid_mesh(&balloon, 400);
        assert!(signed_mesh_volume(&balloon).expect("balloon volume") > 12.0);

        let arch = build_wheel_arch_flare(0.38, 0.47, 0.14, 14);
        assert_valid_mesh(&arch, 40);

        let quad = build_textured_panel_quad(1.0, 1.0);
        assert_valid_mesh(&quad, 4);

        for img in [
            build_robot_back_emblem_image(),
            build_license_plate_image("888888"),
            build_sedan_taillight_image(),
            build_ambulance_rear_door_image(),
            build_ambulance_side_livery_image(),
            build_worker_head_image(),
            build_balloon_envelope_image(20),
            build_wicker_basket_image(),
        ] {
            assert!(!img.data.as_ref().expect("image bytes").is_empty());
        }
    }

    #[test]
    fn build_loft_mesh_handles_fewer_than_two_rings_and_non_finite_fields() {
        for empty_or_single in [Vec::new(), vec![LoftRing::new(0.0, 0.5, 0.5)]] {
            let mesh = build_loft_mesh(&empty_or_single, 0, true, true);
            assert_eq!(mesh.count_vertices(), 0);
            let Some(Indices::U32(idx)) = mesh.indices() else {
                panic!("expected U32 indices on empty loft mesh");
            };
            assert!(idx.is_empty());
        }

        let bad_rings = [
            LoftRing::new(f32::NAN, f32::NAN, f32::INFINITY)
                .with_profile(f32::NEG_INFINITY, f32::NAN, f32::INFINITY, f32::NAN)
                .with_offset_x(f32::NEG_INFINITY)
                .with_hem_sculpt(f32::NAN, f32::INFINITY, f32::NEG_INFINITY)
                .with_anatomy(f32::NAN, f32::INFINITY, f32::NEG_INFINITY),
            LoftRing::new(f32::INFINITY, f32::NEG_INFINITY, f32::NAN)
                .with_profile(f32::NAN, f32::INFINITY, f32::NAN, f32::INFINITY)
                .with_offset_x(f32::NAN),
        ];
        let mesh = build_loft_mesh(&bad_rings, 8, true, true);
        assert_valid_mesh(&mesh, 18);
    }

    #[test]
    fn hull_quad_and_arch_flare_sanitize_non_finite_and_extreme_inputs() {
        let assert_all_finite = |mesh: &Mesh| {
            let pos = mesh
                .attribute(Mesh::ATTRIBUTE_POSITION)
                .expect("positions")
                .as_float3()
                .expect("float3 positions");
            for p in pos {
                assert!(p.iter().all(|v| v.is_finite()), "non-finite position {p:?}");
            }
            if let Some(nrm) = mesh
                .attribute(Mesh::ATTRIBUTE_NORMAL)
                .and_then(|a| a.as_float3())
            {
                for n in nrm {
                    assert!(n.iter().all(|v| v.is_finite()), "non-finite normal {n:?}");
                }
            }
            if let Some(bevy::mesh::VertexAttributeValues::Float32x2(uvs)) =
                mesh.attribute(Mesh::ATTRIBUTE_UV_0)
            {
                for uv in uvs {
                    assert!(uv.iter().all(|v| v.is_finite()), "non-finite uv {uv:?}");
                }
            }
        };

        let bad_stations = [
            VehicleStation {
                z: f32::NAN,
                y_top: f32::INFINITY,
                y_crown: f32::NEG_INFINITY,
                y_shoulder: 1e38,
                y_belt: f32::NAN,
                y_sill: 0.0,
                y_bottom: f32::NEG_INFINITY,
                w_crown: f32::INFINITY,
                w_shoulder: f32::NAN,
                w_belt: 1e38,
                w_sill: -1.0,
            },
            VehicleStation {
                z: 1e38,
                y_top: 2.0,
                y_crown: 1.8,
                y_shoulder: 1.5,
                y_belt: 1.2,
                y_sill: 0.4,
                y_bottom: 0.2,
                w_crown: 0.8,
                w_shoulder: 0.9,
                w_belt: 1.0,
                w_sill: 1.0,
            },
        ];
        let hull = build_vehicle_hull_mesh(&bad_stations);
        assert_all_finite(&hull);

        let quad = build_textured_panel_quad(f32::NAN, f32::INFINITY);
        assert_all_finite(&quad);

        let arch = build_wheel_arch_flare(f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 12);
        assert_all_finite(&arch);

        let medallion_bad =
            build_curved_medallion_disc(f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0);
        assert_all_finite(&medallion_bad);
        assert_valid_mesh(&medallion_bad, 30);

        let handle_bad = build_stadium_handle_ring(f32::NAN, f32::NEG_INFINITY, f32::INFINITY);
        assert_all_finite(&handle_bad);
    }

    #[test]
    fn curved_medallion_balloon_puffed_gores_and_flat_van_roof_invariants_hold() {
        let r = 0.068_f32;
        let medallion = build_curved_medallion_disc(r, 1.8, 0.7, 36);
        assert_valid_mesh(&medallion, 60);
        let pos = medallion
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .expect("positions")
            .as_float3()
            .expect("float3");
        for p in pos {
            let xy = p[0].hypot(p[1]);
            assert!(
                xy <= r + 1e-4,
                "medallion vertex exceeded circular radius {r}: xy={xy}"
            );
        }

        // Balloon envelope sits strictly below `followHeightOffset = 4.4m` so the chase camera
        // looks down onto its recessed crown pit (`y_max - apex_y > 0.25`) and 3D puffed gores.
        let balloon = build_balloon_envelope_mesh(20, 44);
        assert_valid_mesh(&balloon, 2_000);
        let b_pos = balloon
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .expect("balloon positions")
            .as_float3()
            .expect("float3");
        let b_nrm = balloon
            .attribute(Mesh::ATTRIBUTE_NORMAL)
            .expect("balloon normals")
            .as_float3()
            .expect("float3");
        let mut y_max = f32::NEG_INFINITY;
        let mut apex_y = f32::INFINITY;
        let mut max_tangential_normal = 0.0_f32;
        for (p, n) in b_pos.iter().zip(b_nrm.iter()) {
            y_max = y_max.max(p[1]);
            let rad = p[0].hypot(p[2]);
            if rad < 0.02 && p[1] > 2.9 {
                apex_y = apex_y.min(p[1]);
            }
            if (2.1..2.8).contains(&p[1]) && rad > 1.25 {
                let radial_dir = Vec2::new(p[0] / rad, p[2] / rad);
                let tang_dir = Vec2::new(-radial_dir.y, radial_dir.x);
                let tang_comp = Vec2::new(n[0], n[2]).dot(tang_dir).abs();
                max_tangential_normal = max_tangential_normal.max(tang_comp);
            }
        }
        assert!(
            y_max < 4.25,
            "balloon crown must sit below 4.4m follow camera height so crown dimple is visible, got y_max={y_max}"
        );
        assert!(
            y_max - apex_y > 0.25,
            "expected deep recessed crown apex pit, got y_max={y_max}, apex_y={apex_y}"
        );
        assert!(
            max_tangential_normal > 0.15,
            "expected 3D gore cushion tangential normal tilt > 0.15, got {max_tangential_normal}"
        );

        let st = VehicleStation {
            z: 0.0,
            y_top: 2.13,
            y_crown: 2.09,
            y_shoulder: 1.96,
            y_belt: 1.00,
            y_sill: 0.34,
            y_bottom: 0.27,
            w_crown: 0.81,
            w_shoulder: 0.89,
            w_belt: 0.94,
            w_sill: 0.91,
        };
        let pts = st.loop_points();
        assert!((pts[1][0] - (-0.81 * 0.78)).abs() < 1e-4);
        assert!((pts[0][1] - pts[1][1]).abs() < 0.004);
    }
}
