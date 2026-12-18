use std::ops::{Add, Mul, Sub};

use digitaltwin_scene::CameraPose;

const NEAR_DEPTH: f64 = 0.12;

#[derive(Clone, Copy)]
pub(crate) struct Point3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Point3 {
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    pub fn dot(self, other: Self) -> f64 {
        self.x * other.x + self.y * other.y + self.z * other.z
    }

    fn cross(self, other: Self) -> Self {
        Self::new(
            self.y * other.z - self.z * other.y,
            self.z * other.x - self.x * other.z,
            self.x * other.y - self.y * other.x,
        )
    }

    pub fn normalized(self) -> Self {
        self * self.dot(self).sqrt().recip()
    }
}

impl From<[f32; 3]> for Point3 {
    fn from([x, y, z]: [f32; 3]) -> Self {
        Self::new(f64::from(x), f64::from(y), f64::from(z))
    }
}

impl Add for Point3 {
    type Output = Self;

    fn add(self, other: Self) -> Self {
        Self::new(self.x + other.x, self.y + other.y, self.z + other.z)
    }
}

impl Sub for Point3 {
    type Output = Self;

    fn sub(self, other: Self) -> Self {
        Self::new(self.x - other.x, self.y - other.y, self.z - other.z)
    }
}

impl Mul<f64> for Point3 {
    type Output = Self;

    fn mul(self, scalar: f64) -> Self {
        Self::new(self.x * scalar, self.y * scalar, self.z * scalar)
    }
}

pub(crate) struct Projection {
    pub position: Point3,
    forward: Point3,
    right: Point3,
    up: Point3,
    center_x: f64,
    center_y: f64,
    focal_length: f64,
}

impl Projection {
    pub fn new(camera: &CameraPose, width: f64, height: f64) -> Self {
        let position = Point3::from(camera.position);
        let forward = (Point3::from(camera.target) - position).normalized();
        let up_axis = if forward.y.abs() > 0.9999 {
            Point3::new(0.0, 0.0, -1.0)
        } else {
            Point3::new(0.0, 1.0, 0.0)
        };
        let right = forward.cross(up_axis).normalized();

        Self {
            position,
            forward,
            right,
            up: right.cross(forward),
            center_x: width * 0.5,
            center_y: height * 0.5,
            focal_length: width.min(height) / (2.0 * 25.0_f64.to_radians().tan()),
        }
    }

    pub fn view_space(&self, world: Point3) -> Point3 {
        let offset = world - self.position;
        Point3::new(
            offset.dot(self.right),
            offset.dot(self.up),
            offset.dot(self.forward),
        )
    }

    pub fn project(&self, view: Point3) -> [f64; 2] {
        let scale = self.focal_length / view.z;
        [
            self.center_x + view.x * scale,
            self.center_y - view.y * scale,
        ]
    }

    pub fn project_segment(&self, from: Point3, to: Point3) -> Option<[[f64; 2]; 2]> {
        let from = self.view_space(from);
        let to = self.view_space(to);

        let vertices = match (from.z >= NEAR_DEPTH, to.z >= NEAR_DEPTH) {
            (true, true) => [from, to],
            (true, false) => [from, intersect_near_plane(from, to)],
            (false, true) => [intersect_near_plane(from, to), to],
            (false, false) => return None,
        };
        Some(vertices.map(|vertex| self.project(vertex)))
    }
}

pub(crate) fn clip_polygon(vertices: &[Point3; 4]) -> Vec<Point3> {
    let mut clipped = Vec::with_capacity(5);
    for (previous, current) in vertices
        .iter()
        .cycle()
        .zip(vertices.iter().cycle().skip(1))
        .take(4)
    {
        let previous_inside = previous.z >= NEAR_DEPTH;
        let current_inside = current.z >= NEAR_DEPTH;
        if previous_inside != current_inside {
            clipped.push(intersect_near_plane(*previous, *current));
        }
        if current_inside {
            clipped.push(*current);
        }
    }
    clipped
}

fn intersect_near_plane(from: Point3, to: Point3) -> Point3 {
    let time = (NEAR_DEPTH - from.z) / (to.z - from.z);
    let point = from + (to - from) * time;
    Point3::new(point.x, point.y, NEAR_DEPTH)
}
