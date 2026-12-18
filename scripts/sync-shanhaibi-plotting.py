#!/usr/bin/env python3
"""
Sync all 261 ShanHaiBi v4.7.14 标绘 (Plotting) thumbnails, textures, compact GLBs,
and exact preset metadata locally into `backend\u200c/kits/plotting/` and
`backend\u200c/editor/src/lib/twin3dPlottingCatalogData.ts`.
"""
from __future__ import annotations

import concurrent.futures
import hashlib
import io
import json
import os
import re
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image, features

if not features.check("webp"):
    raise RuntimeError("Pillow WebP support is required")

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
PLOTTING_DIR = BACKEND_DIR / "kits" / "plotting"
THUMBS_DIR = PLOTTING_DIR / "thumbs"
TEXTURES_DIR = PLOTTING_DIR / "textures"
MODELS_DIR = PLOTTING_DIR / "models"
OUTPUT_TS = BACKEND_DIR / "editor" / "src" / "lib" / "twin3dPlottingCatalogData.ts"

STEP_56_PATH = Path(
    "/Users/joe/.gemini/antigravity/brain/bdc2d4ce-e7bc-40fe-81b5-67b42a4875f6/.system_generated/steps/56/output.txt"
)
STEP_59_PATH = Path(
    "/Users/joe/.gemini/antigravity/brain/bdc2d4ce-e7bc-40fe-81b5-67b42a4875f6/.system_generated/steps/59/output.txt"
)

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    "Referer": "https://workspace.shanhaibi.com/",
}

MAX_TEXTURE_DIM = 1024
MAX_GLB_BYTES = 2 * 1024 * 1024
MAX_VIDEO_FALLBACK = "/kits/assets/ada3991bd3be8ba62eb7f75808e3a9f367a3422b69d5a00c37d274ffe41a18a6.mp4"

CATEGORY_PREFIX = {
    "标记": ("mk", "marker-manager-v2", "marker"),
    "飞线": ("fl", "flyline-manager", "flyline"),
    "电子围栏": ("fn", "fence-manager", "fence"),
    "管道": ("tb", "tube-marker-manager", "pipeline"),
    "流光": ("lt", "light-trail-manager", "streamer"),
    "多边形": ("pg", "polygon-manager", "polygon"),
    "热力图": ("hm", "heatmap", "heatmap"),
}

MILITARY_BUILTINS = [
    ("3d-plot-mil-attack", "攻击箭头", "military-attack-arrow", "2e402660/city-builder/static/images/pieces/plot/military/attack-arrow.jpg"),
    ("3d-plot-mil-swallow", "燕尾攻击箭头", "military-attack-arrow-yw", "2e402660/city-builder/static/images/pieces/plot/military/attack-arrow-yw.jpg"),
    ("3d-plot-mil-flat", "平尾攻击箭头", "military-attack-arrow-pw", "2e402660/city-builder/static/images/pieces/plot/military/attack-arrow-pw.jpg"),
    ("3d-plot-mil-straight", "粗直箭头", "military-fine-arrow", "2e402660/city-builder/static/images/pieces/plot/military/fine-arrow.jpg"),
    ("3d-plot-mil-swallow-straight", "燕尾直箭头", "military-fine-arrow-yw", "2e402660/city-builder/static/images/pieces/plot/military/fine-arrow-yw.jpg"),
    ("3d-plot-mil-single", "粗单尖直箭头", "military-straight-arrow", "2e402660/city-builder/static/images/pieces/plot/military/straight-arrow.jpg"),
    ("3d-plot-mil-pincer", "钳击箭头", "military-double-arrow", "2e402660/city-builder/static/images/pieces/plot/military/double-arrow.jpg"),
    ("3d-plot-mil-closed", "闭合曲面", "military-close-curve", "2e402660/city-builder/static/images/pieces/plot/military/close-curve.jpg"),
    ("3d-plot-mil-assembly", "集结地", "military-gathering-place", "2e402660/city-builder/static/images/pieces/plot/military/gathering-place.jpg"),
]


def load_json_from_step(path: Path) -> Any:
    txt = path.read_text(encoding="utf-8")
    m = re.search(r"```json\n(.*)\n```", txt, re.S)
    if not m:
        raise ValueError(f"Could not locate JSON block in {path}")
    return json.loads(m.group(1))


def fetch_bytes(url: str, retries: int = 3, timeout: int = 25) -> bytes:
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as err:  # noqa: BLE001
            last_err = err
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"Failed fetching {url}: {last_err}")


def save_thumbnail_webp(raw: bytes, dest: Path) -> str:
    img = Image.open(io.BytesIO(raw))
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    img = img.convert("RGBA" if has_alpha else "RGB")
    w, h = img.size
    if max(w, h) < 180 and max(w, h) > 0:
        scale = min(2.0, 284.0 / max(w, h))
        nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
        img = img.resize((nw, nh), Image.Resampling.LANCZOS)
    elif max(w, h) > 360:
        img.thumbnail((360, 360), Image.Resampling.LANCZOS)

    # Compute fallback dominant hex from center region
    sample = img.convert("RGBA").resize((16, 16), Image.Resampling.BILINEAR)
    pixels = [
        (r, g, b)
        for (r, g, b, a) in sample.getdata()
        if a > 32 and (r + g + b) > 36
    ]
    if not pixels:
        fallback_hex = "#38bdf8"
    else:
        r_avg = sum(p[0] for p in pixels) // len(pixels)
        g_avg = sum(p[1] for p in pixels) // len(pixels)
        b_avg = sum(p[2] for p in pixels) // len(pixels)
        fallback_hex = f"#{r_avg:02x}{g_avg:02x}{b_avg:02x}"

    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, format="WEBP", quality=90, method=6)
    return fallback_hex


def save_texture_webp(raw: bytes) -> str | None:
    try:
        img = Image.open(io.BytesIO(raw))
    except Exception:  # noqa: BLE001
        return None
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    img = img.convert("RGBA" if has_alpha else "RGB")
    if max(img.size) > MAX_TEXTURE_DIM:
        img.thumbnail((MAX_TEXTURE_DIM, MAX_TEXTURE_DIM), Image.Resampling.LANCZOS)
    sha16 = hashlib.sha256(raw).hexdigest()[:16]
    dest = TEXTURES_DIR / f"{sha16}.webp"
    if not dest.exists():
        TEXTURES_DIR.mkdir(parents=True, exist_ok=True)
        img.save(dest, format="WEBP", quality=88, method=5)
    return f"/kits/plotting/textures/{sha16}.webp"


def save_glb_model(raw: bytes) -> str | None:
    if len(raw) > MAX_GLB_BYTES or len(raw) < 12:
        return None
    # Normalize custom obj3 header to standard glTF magic if needed
    payload = raw
    if raw[:4] == b"obj3":
        payload = b"glTF" + raw[4:]
    if payload[:4] != b"glTF":
        return None
    sha16 = hashlib.sha256(payload).hexdigest()[:16]
    dest = MODELS_DIR / f"{sha16}.glb"
    if not dest.exists():
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(payload)
    return f"/kits/plotting/models/{sha16}.glb"


def parse_css_color_to_hex(raw: str, fallback: str = "#ffffff") -> str:
    if not isinstance(raw, str):
        return fallback
    s = raw.strip()
    if s.startswith("#"):
        h = s[1:]
        if len(h) == 6:
            return f"#{h.lower()}"
        if len(h) == 8:
            return f"#{h.lower()}"
        if len(h) == 3:
            return "#" + "".join(c * 2 for c in h.lower())
        return fallback
    m = re.match(
        r"rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)",
        s,
        re.I,
    )
    if not m:
        return fallback
    r = max(0, min(255, round(float(m.group(1)))))
    g = max(0, min(255, round(float(m.group(2)))))
    b = max(0, min(255, round(float(m.group(3)))))
    a_str = m.group(4)
    if a_str is None:
        return f"#{r:02x}{g:02x}{b:02x}"
    a = max(0, min(255, round(float(a_str) * 255)))
    return f"#{r:02x}{g:02x}{b:02x}{a:02x}"


def parse_gradient_stops(raw: Any) -> list[str]:
    if not isinstance(raw, dict):
        return []
    colors = raw.get("colors")
    if not isinstance(colors, list):
        return []
    stops: list[tuple[float, str]] = []
    for entry in colors:
        if not isinstance(entry, dict):
            continue
        pos_raw = entry.get("position", 0)
        try:
            pos = float(pos_raw)
        except (TypeError, ValueError):
            pos = 0.0
        if pos > 1.0:
            pos = pos / 100.0
        pos = max(0.0, min(1.0, round(pos, 3)))
        hex_col = parse_css_color_to_hex(str(entry.get("color", "#ffffff")))
        stops.append((pos, hex_col))
    stops.sort(key=lambda t: t[0])
    return [f"{pos}|{col}" for pos, col in stops]


def as_float(val: Any, default: float | None = None) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return float(val)
    if isinstance(val, str):
        try:
            return float(val.strip())
        except ValueError:
            return default
    return default


def as_bool(val: Any, default: bool | None = None) -> bool | None:
    if isinstance(val, bool):
        return val
    return default


def as_vec2(val: Any) -> list[float] | None:
    if isinstance(val, list) and len(val) >= 2:
        a, b = as_float(val[0]), as_float(val[1])
        if a is not None and b is not None:
            return [round(a, 4), round(b, 4)]
    return None


def as_vec3(val: Any) -> list[float] | None:
    if isinstance(val, list) and len(val) >= 3:
        a, b, c = as_float(val[0]), as_float(val[1]), as_float(val[2])
        if a is not None and b is not None and c is not None:
            return [round(a, 4), round(b, 4), round(c, 4)]
    return None


def resolve_archive_asset(
    zf: zipfile.ZipFile,
    name_map: dict[str, str],
    field_val: Any,
    fallback_image_url: str | None = None,
) -> tuple[str | None, str]:
    """Resolve an archive file field to (local_url, kind: 'image'|'glb'|'video'|'none')."""
    rel: str | None = None
    if isinstance(field_val, dict):
        rel = field_val.get("relativePath")
    elif isinstance(field_val, str) and field_val not in ("", "gltf-template"):
        rel = field_val
    if not rel or not isinstance(rel, str):
        return (None, "none")

    norm = rel.lstrip("./")
    actual = name_map.get(norm) or name_map.get(norm.lower())
    if not actual:
        # Try basename match
        base = os.path.basename(norm).lower()
        for k, v in name_map.items():
            if os.path.basename(k).lower() == base:
                actual = v
                break
    if not actual:
        return (None, "none")

    lower = actual.lower()
    raw = zf.read(actual)
    if lower.endswith(".glb") or lower.endswith(".obj3"):
        url = save_glb_model(raw)
        return (url, "glb" if url else "none")
    if lower.endswith((".m.dv", ".mp4", ".webm")):
        return (fallback_image_url or MAX_VIDEO_FALLBACK, "video")
    url = save_texture_webp(raw)
    return (url, "image" if url else "none")


def extract_plotting_options(
    category: str,
    item: dict[str, Any],
    zf: zipfile.ZipFile,
    thumb_url: str,
) -> tuple[str, list[str], dict[str, Any]]:
    names = zf.namelist()
    name_map: dict[str, str] = {}
    for n in names:
        name_map[n] = n
        name_map[n.lower()] = n

    index_json: dict[str, Any] = {}
    meta_json: dict[str, Any] = {}
    if "index.json" in name_map:
        index_json = json.loads(zf.read(name_map["index.json"]).decode("utf-8", errors="replace"))
    if "meta.json" in name_map:
        meta_json = json.loads(zf.read(name_map["meta.json"]).decode("utf-8", errors="replace"))

    _, default_piece_type, _ = CATEGORY_PREFIX[category]
    piece_type = str(index_json.get("type") or default_piece_type)
    raw_opts = index_json.get("options")
    opts = raw_opts if isinstance(raw_opts, dict) else {}
    placement = meta_json.get("placementMode") or item.get("placementMode") or ["direct"]
    if not isinstance(placement, list):
        placement = [str(placement)]

    extracted: dict[str, Any] = {}

    # Shared texture/color/material options for plotting managers & heatmap
    for tex_key, out_key in [
        ("albedo-texture", "baseTextureUrl"),
        ("emissive-texture", "emissiveTextureUrl"),
        ("opacity-texture", "alphaTextureUrl"),
        ("metallic-texture", "roughMetalTextureUrl"),
        ("bump-texture", "bumpTextureUrl"),
        ("tube-emissive-texture", "tubeEmissiveTextureUrl"),
    ]:
        if tex_key in opts:
            url, kind = resolve_archive_asset(zf, name_map, opts.get(tex_key), thumb_url)
            if url:
                extracted[out_key] = url
                if kind == "video":
                    extracted[f"{out_key}IsVideo"] = True

    if "albedo-color" in opts:
        extracted["color"] = parse_css_color_to_hex(str(opts["albedo-color"]))
    if "emissive-color" in opts:
        extracted["emissiveColor"] = parse_css_color_to_hex(str(opts["emissive-color"]))
    if "outline-color" in opts:
        extracted["outlineColor"] = parse_css_color_to_hex(str(opts["outline-color"]))

    uv_scale = as_vec2(opts.get("albedo-texture-uvScale"))
    if uv_scale:
        extracted["albedoUvScale"] = uv_scale
    em_uv_scale = as_vec2(opts.get("emissive-texture-uvScale"))
    if em_uv_scale:
        extracted["emissiveUvScale"] = em_uv_scale

    for src_k, dst_k in [
        ("albedo-texture-level", "albedoLevel"),
        ("emissive-intensity", "emissiveIntensity"),
        ("animation-speed", "uvSpeed"),
        ("animation-emissiveTexture-speed", "emissiveUvSpeed"),
        ("flyline-size", "thickness"),
        ("flyline-y", "yOffset"),
        ("flyline-tessellation", "tessellation"),
        ("fence-height", "height"),
        ("fence-y", "yOffset"),
        ("tube-size", "pipeRadius"),
        ("tube-y", "pipeYOffset"),
        ("tube-radius", "radius"),
        ("light-width", "width"),
        ("light-speed", "speed"),
        ("light-smooth", "smoothness"),
        ("polygon-thickness", "thickness"),
        ("polygon-y", "polygonY"),
        ("opacity", "opacity"),
        ("heatmap-circle-size", "radius"),
        ("heatmap-level", "intensity"),
        ("heatmap-scale", "precision"),
        ("heatmap-circle-blur", "circleBlur"),
        ("heatmap-max-height", "maxHeight"),
        ("heatmap-divisions", "divisions"),
        ("heatmap-bar-size", "barSize"),
        ("heatmap-bar-min-height", "barMinHeight"),
        ("heatmap-bar-max-height", "barMaxHeight"),
        ("heatmap-bar-bloom-weight", "barBloomWeight"),
        ("heatmap-bar-gradient-weight", "barGradientWeight"),
        ("max-value-multiplier", "maxValueMultiplier"),
    ]:
        val = as_float(opts.get(src_k))
        if val is not None:
            extracted[dst_k] = round(val, 4)

    for src_k, dst_k in [
        ("straight-flyline", "straight"),
        ("straight-fence", "straight"),
        ("fenceTube", "hasPipe"),
        ("connect-tube", "connectSegments"),
        ("curve-polygon", "curved"),
        ("light-stright-trail", "straight"),
        ("albedo-texture-has-alpha", "hasAlpha"),
        ("play-animation", "playAnimation"),
        ("animation-loop", "animationLoop"),
        ("play-emissiveTexture-animation", "playEmissiveAnimation"),
        ("emissive-at-night", "emissiveAtNight"),
        ("disableLighting", "disableLighting"),
        ("unlit", "unlit"),
        ("heatmap-wireframe", "wireframe"),
        ("show-at-night", "showAtNight"),
    ]:
        bval = as_bool(opts.get(src_k))
        if bval is not None:
            extracted[dst_k] = bval

    for vec_src, vec_dst in [
        ("offset", "offset"),
        ("tube-offset", "offset"),
        ("fence-offset", "offset"),
        ("polygon-offset", "offset"),
        ("position-offset", "positionOffset"),
    ]:
        v3 = as_vec3(opts.get(vec_src))
        if v3:
            extracted[vec_dst] = v3

    if isinstance(opts.get("light-direction"), str):
        extracted["direction"] = opts["light-direction"]
    if isinstance(opts.get("texture-type"), str):
        extracted["textureType"] = opts["texture-type"]
    if isinstance(opts.get("animation-direction"), str):
        extracted["animationDirection"] = opts["animation-direction"]
    if isinstance(opts.get("render-mode"), str):
        extracted["mode"] = "bar3d" if opts["render-mode"] == "bar" else "heatmap"
    if "opacity-texture-transparency-mode" in opts:
        extracted["transparencyMode"] = str(opts["opacity-texture-transparency-mode"])

    for grad_src in ("light-colors", "heatmap-circle-color"):
        if grad_src in opts:
            stops = parse_gradient_stops(opts[grad_src])
            if stops:
                extracted["gradientColors"] = stops

    # Extract multi-state marker appearance cluster
    if category == "标记":
        cluster = opts.get("mark-style-cluster")
        states_meta = index_json.get("states") if isinstance(index_json.get("states"), list) else []
        state_name_by_id: dict[str, str] = {}
        for st in states_meta:
            if isinstance(st, dict) and st.get("uid"):
                state_name_by_id[str(st["uid"])] = str(st.get("name") or st["uid"])

        if isinstance(cluster, dict):
            indexes = cluster.get("indexes") or []
            marker_states: list[dict[str, Any]] = []
            for idx_i, state_key in enumerate(indexes):
                entry = cluster.get(state_key)
                if not isinstance(entry, dict):
                    continue
                body_kind = 0
                body_url: str | None = None
                tex_val = entry.get("mark-texture")
                if tex_val == "gltf-template" and isinstance(entry.get("template-soul"), dict):
                    soul = entry["template-soul"]
                    model_opt = (soul.get("options") or {}).get("model")
                    resolved_glb, kind = resolve_archive_asset(zf, name_map, model_opt)
                    if resolved_glb and kind == "glb":
                        body_kind = 1
                        body_url = resolved_glb
                elif tex_val:
                    resolved_tex, kind = resolve_archive_asset(zf, name_map, tex_val, thumb_url)
                    if resolved_tex:
                        body_kind = 2 if kind == "video" else 0
                        body_url = resolved_tex

                # Extract marker face mode / size / text settings from default state
                if idx_i == 0:
                    if isinstance(entry.get("mark-face-mode"), str):
                        extracted["faceMode"] = entry["mark-face-mode"]
                    ms = as_vec2(entry.get("mark-size"))
                    if ms:
                        extracted["markSize"] = ms
                    mo = as_vec3(entry.get("mark-offset"))
                    if mo:
                        extracted["markOffset"] = mo
                    if "mark-material-unlit" in entry:
                        extracted["selfLit"] = bool(entry["mark-material-unlit"])
                    if "mark-material-disableLighting" in entry:
                        extracted["disableLighting"] = bool(entry["mark-material-disableLighting"])

                marker_states.append(
                    {
                        "stateId": "default" if state_key == "idx-default" else str(state_key),
                        "label": "默认状态" if state_key == "idx-default" else state_name_by_id.get(str(state_key), f"状态{idx_i + 1}"),
                        "bodyKind": body_kind,
                        "bodyUrl": body_url or thumb_url,
                        "textColor": parse_css_color_to_hex(str(entry.get("mark-text-color", "#ffffff"))),
                        "textSize": as_float(entry.get("mark-text-font-size-v1") or entry.get("mark-text-font-size"), 14.0) or 14.0,
                    }
                )
            if marker_states:
                extracted["states"] = marker_states

    return piece_type, [str(p) for p in placement], extracted


def process_api_item(args: tuple[str, int, dict[str, Any]]) -> dict[str, Any]:
    category, idx, item = args
    prefix, _, node_kind = CATEGORY_PREFIX[category]
    if category == "标记":
        slug = f"3d-plot-{prefix}-{idx:03d}-{item['id'][:8]}"
    else:
        slug = f"3d-plot-{prefix}-{idx:02d}"

    thumb_path = THUMBS_DIR / f"{slug}.webp"
    thumb_url = f"/kits/plotting/thumbs/{slug}.webp"
    raw_thumb = fetch_bytes(item["coverImage"])
    fallback_hex = save_thumbnail_webp(raw_thumb, thumb_path)

    raw_archive = fetch_bytes(item["url"])
    with zipfile.ZipFile(io.BytesIO(raw_archive)) as zf:
        piece_type, placement_mode, options = extract_plotting_options(
            category, item, zf, thumb_url
        )

    # Heatmap bar presets from API ("热力图-点阵", "热力图-立住") may omit render-mode if default
    if category == "热力图" and item["name"] in ("热力图-点阵", "热力图-立住"):
        options.setdefault("mode", "bar3d")

    return {
        "slug": slug,
        "remoteId": item["id"],
        "name": item["name"],
        "subCategory": category,
        "categoryTags": item.get("categoryTags") or [],
        "vip": item.get("minPlan") == "BUSINESS",
        "minPlan": item.get("minPlan"),
        "pieceType": piece_type,
        "nodeKind": node_kind,
        "placementMode": placement_mode,
        "thumbnailUrl": thumb_url,
        "fallbackHex": fallback_hex,
        "options": options,
    }


def process_builtin_items() -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    # 1. 视频融合: 投影视频融合
    vf_slug = "3d-plot-video-projection"
    vf_raw = fetch_bytes(
        "https://workspace.shanhaibi.com/2e402660/city-builder/static/images/pieces/plot/video-fusion.png"
    )
    vf_hex = save_thumbnail_webp(vf_raw, THUMBS_DIR / f"{vf_slug}.webp")
    results.append(
        {
            "slug": vf_slug,
            "remoteId": "builtin-projector-video-fusion",
            "name": "投影视频融合",
            "subCategory": "视频融合",
            "categoryTags": [],
            "vip": False,
            "minPlan": None,
            "pieceType": "fusion-manager-v2",
            "nodeKind": "videoFusion",
            "placementMode": ["point"],
            "thumbnailUrl": f"/kits/plotting/thumbs/{vf_slug}.webp",
            "fallbackHex": vf_hex,
            "options": {
                "kind": "projection",
                "videoUrl": MAX_VIDEO_FALLBACK,
                "fov": 0.8,
                "videoSize": [1920, 1080],
                "zDistance": [1, 10000],
                "zBias": 1,
                "alpha": 1,
                "protocolType": "local",
            },
        }
    )

    # 2. 军事标绘: 9 official symbols
    for slug, name, piece_type, rel_img in MILITARY_BUILTINS:
        raw = fetch_bytes(f"https://workspace.shanhaibi.com/{rel_img}")
        hex_col = save_thumbnail_webp(raw, THUMBS_DIR / f"{slug}.webp")
        results.append(
            {
                "slug": slug,
                "remoteId": f"builtin-{piece_type}",
                "name": name,
                "subCategory": "军事标绘",
                "categoryTags": [],
                "vip": False,
                "minPlan": None,
                "pieceType": piece_type,
                "nodeKind": "militaryPlot",
                "placementMode": ["point"],
                "thumbnailUrl": f"/kits/plotting/thumbs/{slug}.webp",
                "fallbackHex": hex_col,
                "options": {
                    "symbolKind": piece_type,
                    "clampToGround": True,
                    "solidHeight": 0,
                    "fillColor": "#ef444466",
                    "outlineColor": "#ef4444",
                    "activeOutlineColor": "#facc15",
                    "outlineWidth": 2,
                },
            }
        )
    return results


def main() -> None:
    PLOTTING_DIR.mkdir(parents=True, exist_ok=True)
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)
    TEXTURES_DIR.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)

    api_cats = load_json_from_step(STEP_56_PATH)
    dom_data = load_json_from_step(STEP_59_PATH)

    tasks: list[tuple[str, int, dict[str, Any]]] = []
    for cat in api_cats:
        c_name = cat["category"]
        for i, item in enumerate(cat["models"], start=1):
            tasks.append((c_name, i, item))

    print(f"Syncing {len(tasks)} API plotting items + {len(MILITARY_BUILTINS) + 1} built-ins...")
    entries_by_key: dict[tuple[str, int], dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        future_map = {pool.submit(process_api_item, t): (t[0], t[1]) for t in tasks}
        done = 0
        for fut in concurrent.futures.as_completed(future_map):
            key = future_map[fut]
            entries_by_key[key] = fut.result()
            done += 1
            if done % 50 == 0 or done == len(tasks):
                print(f"  Progress: {done}/{len(tasks)}")

    ordered_entries: list[dict[str, Any]] = [entries_by_key[(t[0], t[1])] for t in tasks]
    ordered_entries.extend(process_builtin_items())

    # Validate exact counts against live DOM sweep
    assert len(ordered_entries) == 261, f"Expected 261 entries, got {len(ordered_entries)}"
    for sub in ["标记", "飞线", "电子围栏", "管道", "流光", "多边形", "热力图", "视频融合", "军事标绘"]:
        expected_cnt = dom_data[sub]["count"]
        actual_cnt = sum(1 for e in ordered_entries if e["subCategory"] == sub)
        assert actual_cnt == expected_cnt, f"{sub}: expected {expected_cnt}, got {actual_cnt}"

    # Verify every thumbnail exists & is valid WebP
    for e in ordered_entries:
        rel = e["thumbnailUrl"].removeprefix("/kits/")
        disk = BACKEND_DIR / "kits" / rel
        assert disk.exists() and disk.stat().st_size > 200, f"Missing thumb {disk}"

    ts_header = '''/**
 * Synced official Shanhaibi (山海鲸 v4.7.14) 261-item 标绘 (Plotting) catalog data & preset builder.
 * Generated from live ShanHaiBi plotting API & city-builder built-in catalog;
 * all thumbnails, textures, and compact GLBs live under `/kits/plotting/`.
 */
import type { Twin3DPreset } from "@/lib/editorTypes"
import type { TwinVector3 } from "@/lib/twinSceneTypes"

export type SyncedPlottingCatalogEntry = {
  slug: string
  remoteId: string
  name: string
  subCategory: string
  categoryTags: readonly string[]
  vip: boolean
  minPlan: string | null
  pieceType: string
  nodeKind:
    | "marker"
    | "flyline"
    | "fence"
    | "pipeline"
    | "streamer"
    | "polygon"
    | "heatmap"
    | "videoFusion"
    | "militaryPlot"
  placementMode: readonly string[]
  thumbnailUrl: string
  fallbackHex: string
  options: Record<string, unknown>
}

export const SHANHAIBI_SYNCED_PLOTTING: readonly SyncedPlottingCatalogEntry[] = '''

    ts_footer = '''

function unitColorFromHex(hex: string): TwinVector3 {
  const clean = hex.replace(/^#/, "")
  if (clean.length < 6) return [0.22, 0.72, 0.96]
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  if (![r, g, b].every(Number.isFinite)) return [0.22, 0.72, 0.96]
  return [Number(r.toFixed(3)), Number(g.toFixed(3)), Number(b.toFixed(3))]
}

function defaultSizeForCategory(subCategory: string, mode?: unknown): TwinVector3 {
  switch (subCategory) {
    case "标记":
      return [0.8, 1.8, 0.8]
    case "飞线":
      return [4.5, 1.4, 2.5]
    case "电子围栏":
      return [4.0, 1.5, 4.0]
    case "管道":
      return [5.0, 0.6, 2.0]
    case "流光":
      return [5.0, 0.2, 1.2]
    case "多边形":
      return [3.6, 0.25, 3.6]
    case "热力图":
      return [4.5, mode === "bar3d" ? 1.8 : 0.8, 4.5]
    case "视频融合":
      return [3.2, 2.0, 3.2]
    case "军事标绘":
    default:
      return [4.0, 0.25, 2.5]
  }
}

export function buildSyncedPlottingPresets(): Twin3DPreset[] {
  return SHANHAIBI_SYNCED_PLOTTING.map((entry): Twin3DPreset => {
    const firstTag = entry.categoryTags[0]
    return {
      id: entry.slug,
      name: entry.name,
      category: "3d",
      twinCategory: "marker",
      subCategory: entry.subCategory,
      ...(firstTag ? { tertiaryTag: firstTag } : {}),
      ...(entry.categoryTags.length > 0 ? { tertiaryTags: entry.categoryTags } : {}),
      themes: ["dark", "light", "asset"],
      description: `${entry.subCategory}预设（${entry.name}）`,
      defaultSize2D: [240, 200, 1],
      defaultSize3D: defaultSizeForCategory(entry.subCategory, entry.options.mode),
      defaultColor: unitColorFromHex(entry.fallbackHex),
      thumbnailUrl: entry.thumbnailUrl,
      accentColor: entry.fallbackHex,
      itemKind: "node",
      nodeKind: entry.nodeKind,
      nodeProps: {
        ...entry.options,
        kitPieceType: entry.pieceType,
        plottingCategory: entry.subCategory,
        placementMode: [...entry.placementMode],
        ...(entry.vip ? { vipBadge: true } : {}),
      },
      tags: ["标绘", entry.subCategory, ...entry.categoryTags, entry.name, entry.pieceType],
    }
  })
}
'''

    payload_json = json.dumps(ordered_entries, ensure_ascii=False, indent=2)
    OUTPUT_TS.write_text(f"{ts_header}{payload_json}\n{ts_footer}", encoding="utf-8")

    tex_cnt = len(list(TEXTURES_DIR.glob("*.webp")))
    glb_cnt = len(list(MODELS_DIR.glob("*.glb")))
    thumb_cnt = len(list(THUMBS_DIR.glob("*.webp")))
    print(f"Done! Wrote {OUTPUT_TS}")
    print(f"  thumbs={thumb_cnt}, textures={tex_cnt}, models={glb_cnt}")


if __name__ == "__main__":
    main()
