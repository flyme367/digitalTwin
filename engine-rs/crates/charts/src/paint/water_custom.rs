//! Filled SVG paths for waterball backgrounds and animated waves.

use std::{collections::VecDeque, sync::Arc};

use egui::{Color32, Context, Id, Mesh, Painter, Pos2, Rect, Shape, Stroke, pos2};

use super::{cartesian::parse_svg_subpaths, quad};

const MAX_PATH_BYTES: usize = 8192;
const MAX_POINTS: usize = 2048;
const MAX_BREAKS: usize = 8192;
const CACHE_SIZE: usize = 8;

#[derive(Clone, Copy)]
struct Edge {
    a: Pos2,
    b: Pos2,
}

impl Edge {
    fn y(self, x: f32) -> f32 {
        self.a.y + (self.b.y - self.a.y) * (x - self.a.x) / (self.b.x - self.a.x)
    }
}

struct Slab {
    left: f32,
    right: f32,
    bands: Vec<(Edge, Edge)>,
}

pub(super) struct CustomPath {
    contours: Vec<Vec<Pos2>>,
    slabs: Vec<Slab>,
}

#[derive(Clone, Default)]
struct PathCache(VecDeque<(String, Arc<Option<CustomPath>>)>);

impl CustomPath {
    pub(super) fn cached(context: &Context, source: &str) -> Arc<Option<Self>> {
        context.data_mut(|data| {
            let cache = data.get_temp_mut_or_default::<PathCache>(Id::new("waterball-svg-cache"));
            if let Some((_, path)) = cache.0.iter().find(|(key, _)| key == source) {
                return Arc::clone(path);
            }
            let path = Arc::new(Self::parse(source));
            if cache.0.len() == CACHE_SIZE {
                cache.0.pop_front();
            }
            // Invalid overlong input need not be copied into the cache.
            if source.len() <= MAX_PATH_BYTES {
                cache.0.push_back((source.to_owned(), Arc::clone(&path)));
            }
            path
        })
    }

    fn parse(source: &str) -> Option<Self> {
        if source.len() > MAX_PATH_BYTES {
            return None;
        }
        let mut contours = parse_svg_subpaths(source.strip_prefix("path://").unwrap_or(source));
        contours.retain(|path| path.len() >= 3);
        let count: usize = contours.iter().map(Vec::len).sum();
        if !(3..=MAX_POINTS).contains(&count) {
            return None;
        }
        let mut bounds = Rect::NOTHING;
        for point in contours.iter().flatten() {
            if !point.x.is_finite() || !point.y.is_finite() {
                return None;
            }
            bounds.extend_with(*point);
        }
        let width = f64::from(bounds.max.x) - f64::from(bounds.min.x);
        let height = f64::from(bounds.max.y) - f64::from(bounds.min.y);
        let extent = width.max(height);
        if width <= 0.0 || height <= 0.0 || !extent.is_finite() {
            return None;
        }
        for point in contours.iter_mut().flatten() {
            point.x = ((f64::from(point.x) - f64::from(bounds.min.x) - width * 0.5) / extent + 0.5)
                as f32;
            point.y = ((f64::from(point.y) - f64::from(bounds.min.y) - height * 0.5) / extent + 0.5)
                as f32;
        }

        let mut edges = Vec::new();
        let mut breaks = Vec::new();
        for contour in &contours {
            breaks.extend(contour.iter().map(|point| point.x));
            for (&a, &b) in contour
                .iter()
                .zip(contour.iter().cycle().skip(1))
                .take(contour.len())
            {
                if (a.x - b.x).abs() > 1e-7 {
                    edges.push(Edge { a, b });
                }
            }
        }
        // Add crossings so that edge ordering stays constant within each slab.
        for (index, edge) in edges.iter().enumerate() {
            for other in &edges[index + 1..] {
                let dx = edge.b - edge.a;
                let dy = other.b - other.a;
                let denominator = dx.x * dy.y - dx.y * dy.x;
                if denominator.abs() < 1e-8 {
                    continue;
                }
                let offset = other.a - edge.a;
                let t = (offset.x * dy.y - offset.y * dy.x) / denominator;
                let u = (offset.x * dx.y - offset.y * dx.x) / denominator;
                if (1e-5..1.0 - 1e-5).contains(&t) && (1e-5..1.0 - 1e-5).contains(&u) {
                    breaks.push(edge.a.x + t * dx.x);
                    if breaks.len() > MAX_BREAKS {
                        return None;
                    }
                }
            }
        }
        breaks.sort_by(f32::total_cmp);
        breaks.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
        let mut slabs = Vec::new();
        for pair in breaks.windows(2) {
            let left = pair[0];
            let right = pair[1];
            let middle = (left + right) * 0.5;
            let mut crossings = edges
                .iter()
                .copied()
                .filter(|edge| middle > edge.a.x.min(edge.b.x) && middle < edge.a.x.max(edge.b.x))
                .collect::<Vec<_>>();
            crossings.sort_by(|a, b| a.y(middle).total_cmp(&b.y(middle)));
            let mut winding = 0i32;
            let mut top = None;
            let mut bands = Vec::new();
            for edge in crossings {
                let previous = winding;
                winding += if edge.b.x > edge.a.x { 1 } else { -1 };
                if previous == 0 && winding != 0 {
                    top = Some(edge);
                } else if previous != 0
                    && winding == 0
                    && let Some(start) = top.take()
                {
                    bands.push((start, edge));
                }
            }
            if !bands.is_empty() {
                slabs.push(Slab { left, right, bands });
            }
        }
        (!slabs.is_empty()).then_some(Self { contours, slabs })
    }

    fn at(rect: Rect, x: f32, y: f32) -> Pos2 {
        pos2(
            rect.left() + x * rect.width(),
            rect.top() + y * rect.height(),
        )
    }

    pub(super) fn fill(&self, painter: &Painter, rect: Rect, fill: Color32) {
        let mut mesh = Mesh::default();
        for slab in &self.slabs {
            for &(top, bottom) in &slab.bands {
                quad(
                    &mut mesh,
                    [
                        Self::at(rect, slab.left, top.y(slab.left)),
                        Self::at(rect, slab.right, top.y(slab.right)),
                        Self::at(rect, slab.right, bottom.y(slab.right)),
                        Self::at(rect, slab.left, bottom.y(slab.left)),
                    ],
                    [fill; 4],
                );
            }
        }
        painter.add(Shape::mesh(mesh));
    }

    pub(super) fn stroke(&self, painter: &Painter, rect: Rect, stroke: Stroke) {
        for contour in &self.contours {
            painter.add(Shape::closed_line(
                contour.iter().map(|p| Self::at(rect, p.x, p.y)).collect(),
                stroke,
            ));
        }
    }

    pub(super) fn wave(
        &self,
        painter: &Painter,
        rect: Rect,
        step: f32,
        wave: impl Fn(f32) -> f32,
        color: impl Fn(f32) -> Color32,
    ) {
        let mut mesh = Mesh::default();
        for slab in &self.slabs {
            let divisions = (((slab.right - slab.left) * rect.width() / step.max(0.1)).ceil()
                as usize)
                .clamp(1, 256);
            for index in 0..divisions {
                let x0 = slab.left + (slab.right - slab.left) * index as f32 / divisions as f32;
                let x1 =
                    slab.left + (slab.right - slab.left) * (index + 1) as f32 / divisions as f32;
                for &(top, bottom) in &slab.bands {
                    let a = Self::at(rect, x0, top.y(x0));
                    let b = Self::at(rect, x1, top.y(x1));
                    let c = Self::at(rect, x1, bottom.y(x1));
                    let d = Self::at(rect, x0, bottom.y(x0));
                    let y0 = wave(a.x).clamp(a.y.min(d.y), a.y.max(d.y));
                    let y1 = wave(b.x).clamp(b.y.min(c.y), b.y.max(c.y));
                    quad(
                        &mut mesh,
                        [pos2(a.x, y0), pos2(b.x, y1), c, d],
                        [color(y0), color(y1), color(c.y), color(d.y)],
                    );
                }
            }
        }
        painter.add(Shape::mesh(mesh));
    }

    pub(super) fn intervals(&self, rect: Rect, x: f32) -> Vec<(f32, f32)> {
        let u = (x - rect.left()) / rect.width();
        let index = self.slabs.partition_point(|slab| slab.right < u);
        let Some(slab) = self.slabs.get(index).filter(|slab| u >= slab.left) else {
            return Vec::new();
        };
        slab.bands
            .iter()
            .map(|(top, bottom)| {
                (
                    Self::at(rect, u, top.y(u)).y,
                    Self::at(rect, u, bottom.y(u)).y,
                )
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_intervals(path: &CustomPath, x: f32, expected: &[(f32, f32)]) {
        let rect = Rect::from_min_max(pos2(0.0, 0.0), pos2(100.0, 100.0));
        let actual = path.intervals(rect, x);
        assert_eq!(actual.len(), expected.len());
        for (actual, expected) in actual.iter().zip(expected) {
            assert!((actual.0 - expected.0).abs() < 0.01, "{actual:?}");
            assert!((actual.1 - expected.1).abs() < 0.01, "{actual:?}");
        }
    }

    #[test]
    fn concave_paths_and_holes_preserve_separate_water_regions() {
        let concave =
            CustomPath::parse("path://M0 0 H100 V25 H25 V75 H100 V100 H0 Z").expect("concave SVG");
        assert_intervals(&concave, 50.0, &[(0.0, 25.0), (75.0, 100.0)]);
        assert_intervals(&concave, 10.0, &[(0.0, 100.0)]);

        let hole =
            CustomPath::parse("M0 0 H100 V100 H0 Z M25 25 V75 H75 V25 Z").expect("SVG with a hole");
        assert_intervals(&hole, 50.0, &[(0.0, 25.0), (75.0, 100.0)]);
        assert_intervals(&hole, 10.0, &[(0.0, 100.0)]);
    }

    #[test]
    fn path_crossings_are_split_and_aspect_ratio_is_preserved() {
        let crossing = CustomPath::parse("M0 0 L100 100 L0 100 L100 0 Z").expect("crossing SVG");
        assert_intervals(&crossing, 25.0, &[(0.0, 25.0), (75.0, 100.0)]);
        assert_intervals(&crossing, 75.0, &[(0.0, 25.0), (75.0, 100.0)]);

        let wide = CustomPath::parse("M0 0 H200 V100 H0 Z").expect("wide SVG");
        assert_intervals(&wide, 50.0, &[(25.0, 75.0)]);
        assert!(CustomPath::parse("M0 0 L0 0").is_none());
        assert!(CustomPath::parse(&"M0 0 ".repeat(MAX_PATH_BYTES)).is_none());
    }
}
