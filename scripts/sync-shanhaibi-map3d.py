#!/usr/bin/env python3
"""
Sync all 71 ShanHaiBi v4.7.14 模型 > 3D地图 (34 写实风 + 37 科技风) preview thumbnails
into `backend\u200c/kits/map3d/thumbs/` and generate
`backend\u200c/editor/src/lib/twin3dMapCatalogData.ts` with exact names, display order,
style tags, geographic coordinates, and administrative sub-regions.
"""
from __future__ import annotations

import concurrent.futures
import io
import json
import math
import time
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image, features

if not features.check("webp"):
    raise RuntimeError("Pillow WebP support is required")

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
MAP3D_DIR = BACKEND_DIR / "kits" / "map3d"
THUMBS_DIR = MAP3D_DIR / "thumbs"
WEATHER_CITIES_JSON = BACKEND_DIR / "editor" / "src" / "kits" / "data" / "kitWeatherCities.json"
OUTPUT_TS = BACKEND_DIR / "editor" / "src" / "lib" / "twin3dMapCatalogData.ts"

CDN_BASE = "https://static.shanhaibi.com/client/city-builder/"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    "Referer": "https://workspace.shanhaibi.com/",
}

# Exact 71 map items from ShanHaiBi v4.7.14 `模型 > 3D地图` (index 1..71; index 0 is `导入geojson`).
# Tuple: (catalog_index, display_name, style_tag, cdn_rel_path, region_key)
RAW_MAP3D_ITEMS: list[tuple[int, str, str, str, str]] = [
    (1, "安徽省", "写实风", "models/fckk1ykq4uAyw2kmgjhqzitevknx4dli.png", "安徽省"),
    (2, "北京市", "写实风", "models/mqetnrffuqmvld6elolmye5atbxncAwx.png", "北京市"),
    (3, "天津市", "写实风", "models/sut7mwlmuxmeranafnm6k0i4pvt4hboa.png", "天津市"),
    (4, "重庆市", "写实风", "models/mqknwbpyA8iqbdbb4Aalktbuzd0u3cub.png", "重庆市"),
    (5, "西藏藏族自治区", "写实风", "models/ia2v2b9uasqjuacwpcvjo05Am2gztAbz.png", "西藏自治区"),
    (6, "新疆维吾尔自治区", "写实风", "models/vx2yvxnynq8hitrfnurbyelwpvjvbpAv.png", "新疆维吾尔自治区"),
    (7, "内蒙古自治区", "写实风", "models/iz86zqju8a8ovw1t6prahca9apzqhi4y.png", "内蒙古自治区"),
    (8, "广西壮族自治区", "写实风", "models/0dapvbkqopqhapsmmza7h7c05bj6nhas.png", "广西壮族自治区"),
    (9, "宁夏回族自治区", "写实风", "models/8zayaeiokukus5sd5qny7l0lnA8ije9p.png", "宁夏回族自治区"),
    (10, "福建省", "写实风", "models/7qnhteu79cctxv8ujysaaw4Asygcfqa0.png", "福建省"),
    (11, "甘肃省", "写实风", "models/pnfhpzshx6pyoymsxtizwnuwxixzcqhy.png", "甘肃省"),
    (12, "贵州省", "写实风", "models/3tf0wgAakacbyh4lyt63usaewo3nsltf.png", "贵州省"),
    (13, "海南省", "写实风", "models/8bsyhst8nt2ipjmnaibkfv9uauzstw8b.png", "海南省"),
    (14, "河北省", "写实风", "models/tw55a3cAfkekjpAhh0bcp5dcmyfavtfe.png", "河北省"),
    (15, "河南省", "写实风", "models/3utkqkovh9wv4zpyebofsnfn4j7qz1p7.png", "河南省"),
    (16, "黑龙江", "写实风", "models/a4vnnanAsz6ehxspxbzaqaoe35ubxzzc.png", "黑龙江省"),
    (17, "湖北省", "写实风", "models/3wvhe1snoaoz4zvohcfrwpya9jjyeix5.png", "湖北省"),
    (18, "湖南省", "写实风", "models/i96v9apbdn2j2n8xjmcqoxhmh7bvag7d.png", "湖南省"),
    (19, "吉林省", "写实风", "models/i9bssoc3vck4pivqr3eabhq8ycfrkvqu.png", "吉林省"),
    (20, "江苏省", "写实风", "models/4lmxzzkmlba1hxtwyytpsdokg9qrstkx.png", "江苏省"),
    (21, "江西省", "写实风", "models/xzh3vaoljtxhhferbfxcfdhao8oyvx9g.png", "江西省"),
    (22, "辽宁省", "写实风", "models/6nn8s5dbxco3u5yrka9wez1v3ib8m3mq.png", "辽宁省"),
    (23, "青海省", "写实风", "models/506wcuxlklAbegtvhnoadvrt27qad57k.png", "青海省"),
    (24, "山东省", "写实风", "models/e8pmydyvsudeasptr0vjwljnu3z1p5tr.png", "山东省"),
    (25, "山西省", "写实风", "models/rA2rpyt4vziiheloue1hnc6kunvsjz0k.png", "山西省"),
    (26, "陕西省", "写实风", "models/5m9rck6gh3hAwcdnwlh5ay7gan9es9re.png", "陕西省"),
    (27, "四川省", "写实风", "models/npk8njnw4djy2avvkgzn0xlypqpAelin.png", "四川省"),
    (28, "台湾省", "写实风", "models/jsnpapiwvid94rnfezdz2sw9czb7dhrh.png", "台湾省"),
    (29, "云南省", "写实风", "models/cuzjuhtstgtb5fahl1rylufv8krnaonn.png", "云南省"),
    (30, "浙江省", "写实风", "models/o7hpanihga03n81hnw9pwazAssAvavz6.png", "浙江省"),
    (31, "上海市", "写实风", "models/volstimrdtdlzlawcg1gvka3xxh2pbat.png", "上海市"),
    (32, "广东省", "写实风", "models/2wrvfr9jyhmk9axzhykr1cyswhpaa0jj.png", "广东省"),
    (33, "江西省", "写实风", "models/eqlwytya9rechtmfkty9hckfqqlicccg.png", "江西省"),
    (34, "山东省科技风", "科技风", "models/d0x1ofoxaqge1n4hubswxp5nmedmeh7i.png", "山东省"),
    (35, "北京市_科技风", "科技风", "models/gr8hmmwakwv3qqp5wwn81qzv2eba1hot.png", "北京市"),
    (36, "上海市_科技风", "科技风", "models/jaahensg2rtnqucfd0r2ky0x9rpus8ml.png", "上海市"),
    (37, "重庆市_科技风", "科技风", "models/pp1x2fmkcx7hhbt724ookumgrwa2ttve.png", "重庆市"),
    (38, "天津市_科技风", "科技风", "models/ec54pjivivyoc5hm3fA6vxwidqrfkwci.png", "天津市"),
    (39, "西藏自治区_科技风", "科技风", "models/vluq33nebgvxssrb4wvlgj9qx0ogAv98.png", "西藏自治区"),
    (40, "新疆维吾尔自治区_科技风", "科技风", "models/gvnxzr7v7uwncm7fiA0ejbenpty9yihh.png", "新疆维吾尔自治区"),
    (41, "内蒙古自治区_科技风", "科技风", "models/v0q2kxsjhurwy8qxetacndkmAvrrvwvq.png", "内蒙古自治区"),
    (42, "宁夏回族自治区_科技风", "科技风", "models/uxcxwyc604uvvpeujxdmnigrmppgqqwh.png", "宁夏回族自治区"),
    (43, "广西壮族自治区_科技风", "科技风", "models/nijktwqgez5pAuzhfq6pv20isfv3ejlg.png", "广西壮族自治区"),
    (44, "安徽省_科技风", "科技风", "models/ykwzbc0jiayyrAeth3w1ohvavAfxyqpr.png", "安徽省"),
    (45, "福建省_科技风", "科技风", "models/gxylocqahxsmjswp5sa4zmiz5oglaon8.png", "福建省"),
    (46, "甘肃省_科技风", "科技风", "models/togxjioaz3efAvicfstob6bj9gbatpv6.png", "甘肃省"),
    (47, "广东省_科技风", "科技风", "models/qzvdcnrmAya0ln3crsxpt0szqlu1vzn0.png", "广东省"),
    (48, "贵州省_科技风", "科技风", "models/bpucgp2milooeiy6lq93bdfmkirmhj3d.png", "贵州省"),
    (49, "海南省_科技风", "科技风", "models/e5j3axv2t9blv0wdujhag94h3wn5tvxt.png", "海南省"),
    (50, "河北省_科技风", "科技风", "models/wm0ecsrt722hg9znvvbah2iewayojnmz.png", "河北省"),
    (51, "河南省_科技风", "科技风", "models/hrAA2xegcxsluck5irk8r2e5vkaz4lf7.png", "河南省"),
    (52, "黑龙江省_科技风", "科技风", "models/4zxestl2ohscrubtctjxa4v4fhj8qst3.png", "黑龙江省"),
    (53, "湖北省_科技风", "科技风", "models/3pvlim3igdv4bds2qjnmzunzd6b3ztfr.png", "湖北省"),
    (54, "湖南省_科技风", "科技风", "models/yA3fueb6bi4qamrvagxrvz6zjwphmpqe.png", "湖南省"),
    (55, "吉林省_科技风", "科技风", "models/gcmuu4mo9srogij8vbbbdfuevc8rwz52.png", "吉林省"),
    (56, "江苏省_科技风", "科技风", "models/llpo4km1sxedvw3hyxoafkaylauxaxrx.png", "江苏省"),
    (57, "江西省_科技风", "科技风", "models/zsilma4rchko5oyobo9i98hbyydnppyl.png", "江西省"),
    (58, "辽宁省_科技风", "科技风", "models/u7fsk6vo3ng9ajfcq9rwk0gqmpsmy4ve.png", "辽宁省"),
    (59, "青海省_科技风", "科技风", "models/sr6qpgcanbgpllcghAcwlzdbfA94swsl.png", "青海省"),
    (60, "山西省_科技风", "科技风", "models/mtcwpbvj5wvwnp9r0cjineuoA5ag81yx.png", "山西省"),
    (61, "四川省_科技风", "科技风", "models/rrw3wA4nuodz0ykh7ma8bdAwhky86i3b.png", "四川省"),
    (62, "台湾省_科技风", "科技风", "models/bdbe62sl5h3txlcrchwrd1hjhvqkpffl.png", "台湾省"),
    (63, "云南省_科技风", "科技风", "models/grmm7qnscqytocpsvv3luu7ov4qlvogg.png", "云南省"),
    (64, "浙江省_科技风", "科技风", "models/wnp845e4hhonas5ifixv63nc8nykn6f3.png", "浙江省"),
    (65, "香港特别行政区_科技风", "科技风", "models/9zobr1smdsunn2kufourrm0d4lmdghbm.png", "香港特别行政区"),
    (66, "澳门特别行政区_科技风", "科技风", "models/v9koh6prcddyhjnwzsotlye2uiskaf6c.png", "澳门特别行政区"),
    (67, "陕西省_科技风", "科技风", "models/sxlu0hwcoary54loyama7pjzlcwkbhvy.png", "陕西省"),
    (68, "中国地图科技风_科技风", "科技风", "models/jlaleyqkryefsk2jdtfioq1soyjz3mhr.png", "中国"),
    (69, "中国写实风", "写实风", "models/26y7jvw2hvx2jubyphcsjmjmqdwyod1o.png", "中国"),
    (70, "庐山市_科技风", "科技风", "models/wc95dilcewmAhhdkzugiiApvcsdkwhxA.png", "庐山市"),
    (71, "江西省-九江市", "科技风", "models/am9xpnlkgplo4immfohxvdauiqwn07ox.png", "九江市"),
]

# Geographic center [lon, lat, alt] and adcode for every region in `RAW_MAP3D_ITEMS`
REGION_GEO: dict[str, tuple[int, float, float]] = {
    "中国": (100000, 104.1954, 35.8617),
    "北京市": (110000, 116.4074, 39.9042),
    "天津市": (120000, 117.2010, 39.0842),
    "河北省": (130000, 114.5149, 38.0428),
    "山西省": (140000, 112.5489, 37.8706),
    "内蒙古自治区": (150000, 111.7656, 40.8175),
    "辽宁省": (210000, 123.4315, 41.8057),
    "吉林省": (220000, 125.3235, 43.8171),
    "黑龙江省": (230000, 126.6424, 45.7570),
    "上海市": (310000, 121.4737, 31.2304),
    "江苏省": (320000, 118.7632, 32.0617),
    "浙江省": (330000, 120.1551, 30.2741),
    "安徽省": (340000, 117.2830, 31.8612),
    "福建省": (350000, 119.2965, 26.0745),
    "江西省": (360000, 115.8922, 28.6757),
    "山东省": (370000, 117.0204, 36.6685),
    "河南省": (410000, 113.7536, 34.7655),
    "湖北省": (420000, 114.3419, 30.5465),
    "湖南省": (430000, 112.9838, 28.1124),
    "广东省": (440000, 113.2665, 23.1322),
    "广西壮族自治区": (450000, 108.3275, 22.8152),
    "海南省": (460000, 110.3492, 20.0174),
    "重庆市": (500000, 106.5516, 29.5630),
    "四川省": (510000, 104.0759, 30.6517),
    "贵州省": (520000, 106.7074, 26.5982),
    "云南省": (530000, 102.7100, 25.0458),
    "西藏自治区": (540000, 91.1172, 29.6469),
    "陕西省": (610000, 108.9542, 34.2655),
    "甘肃省": (620000, 103.8263, 36.0594),
    "青海省": (630000, 101.7782, 36.6171),
    "宁夏回族自治区": (640000, 106.2587, 38.4713),
    "新疆维吾尔自治区": (650000, 87.6277, 43.7930),
    "台湾省": (710000, 120.9605, 23.6978),
    "香港特别行政区": (810000, 114.1694, 22.3193),
    "澳门特别行政区": (820000, 113.5439, 22.1987),
    "庐山市": (360483, 116.0456, 29.4485),
    "九江市": (360400, 116.0019, 29.7051),
}

# Explicit sub-regions for municipalities, SARs, Taiwan, China, Lushan, and Jiujiang
EXPLICIT_SUBREGIONS: dict[str, list[str]] = {
    "中国": [
        "北京市", "天津市", "河北省", "山西省", "内蒙古自治区", "辽宁省", "吉林省", "黑龙江省",
        "上海市", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省", "河南省",
        "湖北省", "湖南省", "广东省", "广西壮族自治区", "海南省", "重庆市", "四川省", "贵州省",
        "云南省", "西藏自治区", "陕西省", "甘肃省", "青海省", "宁夏回族自治区", "新疆维吾尔自治区",
        "台湾省", "香港特别行政区", "澳门特别行政区", "南海诸岛",
    ],
    "北京市": [
        "东城区", "西城区", "朝阳区", "丰台区", "石景山区", "海淀区", "门头沟区", "房山区",
        "通州区", "顺义区", "昌平区", "大兴区", "怀柔区", "平谷区", "密云区", "延庆区",
    ],
    "天津市": [
        "和平区", "河东区", "河西区", "南开区", "河北区", "红桥区", "东丽区", "西青区",
        "津南区", "北辰区", "武清区", "宝坻区", "滨海新区", "宁河区", "静海区", "蓟州区",
    ],
    "上海市": [
        "黄浦区", "徐汇区", "长宁区", "静安区", "普陀区", "虹口区", "杨浦区", "闵行区",
        "宝山区", "嘉定区", "浦东新区", "金山区", "松江区", "青浦区", "奉贤区", "崇明区",
    ],
    "重庆市": [
        "渝中区", "江北区", "南岸区", "九龙坡区", "沙坪坝区", "渝北区", "巴南区", "北碚区",
        "万州区", "涪陵区", "永川区", "合川区", "江津区", "长寿区", "璧山区", "铜梁区",
    ],
    "台湾省": [
        "台北市", "新北市", "桃园市", "台中市", "台南市", "高雄市", "基隆市", "新竹市",
        "嘉义市", "花莲县", "台东县", "屏东县",
    ],
    "香港特别行政区": [
        "中西区", "湾仔区", "东区", "南区", "油尖旺区", "深水埗区", "九龙城区", "黄大仙区",
        "观塘区", "葵青区", "荃湾区", "屯门区", "元朗区", "北区", "大埔区", "沙田区", "西贡区", "离岛区",
    ],
    "澳门特别行政区": [
        "花地玛堂区", "圣安多尼堂区", "大堂区", "望德堂区", "风顺堂区", "嘉模堂区", "路氹填海区", "圣方济各堂区",
    ],
    "庐山市": [
        "南康镇", "白鹿镇", "温泉镇", "星子镇", "华林镇", "蛟塘镇", "横塘镇", "蓼南乡", "苏家垱乡", "牯岭镇",
    ],
    "九江市": [
        "浔阳区", "濂溪区", "柴桑区", "武宁县", "修水县", "永修县", "德安县", "都昌县",
        "湖口县", "彭泽县", "瑞昌市", "共青城市", "庐山市",
    ],
}

# Preserve existing `/kits/assets/*.{glb,obj3}` bindings on their matching regional presets
LOCAL_GLB_BY_INDEX: dict[int, tuple[str, str | None]] = {
    1: ("/kits/assets/01e9bc7de1b98bf31e0bb67bb83dc327f6454413ea0af1c21883342681cd8869.glb", None),
    12: ("/kits/assets/3137fb6e48a8aaabd51789928db56998c6e116dbc7419208175d3294e16aeb59.glb", None),
    17: ("/kits/assets/b374223e1f9893aa2a7dc2cd08d7e9ab454cfea418851f580144638931375e33.glb", None),
    26: ("/kits/assets/05fb4cb5720869da9c188b381f4e304ebd35c99cecef6878b217ef25b72f73b5.glb", None),
    27: ("/kits/assets/3b40a83cc96a01e3e3fec13a9e851005151c13bc0bc04133bd421aec9d481b07.glb", None),
    30: ("/kits/assets/31cd58a48812ee989e14cf95562b3752cc5d106481d6979d86ecf9d3f4fcccc4.obj3", None),
    48: ("/kits/assets/fd988abb8e490f67ccb73f4f07969888b0b355169a52ff26c5c231162393420a.glb", None),
    64: ("/kits/assets/aa965b249383d1cb35bf6cf540857be2a6ad98b48365187606c20b2e63f9cd8c.glb", None),
    69: ("/kits/assets/eadf605b078514db1dbb761dee7fd24bc5c9a4a0e9af72eff5c137820f6f4cbc.glb", None),
}


def load_weather_subregions() -> dict[str, list[str]]:
    raw = json.loads(WEATHER_CITIES_JSON.read_text(encoding="utf-8"))
    out: dict[str, list[str]] = {}
    for entry in raw:
        prov_name = entry[1]
        cities = entry[2] if len(entry) > 2 and entry[2] else []
        if cities:
            out[prov_name] = [c[1] for c in cities]
    return out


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


def _rdp(points: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(points) < 3:
        return points
    x1, y1 = points[0]
    x2, y2 = points[-1]
    dx, dy = x2 - x1, y2 - y1
    denom = math.hypot(dx, dy)
    max_d = -1.0
    idx = 0
    for i in range(1, len(points) - 1):
        px, py = points[i]
        if denom < 1e-9:
            d = math.hypot(px - x1, py - y1)
        else:
            d = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > eps:
        left = _rdp(points[: idx + 1], eps)
        right = _rdp(points[idx:], eps)
        return left[:-1] + right
    return [points[0], points[-1]]


def extract_silhouette_outline(img: Image.Image) -> list[list[float]]:
    grid_n = 96
    small = img.convert("RGB").resize((grid_n, grid_n), Image.Resampling.BILINEAR)
    px = small.load()
    raw_mask = [[False] * grid_n for _ in range(grid_n)]
    for y in range(grid_n):
        l_r, l_g, l_b = px[0, y]
        r_r, r_g, r_b = px[grid_n - 1, y]
        bg_r = (l_r + r_r) * 0.5
        bg_g = (l_g + r_g) * 0.5
        bg_b = (l_b + r_b) * 0.5
        for x in range(1, grid_n - 1):
            if y == 0 or y == grid_n - 1:
                continue
            cr, cg, cb = px[x, y]
            if abs(cr - bg_r) + abs(cg - bg_g) + abs(cb - bg_b) > 26.0:
                raw_mask[y][x] = True

    # 1-px morphological closing to bridge narrow straits/rivers
    dil = [[False] * grid_n for _ in range(grid_n)]
    for y in range(1, grid_n - 1):
        for x in range(1, grid_n - 1):
            if (
                raw_mask[y][x]
                or raw_mask[y - 1][x]
                or raw_mask[y + 1][x]
                or raw_mask[y][x - 1]
                or raw_mask[y][x + 1]
            ):
                dil[y][x] = True
    mask = [[False] * grid_n for _ in range(grid_n)]
    for y in range(1, grid_n - 1):
        for x in range(1, grid_n - 1):
            if dil[y][x] and (
                dil[y - 1][x] and dil[y + 1][x] and dil[y][x - 1] and dil[y][x + 1]
            ):
                mask[y][x] = True

    # Keep largest 4-connected component
    seen = [[False] * grid_n for _ in range(grid_n)]
    best_comp: list[tuple[int, int]] = []
    for y in range(grid_n):
        for x in range(grid_n):
            if mask[y][x] and not seen[y][x]:
                comp: list[tuple[int, int]] = []
                stack = [(x, y)]
                seen[y][x] = True
                while stack:
                    cx, cy = stack.pop()
                    comp.append((cx, cy))
                    for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                        if 0 <= nx < grid_n and 0 <= ny < grid_n and mask[ny][nx] and not seen[ny][nx]:
                            seen[ny][nx] = True
                            stack.append((nx, ny))
                if len(comp) > len(best_comp):
                    best_comp = comp

    if len(best_comp) < 16:
        return [[-2.0, -1.5], [2.0, -1.5], [2.0, 1.5], [-2.0, 1.5]]

    comp_set = set(best_comp)
    start = min(best_comp, key=lambda p: (p[1], p[0]))
    dirs = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
    contour: list[tuple[int, int]] = [start]
    curr = start
    back_dir = 6  # entered from top (0, -1)
    for _ in range(grid_n * grid_n):
        found_next = None
        found_dir = 0
        for step in range(1, 9):
            d_idx = (back_dir + step) % 8
            nx, ny = curr[0] + dirs[d_idx][0], curr[1] + dirs[d_idx][1]
            if (nx, ny) in comp_set:
                found_next = (nx, ny)
                found_dir = (d_idx + 4) % 8
                break
        if found_next is None or (found_next == start and len(contour) > 4):
            break
        contour.append(found_next)
        curr = found_next
        back_dir = found_dir

    if len(contour) < 6:
        return [[-2.0, -1.5], [2.0, -1.5], [2.0, 1.5], [-2.0, 1.5]]

    xs = [p[0] for p in best_comp]
    ys = [p[1] for p in best_comp]
    cx_mid = (min(xs) + max(xs)) * 0.5
    cy_mid = (min(ys) + max(ys)) * 0.5
    span = max(max(xs) - min(xs), (max(ys) - min(ys)) * 1.24, 8.0)
    scale = 4.6 / span

    pts_f: list[tuple[float, float]] = [
        ((x - cx_mid) * scale, (y - cy_mid) * 1.24 * scale) for (x, y) in contour
    ]
    # 1-pass circular smoothing before RDP
    n_pts = len(pts_f)
    smoothed: list[tuple[float, float]] = []
    for i in range(n_pts):
        p0 = pts_f[(i - 1) % n_pts]
        p1 = pts_f[i]
        p2 = pts_f[(i + 1) % n_pts]
        smoothed.append(((p0[0] + 2.0 * p1[0] + p2[0]) * 0.25, (p0[1] + 2.0 * p1[1] + p2[1]) * 0.25))

    simplified = _rdp(smoothed + [smoothed[0]], 0.065)[:-1]
    if len(simplified) < 4:
        simplified = smoothed[:: max(1, len(smoothed) // 16)]
    return [[round(x, 3), round(z, 3)] for (x, z) in simplified]


def save_thumb_webp(raw: bytes, dest: Path) -> dict[str, Any]:
    img = Image.open(io.BytesIO(raw))
    orig_mode = img.mode
    orig_size = img.size
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    rgba = img.convert("RGBA")
    # Check actual corner alpha to see if PNG is transparent over card gradient
    corners = [
        rgba.getpixel((0, 0))[3],
        rgba.getpixel((rgba.width - 1, 0))[3],
        rgba.getpixel((0, rgba.height - 1))[3],
        rgba.getpixel((rgba.width - 1, rgba.height - 1))[3],
    ]
    transparent_bg = any(a < 250 for a in corners)
    target = rgba if (has_alpha and transparent_bg) else img.convert("RGB")
    if max(target.size) > 360:
        target.thumbnail((360, 360), Image.Resampling.LANCZOS)
    dest.parent.mkdir(parents=True, exist_ok=True)
    target.save(dest, format="WEBP", quality=90, method=6)

    sample = rgba.resize((16, 16), Image.Resampling.BILINEAR)
    pixels = [
        (r, g, b)
        for (r, g, b, a) in sample.getdata()
        if a > 32 and (r + g + b) > 42
    ]
    if not pixels:
        accent_hex = "#3b82f6"
    else:
        r_avg = sum(p[0] for p in pixels) // len(pixels)
        g_avg = sum(p[1] for p in pixels) // len(pixels)
        b_avg = sum(p[2] for p in pixels) // len(pixels)
        accent_hex = f"#{r_avg:02x}{g_avg:02x}{b_avg:02x}"

    outline = extract_silhouette_outline(rgba)

    return {
        "origMode": orig_mode,
        "origSize": orig_size,
        "transparentBg": transparent_bg,
        "accentHex": accent_hex,
        "outlinePoints": outline,
    }


def main() -> None:
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)
    weather_subs = load_weather_subregions()

    def process_item(item: tuple[int, str, str, str, str]) -> dict[str, Any]:
        idx, name, style_tag, rel_url, region_key = item
        preset_id = f"3d-map-{idx:02d}"
        thumb_filename = f"{preset_id}.webp"
        dest = THUMBS_DIR / thumb_filename
        if dest.exists() and dest.stat().st_size > 0:
            raw = dest.read_bytes()
            meta = save_thumb_webp(raw, dest)
        else:
            full_url = CDN_BASE + rel_url
            raw = fetch_bytes(full_url)
            meta = save_thumb_webp(raw, dest)
        adcode, lon, lat = REGION_GEO[region_key]
        sub_regions = EXPLICIT_SUBREGIONS.get(region_key) or weather_subs.get(region_key) or [region_key]
        return {
            "index": idx,
            "id": preset_id,
            "name": name,
            "styleTag": style_tag,
            "regionKey": region_key,
            "adcode": adcode,
            "centerLonLat": [lon, lat],
            "subRegions": sub_regions,
            "thumbnailUrl": f"/kits/map3d/thumbs/{thumb_filename}",
            "libraryModelPath": f"resources/library-model/{name}/resources/library-model/{name}.glbx",
            "accentColor": meta["accentHex"],
            "outlinePoints": meta["outlinePoints"],
            "transparentBg": meta["transparentBg"],
            "origSize": meta["origSize"],
        }

    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        futs = [pool.submit(process_item, item) for item in RAW_MAP3D_ITEMS]
        for fut in concurrent.futures.as_completed(futs):
            results.append(fut.result())

    results.sort(key=lambda r: r["index"])
    transparent_count = sum(1 for r in results if r["transparentBg"])
    sample_sizes = {tuple(r["origSize"]) for r in results}
    print(
        f"Synced {len(results)} 3D map thumbnails to {THUMBS_DIR} "
        f"(transparentBg={transparent_count}/{len(results)}, origSizes={sample_sizes})"
    )

    records_ts: list[dict[str, Any]] = []
    for r in results:
        idx = r["index"]
        is_tech = r["styleTag"] == "科技风"
        is_country = r["regionKey"] == "中国"
        default_scale = [1, 1, -1] if is_tech else ([1, 2, -1] if is_country else [1, 8, -1])
        default_rgb = [0.24, 0.56, 0.92] if is_tech else [0.36, 0.58, 0.38]
        ref_glb = LOCAL_GLB_BY_INDEX.get(idx, (None, None))[0]
        rec: dict[str, Any] = {
            "index": idx,
            "id": r["id"],
            "name": r["name"],
            "styleTag": r["styleTag"],
            "regionKey": r["regionKey"],
            "adcode": r["adcode"],
            "centerLonLat": r["centerLonLat"],
            "subRegions": r["subRegions"],
            "thumbnailUrl": r["thumbnailUrl"],
            "libraryModelPath": r["libraryModelPath"],
            "accentColor": r["accentColor"],
            "defaultColor": default_rgb,
            "defaultScale": default_scale,
            "outlinePoints": r["outlinePoints"],
        }
        if ref_glb:
            rec["referenceGlbUrl"] = ref_glb
        records_ts.append(rec)

    ts_source = (
        "// Auto-generated by scripts/sync-shanhaibi-map3d.py — ShanHaiBi v4.7.14 模型 > 3D地图 (71 presets)\n"
        'import type { Twin3DPreset } from "@/lib/editorTypes"\n\n'
        'export type Twin3DMapStyleTag = "写实风" | "科技风"\n\n'
        "export interface SyncedMap3DCatalogEntry {\n"
        "  index: number\n"
        "  id: string\n"
        "  name: string\n"
        "  styleTag: Twin3DMapStyleTag\n"
        "  regionKey: string\n"
        "  adcode: number\n"
        "  centerLonLat: readonly [number, number]\n"
        "  subRegions: readonly string[]\n"
        "  thumbnailUrl: string\n"
        "  libraryModelPath: string\n"
        "  accentColor: string\n"
        "  defaultColor: readonly [number, number, number]\n"
        "  defaultScale: readonly [number, number, number]\n"
        "  outlinePoints: readonly (readonly [number, number])[]\n"
        "  referenceGlbUrl?: string\n"
        "}\n\n"
        f"export const SYNCED_MAP3D_CATALOG: readonly SyncedMap3DCatalogEntry[] = {json.dumps(records_ts, ensure_ascii=False, indent=2)} as const\n\n"
        "export function findSyncedMap3DEntry(idOrName: string): SyncedMap3DCatalogEntry | undefined {\n"
        "  return SYNCED_MAP3D_CATALOG.find((item) => item.id === idOrName || item.name === idOrName)\n"
        "}\n\n"
        "export function buildSyncedMap3DPresets(): Twin3DPreset[] {\n"
        "  return SYNCED_MAP3D_CATALOG.map((entry): Twin3DPreset => ({\n"
        "    id: entry.id,\n"
        "    name: entry.name,\n"
        '    category: "3d",\n'
        '    twinCategory: "model",\n'
        '    subGroup: "模型库",\n'
        '    subCategory: "3D地图",\n'
        "    tertiaryTag: entry.styleTag,\n"
        '    themes: ["dark", "light", "asset"],\n'
        "    description: `山海鲸 3D地图 · ${entry.styleTag}（${entry.name}，含行政区划子网格与材质层级）`,\n"
        "    thumbnailUrl: entry.thumbnailUrl,\n"
        "    accentColor: entry.accentColor,\n"
        "    defaultSize2D: [320, 260, 1],\n"
        "    defaultSize3D: [4.4, 1.2, 4.0],\n"
        "    defaultColor: [entry.defaultColor[0], entry.defaultColor[1], entry.defaultColor[2]],\n"
        '    itemKind: "node",\n'
        '    nodeKind: "gltfModel",\n'
        "    nodeProps: {\n"
        "      isMap3d: true,\n"
        '      map3dStyle: entry.styleTag === "科技风" ? "tech" : "realistic",\n'
        "      map3dPresetId: entry.id,\n"
        "      map3dRegionKey: entry.regionKey,\n"
        "      map3dAdcode: entry.adcode,\n"
        "      map3dLon: entry.centerLonLat[0],\n"
        "      map3dLat: entry.centerLonLat[1],\n"
        "      modelUrl: entry.libraryModelPath,\n"
        "      gltfUrl: entry.libraryModelPath,\n"
        "      model: entry.libraryModelPath,\n"
        '      "show-children": true,\n'
        "      showSubElements: true,\n"
        '      "warmup-enabled": false,\n'
        '      "child-selection-exclusive": true,\n'
        '      "sync-rotation": true,\n'
        "      pickable: false,\n"
        "      defaultRotationDeg: [0, 180, 0],\n"
        "      defaultScale: [...entry.defaultScale],\n"
        "      ...(entry.referenceGlbUrl ? { referenceGlbUrl: entry.referenceGlbUrl } : {}),\n"
        "    },\n"
        "    tags: [\n"
        '      "3D地图",\n'
        '      "三维地图",\n'
        "      entry.styleTag,\n"
        "      entry.regionKey,\n"
        "      entry.name,\n"
        "      String(entry.adcode),\n"
        "    ],\n"
        "  }))\n"
        "}\n"
    )
    OUTPUT_TS.write_text(ts_source, encoding="utf-8")
    print(f"Generated {OUTPUT_TS} ({len(ts_source)} bytes)")


if __name__ == "__main__":
    main()
