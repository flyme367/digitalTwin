"""World-space fill for the smart factory's baked light maps.

Distances are Blender metres (Z up). Work in linear light for floor transport.
The coloured pools are local, fixed approximations of rough reflections, so they
also work in WebGL2. Polished roofs still use view-dependent SSR on WebGPU.
"""

import numpy as np


def shell(base, u, v, filename):
    """Colour ramp in cylindrical texture space, before the wire overlay."""
    angle = np.cos((u - 0.674) * (2 * np.pi))
    key = np.exp(-((1.0 - angle) * 6.0))
    fill = np.exp(-((1.0 + angle) * 4.0))
    strip = np.exp(-((u - 0.67) / 0.018) ** 2)
    shade = 0.68 + 0.31 * key + 0.22 * fill
    if "dark" in filename and "wire" in filename:
        # Narrow gel reflections from the two lit tanks on either side.
        warm = np.exp((np.cos((u - 0.887) * 2 * np.pi) - 1) / 0.013)
        cool = np.exp((np.cos((u - 0.59) * 2 * np.pi) - 1) / 0.021)
        gel = warm[..., None] * [0.22, 0.043, 0.018] + cool[..., None] * [0.016, 0.045, 0.212]
        return base * (shade + 0.48 * key)[..., None] + gel * np.sin(v * np.pi)[..., None]
    reflected = (0.13 * key + 0.055 * fill + 0.09 * strip) * (0.68 + 0.32 * v)
    if filename.startswith(("sphere_", "tank_wire_")):
        # The viewer shades the liquid. Leave enough headroom to see the
        # liquid plane and the back wall through the unfilled shell.
        shade = shade * (0.84 - 0.21 * v)
        reflected *= 0.72
    elif filename.startswith("tower_"):
        # Keep the spaces between the wires saturated. A white softbox over
        # the whole shell would turn the blue glass grey at overview scale.
        shade = 0.71 + 0.32 * key + 0.20 * fill
        reflected *= 0.36
    if "orange" in filename:
        return base * (shade + 0.12)[..., None] + reflected[..., None] * [1.0, 0.85, 0.76]
    return base * shade[..., None] + reflected[..., None] * [0.63, 0.94, 1.0]


def metal_texture(kind):
    """Softbox fill for dark curved surfaces, leaving live specular intact."""
    u = np.arange(512, dtype=np.float32)[None, :] / 512
    v = np.linspace(1.0, 0.0, 256, dtype=np.float32)[:, None]
    theta = u * np.float32(2 * np.pi)

    def lobe(azimuth, width, height, falloff):
        return np.exp((np.cos(theta - azimuth * 2 * np.pi) - 1) / width
                      - ((v - height) / falloff) ** 2)[..., None]

    if kind == "sphere":
        # Overhead strip and two gelled panels reflected around the equator.
        rgb = np.zeros((256, 512, 3), np.float32)
        rgb += np.array([0.028, 0.035, 0.066]) + v[..., None] ** 2 * [0.24, 0.29, 0.33]
        rgb += lobe(0.70, 0.45, 0.81, 0.20) * [0.14, 0.11, 0.105]
        rgb += lobe(0.697, 0.068, 0.71, 0.108) * [0.284, 0.156, 0.063]
        rgb += lobe(0.778, 0.048, 0.606, 0.152) * [0.052, 0.136, 0.388]
        rgb += lobe(0.523, 0.035, 0.71, 0.26) * [0.092, 0.126, 0.205]
        rgb += lobe(0.954, 0.025, 0.65, 0.29) * [0.14, 0.118, 0.1]
        rgb += lobe(0.43, 0.011, 0.6, 0.22) * [0.19, 0.048, 0.006]
    else:
        rgb = np.full((256, 512, 3), [0.045, 0.048, 0.086], np.float32)
        rgb += lobe(0.58, 0.10, 0.8, 0.93) * [0.078, 0.092, 0.18]
        rgb += lobe(0.72, 0.040, 0.59, 0.88) * [0.048, 0.118, 0.315]
        rgb += lobe(0.735, 0.003, 0.48, 0.68) * [0.055, 0.072, 0.089]
        rgb += lobe(0.815, 0.018, 0.41, 0.58) * [0.25, 0.091, 0.032]
        rgb += lobe(0.44, 0.032, 0.45, 0.86) * [0.06, 0.085, 0.156]
    return np.clip(rgb, 0, 1)


def coordinates(image, width, height):
    """Pixel centres, bottom to top in Blender's image buffer."""
    ny, nx = image.shape[:2]
    x = ((np.arange(nx, dtype=np.float32) + 0.5) / nx - 0.5) * width
    y = ((np.arange(ny, dtype=np.float32) + 0.5) / ny - 0.5) * height
    return x[None, :], y[:, None]


def add_light(rgb, falloff, colour):
    rgb += falloff[..., None] * np.asarray(colour, np.float32)


def deck(rgb, daylight=False):
    """Soft contact shading and light spill from the compound's actual emitters."""
    x, y = coordinates(rgb, 52, 48)
    if not daylight:
        rgb *= 1.45
        # Diffuse skylight reflected between buildings.
        rgb += np.array([0.030, 0.038, 0.054], np.float32)
        wash = np.exp(-((x + 19) / 9.0)**2 - ((y + 6.1) / 14.0)**2)
        add_light(rgb, wash, (0.030, 0.042, 0.057))
    for cx, cy, hx, hy in [(-15.1, -17.36, 5, 4.38), (-3.9, -17.36, 5, 4.38),
                           (-19.2, 3.8, 4.4, 3.4), (-7.65, -10.15, 6.4, 0.91),
                           (10.1, -10.05, 7.5, 0.86), (19.6, -15.2, 4.4, 3.8),
                           (10.8, -14.8, 3.4, 2.4), (-14.2, 10.0, 2.78, 2.78)]:
        d = np.hypot(np.maximum(np.abs(x - cx) - hx, 0), np.maximum(np.abs(y - cy) - hy, 0))
        rgb *= (1.0 - (0.51 if daylight else 0.83) * np.exp(-d * 1.64))[..., None]

    if daylight:
        # Keep the white-model contact soft without adding the night gel lights.
        for cx, cy, radius in [(-22.6, -2.85, 1.45), (-20.08, -5.5, 1.48), (5.3, 9.8, 5.15),
                               (17.5, 9.8, 5.35), (-7.5, 13, 2.9), (-3.5, 17.9, 2.5),
                               (22.4, 2, 1.8), (-0.6, -2, 2.1)]:
            d = np.abs(np.hypot(x - cx, y - cy) - radius)
            rgb *= (1.0 - 0.47 * np.exp(-d / 0.64))[..., None]
        return rgb

    blue, amber = (0.002, 0.115, 1.0), (1.0, 0.060, 0.009)
    for cx, cy, radius, colour, power in [
        (-22.6, -2.85, 1.45, blue, 0.96), (-20.08, -5.5, 1.48, amber, 0.85),
        (-12.2, -5.145, 1.48, blue, 0.69), (-4.0, -5.145, 1.48, blue, 0.67),
        (5.8, -5.145, 1.48, amber, 0.65), (14.8, -5.145, 1.48, amber, 0.64),
        (5.3, 9.8, 5.15, blue, 0.36), (17.5, 9.8, 5.35, amber, 0.38),
    ]:
        dx, dy = x - cx, y - cy
        distance = np.hypot(dx, dy) - radius
        bounce = np.exp(-np.abs(distance) / (0.64 + radius * 0.25))
        # Broad reflection towards the south-west viewing aisle.
        across = (dx * 0.789 - dy * 0.614) / radius
        along = -(dx * 0.614 + dy * 0.789) / radius
        gloss = np.exp(-2.2 * across**2 - 0.30 * np.abs(along - 1.4))
        core = np.exp(-11 * across**2 - 0.46 * np.abs(along - 1.0))
        add_light(rgb, power * (bounce * 0.42 + gloss + core * 0.61), colour)
        rgb *= (1.0 - 0.85 * np.exp(-np.abs(distance) * 8.5))[..., None]
    for cx, colour in [(-8.2, blue), (10.6, amber)]:
        d = np.hypot(np.maximum(np.abs(x - cx) - 5.4, 0), y + 2.15)
        add_light(rgb, 0.42 * np.exp(-(d / 2.25)**2), colour)
    for cx in (7.9, 9.4, 10.8, 12.2, 13.7):
        beam = np.exp(-((x - cx - (y + 17.2) * 0.51) / 0.62)**2 - np.abs(y + 17.18) / 2.50)
        add_light(rgb, beam, (0.44, 0.56, 1.0))
    for x0 in (-16.6, -11.8):
        beam = np.exp(-((x - x0) / 1.25)**2 - ((y - 6.5) / 2.38)**2)
        add_light(rgb, beam, (0.17, 0.05, 0.012))
    for wy in (2.1, 5.3):
        pool = np.exp(-((y - wy) / 1.0)**2 - np.abs(x + 23.6) / 1.3)
        add_light(rgb, pool, (0.28, 0.13, 0.011))
    # Vertical streaks from the warm service windows reflected in the deck.
    for wx in (-21.75, -16.65):
        dy = y - 0.4
        mirror = np.exp(-((x - wx - 0.68 * dy) / 0.84)**4 - np.abs(dy) / 2.36)
        add_light(rgb, mirror, (0.35, 0.17, 0.018))
    return rgb


def tank_floor(rgb, width, height, spheres, cylinders):
    """Fade the grid into a steel-blue horizon. Keep every tank grounded."""
    x, y = coordinates(rgb, width, height)
    sky = np.clip((y + 28.0) / 59, 0, 1)
    sky = sky * sky * (3 - 2 * sky)
    rgb *= 0.42
    add_light(rgb, sky, (0.124, 0.147, 0.19))
    rgb += np.array([0.014, 0.019, 0.028], np.float32)
    # The outer disc continues this same gradient outside the tank pad.
    for cx, half_width in [(-12.0, 9.8), (2.8, 2.6), (9.1, 2.6), (19.0, 6.1)]:
        dx = np.maximum(np.abs(x - cx) - half_width, 0)
        shadow = np.exp(-(dx / 1.65)**2 - ((y - 33.3) / 4.5)**2)
        rgb *= (1 - 0.86 * shadow)[..., None]
    for cx in spheres:
        shadow = np.exp(-((x - cx) / 3.55)**2 - ((y - 13.3) / 3.9)**2)
        reflection = np.exp(-((x - cx) / 3.04)**4 - ((y - 7.3) / 5.6)**2)
        rgb *= ((1 - 0.92 * shadow) * (1 - 0.94 * reflection))[..., None]
        # Each 72 cm footing has a dark contact and a soft reflected post.
        # Only evaluate the small patch around each pad in the 2K atlas.
        for phi in np.arange(6) * np.pi / 3:
            px, py = cx + 3.168 * np.cos(phi), 13.5 + 3.168 * np.sin(phi)
            left, right = np.searchsorted(x[0], [px - 2, px + 2])
            bottom, top = np.searchsorted(y[:, 0], [py - 7, py + 2])
            dx = x[:, left:right] - px
            dy = y[bottom:top] - py
            contact = np.exp(-((dx / 0.64)**2 + (dy / 0.54)**2))
            mirror = np.exp(-((dx / 0.23)**2 + ((dy + 1.15) / 2.28)**2))
            rgb[bottom:top, left:right] *= ((1 - 0.88 * contact) * (1 - 0.67 * mirror))[..., None]
    for cx in cylinders:
        distance = np.hypot(x - cx, y + 16.8) - 2.9
        reflection = np.exp(-((x - cx) / 2.91)**6 - ((y + 19.8) / 7.4)**2)
        rgb *= ((1 - 0.96 * np.exp(-np.abs(distance) * 1.75)) * (1 - 0.96 * reflection))[..., None]
    for cx, cy in [(-23, -16.8), (22.7, -12.1), (27.1, -12.1), (22.7, -16.5), (27.1, -16.5)]:
        shadow = np.exp(-((x - cx) / 2.3)**2 - ((y - cy + 0.75) / 4.0)**2)
        rgb *= (1 - 0.85 * shadow)[..., None]
    for cx, cy, radius, colour, strength in [
        (-8.4, -16.8, 2.86, (0.0, 0.09, 1.0), 0.38),
        (5.8, -16.8, 2.86, (1.0, 0.074, 0.008), 0.32),
        (-3.5, 13.5, 3.25, (1.0, 0.115, 0.024), 0.32),
        (2.8, 34.0, 2.28, (0.018, 0.27, 1.0), 0.20),
    ]:
        dx, dy = x - cx, y - cy
        d = np.maximum(np.hypot(dx, dy) - radius, 0.0)
        width = radius * 0.83 + np.abs(dy) * 0.072
        longitudinal = np.exp(-np.abs(dy + radius) / 4.7)
        gloss = longitudinal * np.exp(-(dx / width)**4)
        bounce = np.exp(-d / 1.7)
        add_light(rgb, strength * (0.68 * gloss + 0.28 * bounce), colour)
    return rgb


def approach(rgb, size):
    """Road-edge falloff, contact darkening and a grazing wash beyond the gate."""
    x, y = coordinates(rgb, size, size)
    # Keep all corrections local: edge texels must still match the horizon skirt.
    yard = np.exp(-np.square((x - 1) / 92) - np.square((y - 1) / 83))
    add_light(rgb, yard, (0.024, 0.033, 0.046))
    add_light(rgb, np.exp(-((x + 16) / 62)**2 - ((y - 54) / 32)**2), (0.040, 0.051, 0.068))
    # The blue light behind the vessels belongs to the dock and riverbank.
    # Put it below the machinery, leaving the black point of the tanks intact.
    dock = np.exp(-((x - 12) / 78)**4 - ((y - 59) / 39)**2)
    add_light(rgb, dock, (0.078, 0.132, 0.211))
    add_light(rgb, np.exp(-((x - 59) / 32)**2 - (y / 54)**2), (0.074, 0.096, 0.14))
    add_light(rgb, np.exp(-((x + 35) / 19)**2 - ((y - 8) / 31)**2), (0.039, 0.058, 0.080))
    # Let the low sky reflect in the far ground, maintaining a common
    # border colour with the circular horizon skirt in low camera presets.
    distance = np.hypot(x, y)
    horizon = np.clip((distance - 72) / 91, 0.0, 1.0)
    horizon = (horizon**2 * (3.0 - 2.0 * horizon))[..., None]
    rgb[:] = rgb * (1.0 - horizon) + horizon * np.array([0.083, 0.132, 0.211], np.float32)
    add_light(rgb, np.exp(-((x - 17) / 61)**4 - ((y - 75) / 29)**2), (0.062, 0.084, 0.127))
    footprint = np.maximum(np.abs(x) - 26.2, np.abs(y) - 24.2)
    rgb *= (1.0 - 0.85 * np.exp(-np.abs(footprint) / 0.87))[..., None]
    add_light(rgb, np.exp(-np.abs(footprint - 0.45) / 0.82), (0.026, 0.016, 0.008))
    for cx, cy, hx, hy in [(54, 20.6, 4.6, 8.25), (54, 2.6, 4.6, 8.25),
                           (46.55, -14.4, 3.9, 6.3), (17.5, 48, 11.5, 8.75),
                           (-13, 50.5, 9.5, 10.5)]:
        dist = np.hypot(np.maximum(np.abs(x - cx) - hx, 0), np.maximum(np.abs(y - cy) - hy, 0))
        rgb *= (1.0 - 0.91 * np.exp(-dist * 0.68))[..., None]
        reflection = np.exp(-((x - cx + 1.4) / (1.1 * hx))**6 - ((y - cy + hy) / (0.67 * hy))**4)
        rgb *= (1.0 - 0.64 * reflection)[..., None]
    for cx in (5.9, 8.4, 14.1):
        dx, dy = x - cx, y + 24.0
        shade = np.exp(-((dx + 0.52) / 1.22)**2 - ((dy + 2.30) / 2.88)**2)
        rgb *= (1.0 - 0.84 * shade)[..., None]
    beam = np.exp(-((x - 11.5) / 2.4)**2 - ((y + 24) / 3.6)**2)
    add_light(rgb, beam, (0.011, 0.035, 0.165))
    return rgb


def foothills(rgb, terrain, ground, size):
    """Match each ridge to the floor at its actual intersection height.

    Each item holds the UV rectangle, footprint and Z samples of one island.
    The lightmap and UVs use the same bottom-up orientation.
    """
    h, w = rgb.shape[:2]
    for bounds, footprint, heights in terrain:
        u0, v0, u1, v1 = bounds
        cx, cy, rx, ry = footprint
        i, j = int(u0 * w), int(v0 * h)
        block = rgb[j:int(v1 * h) + 1, i:int(u1 * w) + 1]
        u = np.clip(((np.arange(block.shape[1]) + i + 0.5) / w - u0) / (u1 - u0), 0, 1)
        v = np.clip(((np.arange(block.shape[0]) + j + 0.5) / h - v0) / (v1 - v0), 0, 1)
        # Bilinear reconstruction from the same grid used to mesh this ridge.
        x = u * (heights.shape[1] - 1)
        y = v * (heights.shape[0] - 1)
        ix = np.minimum(x.astype(int), heights.shape[1] - 2)
        iy = np.minimum(y.astype(int), heights.shape[0] - 2)
        columns = heights[:, ix] + np.diff(heights, axis=1)[:, ix] * (x - ix)
        height = columns[iy] + (columns[iy + 1] - columns[iy]) * (y - iy)[:, None]
        # Fetch the underlying world-space light, including terrain shadows.
        gx = ((0.5 + (cx + (2 * u - 1) * rx) / size) * ground.shape[1]).astype(int)
        gy = ((0.5 + (cy + (2 * v - 1) * ry) / size) * ground.shape[0]).astype(int)
        apron = ground[np.ix_(gy.clip(0, ground.shape[0] - 1), gx.clip(0, ground.shape[1] - 1))]
        # Directional grazing light picks out the rock faces, independently
        # from the distance fog which is applied later by the browser.
        dy, dx = np.gradient(height, 2 * ry / block.shape[0], 2 * rx / block.shape[1])
        rim = np.maximum(0, (0.70 * dx - 0.66 * dy + 0.19) / np.sqrt(1 + dx*dx + dy*dy))
        add_light(block, rim**2 * np.clip(height / 2.7, 0, 1), (0.125, 0.181, 0.294))
        blend = np.exp(-np.maximum(height, 0.0) / 1.32)[..., None]
        block[:] = block * (1 - blend) + apron * blend
    return rgb
