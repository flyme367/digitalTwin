"""Night road paint in world units. Batch all strips into one mesh per finish."""

import math

# Wide enough to retain coverage at the far side of the 720p overview.
LANE_WIDTH = 0.195
STALL_WIDTH = 0.19


class Strips:
    def __init__(self):
        self.vertices = []
        self.faces = []

    def line(self, start, end, width, height=0.018):
        x, y = start
        x1, y1 = end
        dx, dy = x1 - x, y1 - y
        scale = 0.5 * width / math.hypot(dx, dy)
        along, across = -dy * scale, dx * scale
        index = len(self.vertices)
        self.vertices.extend([
            (x - along, y - across, height), (x1 - along, y1 - across, height),
            (x1 + along, y1 + across, height), (x + along, y + across, height)
        ])
        self.faces.append((index, index + 1, index + 2, index + 3))

    def dashes(self, start, end, pitch=3.65):
        dx, dy = end[0] - start[0], end[1] - start[1]
        count = max(1, round(math.hypot(dx, dy) / pitch))
        def point(i):
            return (start[0] + dx * i / count, start[1] + dy * i / count)
        for i in range(count):
            self.line(point(i + 0.24), point(i + 0.76), LANE_WIDTH)

    def parking(self, x, y, count, step=2.34, depth=-4.3, vertical=False):
        def point(i, offset):
            if vertical:
                return (x + offset, y + i * step)
            return (x + i * step, y + offset)
        self.line(point(0, depth), point(count, depth), STALL_WIDTH)
        self.line(point(0, 0), point(count, 0), STALL_WIDTH)
        for i in range(count + 1):
            self.line(point(i, 0), point(i, depth), STALL_WIDTH)


def road_paint():
    lines, kerbs, dots = Strips(), Strips(), Strips()
    # Inner loop, centred at (2, 0), following the two animated trucking lanes.
    for hx, hy, radius, strokes, width in (
        (35.0, 33.0, 6.5, lines, LANE_WIDTH),
        (39.5, 37.5, 9.0, kerbs, 0.145),
        (30.5, 28.5, 4.0, kerbs, 0.13),
    ):
        for sign in (-1, 1):
            x, y = 2 + sign * hx, sign * hy
            side = ((x, -hy + radius), (x, hy - radius))
            front = ((2 - hx + radius, y), (2 + hx - radius, y))
            if strokes == lines:
                strokes.dashes(*side)
                strokes.dashes(*front)
            else:
                strokes.line(*side, width)
                if hy == 28.5 and sign < 0:
                    strokes.line(front[0], (5.8, y), width)
                    strokes.line((14.2, y), front[1], width)
                else:
                    strokes.line(*front, width)
            for sy in (-1, 1):
                cx, cy = x - sign * radius, sy * (hy - radius)
                def at(k):
                    a = k * math.pi / 48.0
                    return (cx + sign * radius * math.cos(a), cy + sy * radius * math.sin(a))
                for i in range(24):
                    if strokes == kerbs or 2 <= i % 8 < 6:
                        strokes.line(at(i), at(i + 1), width)
    for a, b in [((-44, -44), (107, -44)), ((-44, -44), (-44, 27)),
                 ((-108, 27), (-38, 27)), ((64, -52), (64, 49)),
                 ((37, 33.2), (62, 33.2)), ((-39, 33.2), (-26, 33.2))]:
        lines.dashes(a, b)
    for y in (-38.5, -49.5):
        kerbs.line((-39, y), (108, y), 0.17)
    for x in (-39, -49):
        kerbs.line((x, -38), (x, 23), 0.17)
    # North service loop, tangent to the northbound warehouse road.
    for offset in (-4, 0, 4):
        r = 7 + offset
        strokes = kerbs if offset else lines
        def stroke(a, b):
            if offset:
                strokes.line(a, b, 0.16)
            else:
                strokes.dashes(a, b)
        stroke((-23, 60 + r), (31, 60 + r))
        for cx, sign in ((-23, -1), (31, 1)):
            stroke((cx + sign * r, 38.5), (cx + sign * r, 60))
            for i in range(24):
                if offset or 2 <= i % 8 < 6:
                    a, b = i * math.pi / 48, (i + 1) * math.pi / 48
                    strokes.line((cx + sign * r * math.cos(a), 60 + r * math.sin(a)),
                                 (cx + sign * r * math.cos(b), 60 + r * math.sin(b)),
                                 0.16 if offset else LANE_WIDTH)
    lines.parking(-6.5, -24.56, 5, step=2.25)
    lines.parking(16, -24.56, 5, step=2.25)
    lines.parking(-21, 24.36, 8, depth=4.0)
    lines.parking(47.6, 11.3, 7, vertical=True, depth=-5.4)
    lines.parking(58.7, -27, 8, vertical=True, depth=-4.7)
    lines.parking(4.8, 39.2, 8, vertical=True, depth=-5.3)
    lines.parking(7.0, 57.8, 9, depth=4.15)
    for x in range(-78, 88, 4):
        for y in range(-72, 90, 4):
            if abs(x) > 49 or abs(y) > 50:
                dots.line((x - 0.067, y), (x + 0.067, y), 0.134)
    return lines, kerbs, dots
