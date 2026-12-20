"""
Deterministic specification catalog for:
  - 13 migrated /kits/assets/*.glb models (10 buildings + 3 vegetation)
  - 523 new multi-part PBR GLB models across 12 gap categories
Total generated in Blender 5.3.1 = 536 GLBs + studio 180x180 WebP thumbnails.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class AssetSpec:
    slug: str               # category directory slug under glb/ and thumbs/
    item_id: str            # filename stem (also manifest item id)
    name: str               # Chinese display name
    tertiary_tag: str       # empty string if category has no tertiary tags
    size: tuple[float, float, float]  # [width_x, height_y, depth_z] in meters (Y-up)
    archetype: str          # mesh builder archetype key
    premium: bool = True
    params: dict[str, Any] = field(default_factory=dict)
    is_migration: bool = False
    existing_preset_id: str | None = None
    legacy_asset_url: str | None = None


# ---------------------------------------------------------------------------
# 1. 13 Migrated /kits/assets/*.glb Refs (10 buildings + 3 vegetation)
# ---------------------------------------------------------------------------
MIGRATED_SPECS: list[AssetSpec] = [
    AssetSpec(
        slug="buildings",
        item_id="future-city",
        name="未来科技城_0620_004",
        tertiary_tag="商业建筑",
        size=(4.2, 2.4, 4.2),
        archetype="campus_cluster",
        params={"variant": "futuristic", "towers": 5, "accent": "#38bdf8", "base": "#1e293b"},
        is_migration=True,
        existing_preset_id="3d-glb-future-city",
        legacy_asset_url="/kits/assets/01c07ddcb323aa95b8cd0dd3eeecec87b6fbcf017cd80653b4521c485147398b.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="party-building",
        name="智慧党建_2024-4-19",
        tertiary_tag="公共建筑",
        size=(3.8, 2.2, 3.8),
        archetype="civic_pavilion",
        params={"accent": "#dc2626", "wall": "#f1e8dc", "roof": "#b91c1c", "columns": 6},
        is_migration=True,
        existing_preset_id="3d-glb-party-building",
        legacy_asset_url="/kits/assets/206e487837681c0ea9a96adf6b452d58a3bdb381bd857ccbee1ef2ca71ba92aa.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="glow-city-red",
        name="流光城市低模（红）",
        tertiary_tag="商业建筑",
        size=(4.5, 2.6, 4.5),
        archetype="glow_city",
        params={"emissive": "#ef4444", "hull": "#182131", "towers": 7},
        is_migration=True,
        existing_preset_id="3d-glb-glow-city-red",
        legacy_asset_url="/kits/assets/302ff9754a80db89048b615f0ec6fd5e39420a4680d297404c913b53ca229469.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="glow-city-blue",
        name="流光城市低模（蓝）",
        tertiary_tag="商业建筑",
        size=(4.5, 2.6, 4.5),
        archetype="glow_city",
        params={"emissive": "#38bdf8", "hull": "#142034", "towers": 7},
        is_migration=True,
        existing_preset_id="3d-glb-glow-city-blue",
        legacy_asset_url="/kits/assets/e8f3a78cbf0116562a37c845e4bb01f6f4de5722bd378b28468cc4e335bd8216.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="tech-building-11",
        name="科技风建筑11",
        tertiary_tag="商业建筑",
        size=(2.2, 3.6, 2.2),
        archetype="office_tower",
        params={"tiers": 3, "glass": "#38bdf8", "frame": "#334155", "fins": True},
        is_migration=True,
        existing_preset_id="3d-glb-tech-building-11",
        legacy_asset_url="/kits/assets/bfba3ead5e684a7fac1b4f86f2d2ef02d7db4bf3e45273167fb8ae8db4689dbe.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="ancient-town",
        name="古镇建筑群",
        tertiary_tag="其他建筑",
        size=(4.6, 2.0, 4.6),
        archetype="ancient_courtyard",
        params={"roof": "#374151", "wall": "#e5e0d5", "wood": "#7c4a2d"},
        is_migration=True,
        existing_preset_id="3d-glb-ancient-town",
        legacy_asset_url="/kits/assets/e88efa3e9e30363a153a79254a64aeab068cbfc64ac74893f499fd368802fd70.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="residential-19f",
        name="19层住宅A-v2",
        tertiary_tag="住宅建筑",
        size=(2.0, 3.8, 1.8),
        archetype="residential_tower",
        params={"floors": 10, "wall": "#e2d8cc", "trim": "#64748b", "balconies": True},
        is_migration=True,
        existing_preset_id="3d-glb-residential-19f",
        legacy_asset_url="/kits/assets/277dd34bce2c40674078fc44a734aeeb1c585a69904d3a1fff9b5b6913bf9e93.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="guiyang-ref",
        name="贵阳市党建参考模型",
        tertiary_tag="公共建筑",
        size=(4.0, 2.2, 4.0),
        archetype="campus_cluster",
        params={"variant": "civic", "towers": 4, "accent": "#e11d48", "base": "#cbd5e1"},
        is_migration=True,
        existing_preset_id="3d-glb-guiyang-ref",
        legacy_asset_url="/kits/assets/2aa8951170e975bde444fb87b0f7268f0ccbf2316b7f60a550ced907d9978607.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="ground-base",
        name="地面底座模型",
        tertiary_tag="构筑物",
        size=(5.0, 0.4, 5.0),
        archetype="urban_plinth",
        params={"base": "#334155", "road": "#1e293b", "pad": "#475569"},
        is_migration=True,
        existing_preset_id="3d-glb-ground-base",
        legacy_asset_url="/kits/assets/39d3bf7cf42d120774fd81e47099e8accebfe0df1e87cf52dbbf18f24220b221.glb",
    ),
    AssetSpec(
        slug="buildings",
        item_id="oblique-sample",
        name="倾斜摄影示例单体",
        tertiary_tag="其他建筑",
        size=(2.4, 2.0, 2.4),
        archetype="office_tower",
        params={"tiers": 2, "glass": "#64748b", "frame": "#94a3b8", "fins": False},
        is_migration=True,
        existing_preset_id="3d-glb-oblique-sample",
        legacy_asset_url="/kits/assets/tiles/oblique_sample.glb",
    ),
    AssetSpec(
        slug="vegetation",
        item_id="willow",
        name="柳树",
        tertiary_tag="乔木",
        size=(1.6, 2.8, 1.6),
        archetype="tree_willow",
        params={"leaf": "#4ea854", "trunk": "#5c4033", "weeping": False},
        is_migration=True,
        existing_preset_id="3d-glb-willow",
        legacy_asset_url="/kits/assets/69a5aa807b9073d8448e73cbd6983f2abc3e5d9f6dc493a7b41d2437b09de907.glb",
    ),
    AssetSpec(
        slug="vegetation",
        item_id="weeping-willow",
        name="垂柳",
        tertiary_tag="推荐",
        size=(1.8, 3.0, 1.8),
        archetype="tree_willow",
        params={"leaf": "#3f9c4f", "trunk": "#543b2c", "weeping": True},
        is_migration=True,
        existing_preset_id="3d-glb-weeping-willow",
        legacy_asset_url="/kits/assets/bc93294e652a9e5655c96ab0c32d888fd1984cb109c9836f40286d33c4660d08.glb",
    ),
    AssetSpec(
        slug="vegetation",
        item_id="flowerbed",
        name="花池（道路）",
        tertiary_tag="灌木",
        size=(1.8, 0.7, 1.2),
        archetype="flowerbed",
        params={"curb": "#9ca3af", "foliage": "#3b8c47", "flower": "#f43f5e"},
        is_migration=True,
        existing_preset_id="3d-glb-flowerbed",
        legacy_asset_url="/kits/assets/394830665445a1c78629980ff4f333754d23d09deb0259cdc6682115a6679203.glb",
    ),
]


# ---------------------------------------------------------------------------
# 2. 523 New Assets Across 12 Gap Categories
# ---------------------------------------------------------------------------
def _build_buildings() -> list[AssetSpec]:
    # Target: +95 (16 -> 111)
    items: list[AssetSpec] = []

    # Template hero buildings (2)
    items.append(AssetSpec(
        "buildings", "layered-office-building", "分层办公楼（演示）", "商业建筑",
        (6.0, 12.0, 4.8), "layered_building",
        params={"floors": 5, "wall": "#dbe4ee", "glass": "#38bdf8", "core": "#475569"},
    ))
    items.append(AssetSpec(
        "buildings", "sluice-dam", "水闸大坝", "构筑物",
        (10.0, 4.2, 4.5), "sluice_dam",
        params={"concrete": "#94a3b8", "gate": "#1d4ed8", "pier": "#64748b", "gates": 4},
    ))

    # 住宅建筑 (+16)
    res_defs = [
        ("res-apartment-6f", "6层板式住宅", (4.8, 5.2, 2.8), "#e7dfd3", "#64748b", 6),
        ("res-apartment-11f", "11层小高层住宅", (4.6, 8.8, 2.8), "#d9d2c7", "#475569", 8),
        ("res-tower-24f", "24层点式住宅", (3.6, 14.4, 3.6), "#cbd5e1", "#334155", 10),
        ("res-tower-32f", "32层超高住宅", (3.8, 17.5, 3.8), "#e2e8f0", "#475569", 11),
        ("res-villa-modern", "现代独栋别墅", (4.4, 3.2, 3.8), "#f1f5f9", "#334155", 2),
        ("res-villa-courtyard", "中式合院别墅", (5.2, 3.0, 4.6), "#ede9e0", "#4b5563", 2),
        ("res-townhouse-a", "联排住宅A", (5.6, 3.6, 3.2), "#e6dcd0", "#78716c", 3),
        ("res-townhouse-b", "联排住宅B", (5.6, 3.8, 3.2), "#d6d3d1", "#57534e", 3),
        ("res-dorm-block", "园区宿舍楼", (6.2, 6.4, 2.8), "#e5e7eb", "#4b5563", 6),
        ("res-talent-apt", "人才公寓楼", (4.6, 9.6, 3.2), "#dbeafe", "#3b82f6", 8),
        ("res-eco-housing", "绿色低碳住宅", (4.8, 7.6, 3.2), "#dcfce7", "#4d7c0f", 7),
        ("res-duplex-loft", "LOFT复式公寓", (4.2, 6.2, 3.4), "#f3f4f6", "#374151", 5),
        ("res-senior-care", "康养社区楼", (5.4, 4.8, 3.4), "#fef3c7", "#92400e", 4),
        ("res-coastal-villa", "滨水度假别墅", (4.6, 3.1, 3.9), "#f8fafc", "#0284c7", 2),
        ("res-twin-flat", "双拼住宅楼", (5.2, 7.8, 3.0), "#e2e8f0", "#64748b", 7),
        ("res-staff-quarters", "员工生活楼", (5.8, 5.6, 2.8), "#e5e0d8", "#52525b", 5),
    ]
    for iid, nm, sz, wall, trim, fl in res_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "住宅建筑", sz, "residential_tower",
            params={"floors": fl, "wall": wall, "trim": trim, "balconies": True},
        ))

    # 商业建筑 (+16)
    com_defs = [
        ("com-office-twin", "双子甲级写字楼", (5.6, 15.0, 4.2), "#38bdf8", "#1e293b", 3, True),
        ("com-cbd-spire", "CBD摩天大厦", (4.2, 18.5, 4.2), "#0ea5e9", "#0f172a", 4, True),
        ("com-mall-atrium", "城市购物中心", (7.6, 4.8, 6.2), "#7dd3fc", "#334155", 2, False),
        ("com-hotel-star", "五星级商务酒店", (5.0, 11.8, 3.6), "#bae6fd", "#475569", 3, True),
        ("com-plaza-podium", "商业裙楼综合体", (6.8, 7.2, 5.2), "#60a5fa", "#334155", 3, False),
        ("com-tech-hq", "科技研发总部大楼", (6.2, 9.4, 4.4), "#38bdf8", "#1e293b", 3, True),
        ("com-finance-center", "金融中心大厦", (4.6, 16.0, 4.6), "#93c5fd", "#1e3a8a", 3, True),
        ("com-retail-street", "精品商业街区", (6.8, 3.2, 3.4), "#fbbf24", "#475569", 2, False),
        ("com-auto-4s", "汽车4S展厅", (6.0, 3.4, 4.4), "#e0f2fe", "#334155", 1, False),
        ("com-soho-hub", "SOHO创业大厦", (4.8, 10.2, 3.6), "#67e8f9", "#3f3f46", 3, True),
        ("com-bank-branch", "智慧银行网点", (4.6, 4.2, 3.6), "#93c5fd", "#1e293b", 2, False),
        ("com-expo-hall", "会展商业馆", (7.8, 4.4, 5.6), "#7dd3fc", "#475569", 2, False),
        ("com-media-tower", "传媒广电大楼", (4.4, 13.8, 4.0), "#38bdf8", "#312e81", 3, True),
        ("com-incubator", "创新孵化器大楼", (5.4, 8.2, 4.0), "#a5f3fc", "#334155", 3, True),
        ("com-boutique-hotel", "精品设计酒店", (4.6, 7.4, 3.4), "#cbd5e1", "#475569", 2, False),
        ("com-supermarket", "大型生鲜商超", (6.6, 3.6, 5.0), "#60a5fa", "#475569", 1, False),
    ]
    for iid, nm, sz, gl, fr, tr, fn in com_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "商业建筑", sz, "office_tower",
            params={"tiers": tr, "glass": gl, "frame": fr, "fins": fn},
        ))

    # 工厂建筑 (+12)
    fac_defs = [
        ("fac-steel-workshop", "钢结构标准厂房", (7.6, 4.6, 5.2), "#64748b", "#38bdf8"),
        ("fac-assembly-hall", "总装生产车间", (8.2, 4.8, 5.6), "#475569", "#f59e0b"),
        ("fac-cleanroom", "精密电子洁净厂房", (6.8, 4.2, 4.8), "#e2e8f0", "#0284c7"),
        ("fac-pharma-gmp", "生物医药GMP车间", (6.4, 4.4, 4.6), "#f1f5f9", "#0ea5e9"),
        ("fac-food-plant", "食品加工厂房", (6.6, 4.0, 4.8), "#e5e7eb", "#10b981"),
        ("fac-auto-stamping", "汽车冲压车间", (8.0, 5.2, 5.4), "#52525b", "#f97316"),
        ("fac-warehouse-logi", "现代化物流仓库", (8.4, 4.4, 5.6), "#94a3b8", "#2563eb"),
        ("fac-cold-storage", "冷链低温库", (7.0, 4.6, 5.0), "#cbd5e1", "#06b6d4"),
        ("fac-packaging-hall", "包装分拣车间", (7.2, 4.0, 4.8), "#64748b", "#eab308"),
        ("fac-textile-mill", "智能纺纱厂房", (7.4, 4.2, 5.0), "#71717a", "#38bdf8"),
        ("fac-battery-gigafab", "新能源电池厂房", (8.4, 4.8, 5.6), "#334155", "#22c55e"),
        ("fac-machining-bay", "数控机加车间", (7.0, 4.4, 4.8), "#475569", "#60a5fa"),
    ]
    for iid, nm, sz, wall, acc in fac_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "工厂建筑", sz, "factory_hall",
            params={"wall": wall, "accent": acc, "vents": 3, "skylight": True},
        ))

    # 工业建筑 (+12)
    ind_defs = [
        ("ind-power-plant", "综合能源电站厂房", (7.2, 5.4, 5.0), "#475569", "#ef4444"),
        ("ind-chem-reactor-hall", "化工反应主厂房", (6.4, 6.2, 4.8), "#64748b", "#f59e0b"),
        ("ind-smelter-hall", "冶金冶炼厂房", (7.8, 5.8, 5.2), "#3f3f46", "#f97316"),
        ("ind-cement-kiln-house", "水泥粉磨厂房", (7.0, 5.6, 4.6), "#78716c", "#94a3b8"),
        ("ind-boiler-house", "集中供热锅炉房", (5.8, 5.2, 4.4), "#52525b", "#dc2626"),
        ("ind-water-plant-house", "水厂加药滤池房", (6.6, 3.8, 4.8), "#cbd5e1", "#0284c7"),
        ("ind-wastewater-house", "污水预处理车间", (6.4, 4.0, 4.6), "#94a3b8", "#0d9488"),
        ("ind-hangar-aircraft", "飞机维修机库", (8.6, 5.2, 6.4), "#64748b", "#38bdf8"),
        ("ind-grain-depot", "智能化粮仓厂房", (7.2, 4.8, 4.8), "#d6d3d1", "#ca8a04"),
        ("ind-substation-house", "220kV变电主控楼", (5.6, 4.2, 4.0), "#cbd5e1", "#2563eb"),
        ("ind-gas-station", "LNG加气站罩棚", (6.2, 3.6, 4.4), "#e2e8f0", "#16a34a"),
        ("ind-coal-prep-plant", "选煤筛分主厂房", (6.8, 6.0, 4.8), "#334155", "#eab308"),
    ]
    for iid, nm, sz, wall, acc in ind_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "工业建筑", sz, "factory_hall",
            params={"wall": wall, "accent": acc, "vents": 4, "stacks": True},
        ))

    # 公共建筑 (+13)
    pub_defs = [
        ("pub-hospital-main", "三甲医院门诊楼", (6.8, 8.6, 4.6), "#f8fafc", "#ef4444"),
        ("pub-school-teaching", "智慧校园教学楼", (7.2, 5.6, 3.8), "#fef2f2", "#b91c1c"),
        ("pub-library-modern", "城市图书馆", (6.0, 4.8, 5.0), "#e2e8f0", "#0284c7"),
        ("pub-museum-hall", "城市规划馆", (6.6, 4.6, 5.4), "#cbd5e1", "#38bdf8"),
        ("pub-stadium-bowl", "体育中心场馆", (8.0, 4.2, 6.8), "#e2e8f0", "#0ea5e9"),
        ("pub-rail-station", "高铁站房主楼", (8.4, 4.6, 5.2), "#f1f5f9", "#2563eb"),
        ("pub-fire-station", "智慧消防站", (5.8, 4.0, 4.2), "#f8fafc", "#dc2626"),
        ("pub-police-center", "公安指挥中心", (5.6, 6.8, 4.2), "#e2e8f0", "#1d4ed8"),
        ("pub-civic-service", "政务服务中心", (6.4, 5.4, 4.4), "#f1f5f9", "#0284c7"),
        ("pub-art-theater", "文化艺术大剧院", (7.0, 4.8, 5.6), "#e5e7eb", "#a855f7"),
        ("pub-airport-terminal", "航站楼指廊", (8.8, 4.2, 5.2), "#e0f2fe", "#334155"),
        ("pub-bus-terminal", "公交枢纽站房", (6.6, 3.8, 4.4), "#dbeafe", "#0284c7"),
        ("pub-research-lab", "科学实验室大楼", (6.0, 6.4, 4.2), "#f1f5f9", "#14b8a6"),
    ]
    for iid, nm, sz, wall, acc in pub_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "公共建筑", sz, "civic_pavilion",
            params={"accent": acc, "wall": wall, "roof": "#334155", "columns": 8},
        ))

    # 公共设备 (+8)
    peq_defs = [
        ("peq-guard-booth", "园区智慧门岗亭", (2.8, 2.6, 2.4)),
        ("peq-ticket-kiosk", "景区自助售票亭", (2.6, 2.5, 2.2)),
        ("peq-public-restroom", "装配式智慧公厕", (4.2, 2.8, 2.6)),
        ("peq-ev-canopy", "光储充一体车棚", (5.6, 3.0, 3.8)),
        ("peq-waste-station", "智能垃圾分类驿站", (4.0, 2.6, 2.4)),
        ("peq-express-locker", "社区智能快递柜亭", (3.6, 2.4, 1.8)),
        ("peq-info-pavilion", "城市信息服务亭", (2.8, 2.8, 2.6)),
        ("peq-bike-shelter", "共享单车遮阳棚", (5.2, 2.5, 2.4)),
    ]
    for iid, nm, sz in peq_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "公共设备", sz, "kiosk_pavilion",
            params={"body": "#475569", "accent": "#38bdf8", "roof": "#1e293b"},
        ))

    # 构筑物 (+10)
    str_defs = [
        ("str-cooling-tower-hyper", "双曲线冷却塔", (4.2, 6.4, 4.2), "cooling_tower"),
        ("str-water-tower", "高位水塔构筑物", (3.2, 6.8, 3.2), "water_tower"),
        ("str-arch-bridge", "城市景观拱桥", (8.8, 2.8, 3.2), "arch_bridge"),
        ("str-cable-bridge-pylon", "斜拉桥索塔段", (7.6, 6.6, 3.2), "arch_bridge"),
        ("str-toll-plaza", "高速收费站大棚", (8.4, 3.6, 4.0), "toll_gantry"),
        ("str-chimney-stack", "工业脱硫烟囱", (2.4, 8.2, 2.4), "cooling_tower"),
        ("str-silo-cluster", "双联筒仓构筑物", (4.6, 6.2, 2.8), "water_tower"),
        ("str-radar-tower", "空管雷达塔台", (3.0, 7.6, 3.0), "water_tower"),
        ("str-viaduct-pier", "高架桥墩箱梁段", (6.8, 3.4, 2.8), "arch_bridge"),
        ("str-observation-tower", "景区观光瞭望塔", (3.0, 7.8, 3.0), "water_tower"),
    ]
    for iid, nm, sz, arch in str_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "构筑物", sz, arch,
            params={"concrete": "#94a3b8", "steel": "#475569", "accent": "#0284c7"},
        ))

    # 其他建筑 (+6)
    oth_defs = [
        ("oth-pagoda-5f", "传统五层宝塔", (3.0, 6.6, 3.0), "ancient_courtyard"),
        ("oth-archway-gate", "仿古牌坊大门", (4.8, 3.4, 1.4), "ancient_courtyard"),
        ("oth-park-gazebo-hex", "六角飞檐景观亭", (3.2, 3.2, 3.2), "ancient_courtyard"),
        ("oth-glass-conservatory", "植物园温室穹顶", (6.4, 4.0, 5.2), "civic_pavilion"),
        ("oth-landmark-monument", "城市地标纪念碑", (2.8, 6.8, 2.8), "water_tower"),
        ("oth-modular-container-hub", "集装箱模块化驿站", (5.4, 3.2, 3.4), "kiosk_pavilion"),
    ]
    for iid, nm, sz, arch in oth_defs:
        items.append(AssetSpec(
            "buildings", iid, nm, "其他建筑", sz, arch,
            params={"roof": "#334155", "wall": "#e2e8f0", "wood": "#7c4a2d", "accent": "#38bdf8"},
        ))

    assert len(items) == 95, f"buildings expected 95, got {len(items)}"
    return items


def _build_vehicles() -> list[AssetSpec]:
    # Target: +44 (8 -> 52)
    items: list[AssetSpec] = []

    # Hero mining vehicles (2)
    items.append(AssetSpec(
        "vehicles", "mining-dump-truck", "矿用大型自卸车", "货车",
        (3.2, 3.4, 6.8), "vehicle_truck",
        params={"body": "#eab308", "cab": "#f59e0b", "bed": "#ca8a04", "heavy": True},
    ))
    items.append(AssetSpec(
        "vehicles", "mine-cart", "轨道矿车", "特殊车辆",
        (1.4, 1.3, 2.6), "vehicle_railcar",
        params={"body": "#475569", "cargo": "#1e293b"},
    ))

    # 中小型汽车 (+10)
    small_cars = [
        ("sedan-silver", "银色三厢轿车", "#cbd5e1"),
        ("sedan-red", "红色运动轿车", "#dc2626"),
        ("sedan-blue", "蓝色电动轿车", "#2563eb"),
        ("suv-black", "黑色城市SUV", "#1e293b"),
        ("suv-white", "白色新能源SUV", "#f1f5f9"),
        ("suv-green", "墨绿越野SUV", "#14532d"),
        ("taxi-yellow", "城市出租车", "#facc15"),
        ("mpv-business", "商务MPV车", "#334155"),
        ("coupe-orange", "橙色轿跑车", "#ea580c"),
        ("ev-compact", "微型电动代步车", "#38bdf8"),
    ]
    for iid, nm, col in small_cars:
        items.append(AssetSpec(
            "vehicles", iid, nm, "中小型汽车", (1.85, 1.52, 4.45), "vehicle_car",
            params={"body": col, "cabin": "#0f172a"},
        ))

    # 工具类汽车 (+7)
    tool_cars = [
        ("van-cargo-white", "厢式物流面包车", "#f8fafc", "van"),
        ("van-cold-chain", "冷链配送车", "#e0f2fe", "van"),
        ("pickup-orange", "工程抢险皮卡", "#f97316", "pickup"),
        ("sweeper-road", "道路清扫车", "#22c55e", "truck"),
        ("sprinkler-truck", "城市洒水车", "#0ea5e9", "tanker"),
        ("aerial-bucket-truck", "高空作业车", "#eab308", "crane_truck"),
        ("forklift-yellow", "仓储电动叉车", "#f59e0b", "forklift"),
    ]
    for iid, nm, col, kind in tool_cars:
        items.append(AssetSpec(
            "vehicles", iid, nm, "工具类汽车", (2.0, 2.2, 5.1), f"vehicle_{kind}",
            params={"body": col},
        ))

    # 货车 (+8)
    trucks = [
        ("truck-container-blue", "集装箱半挂牵引车", "#2563eb", "container"),
        ("truck-flatbed", "平板运输卡车", "#475569", "flatbed"),
        ("truck-box-logistics", "快递厢式货车", "#f59e0b", "box"),
        ("truck-tanker-oil", "危险品油罐车", "#dc2626", "tanker"),
        ("truck-concrete-mixer", "混凝土搅拌车", "#f97316", "mixer"),
        ("truck-tipper-red", "重型渣土自卸车", "#b91c1c", "truck"),
        ("truck-crane-heavy", "随车起重运输车", "#ca8a04", "crane_truck"),
        ("truck-timber-carrier", "重型大件平板车", "#334155", "flatbed"),
    ]
    for iid, nm, col, kind in trucks:
        arch = "vehicle_truck" if kind in ("box", "flatbed", "container", "truck", "mixer") else f"vehicle_{kind}"
        items.append(AssetSpec(
            "vehicles", iid, nm, "货车", (2.4, 2.9, 6.8), arch,
            params={"body": col, "variant": kind},
        ))

    # 特殊车辆 (+7)
    spec_veh = [
        ("fire-engine-ladder", "消防云梯救援车", "#dc2626", "vehicle_crane_truck"),
        ("police-patrol-car", "公安巡逻警车", "#1e293b", "vehicle_car"),
        ("bus-city-ev", "新能源城市公交车", "#16a34a", "vehicle_bus"),
        ("bus-coach-tour", "旅游大巴客车", "#e2e8f0", "vehicle_bus"),
        ("excavator-yellow", "履带液压挖掘机", "#eab308", "vehicle_excavator"),
        ("bulldozer-heavy", "重型推土机", "#f59e0b", "vehicle_excavator"),
        ("agv-heavy-port", "港口无人集卡", "#0284c7", "vehicle_truck"),
    ]
    for iid, nm, col, arch in spec_veh:
        sz = (2.5, 2.9, 8.2) if arch == "vehicle_bus" else (2.4, 2.6, 5.4)
        items.append(AssetSpec(
            "vehicles", iid, nm, "特殊车辆", sz, arch,
            params={"body": col, "accent": "#38bdf8"},
        ))

    # 飞行器 (+5)
    air_defs = [
        ("heli-rescue", "应急救援直升机", (2.8, 2.2, 6.4), "aircraft_heli", "#dc2626"),
        ("heli-police", "警用巡逻直升机", (2.8, 2.2, 6.4), "aircraft_heli", "#1e293b"),
        ("drone-heavy-cargo", "重载物流无人机", (2.2, 0.9, 2.2), "aircraft_drone", "#0284c7"),
        ("evtol-airtaxi", "eVTOL载人飞行器", (3.6, 1.5, 4.2), "aircraft_drone", "#f8fafc"),
        ("jet-regional", "支线民航客机", (6.8, 2.4, 7.2), "aircraft_plane", "#e2e8f0"),
    ]
    for iid, nm, sz, arch, col in air_defs:
        items.append(AssetSpec(
            "vehicles", iid, nm, "飞行器", sz, arch,
            params={"body": col},
        ))

    # 船舶 (+5)
    ship_defs = [
        ("ship-container-mega", "集装箱货轮", (2.8, 2.8, 8.6), "#1e3a8a"),
        ("ship-tugboat", "港口拖轮", (2.2, 2.1, 4.8), "#dc2626"),
        ("ship-patrol", "海事执法巡逻艇", (1.9, 1.9, 5.2), "#f8fafc"),
        ("ship-ferry-car", "滚装客渡船", (2.6, 2.4, 7.2), "#0284c7"),
        ("ship-bulk-carrier", "散货运输船", (2.6, 2.3, 7.8), "#7f1d1d"),
    ]
    for iid, nm, sz, col in ship_defs:
        items.append(AssetSpec(
            "vehicles", iid, nm, "船舶", sz, "ship_vessel",
            params={"hull": col, "deck": "#475569"},
        ))

    assert len(items) == 44, f"vehicles expected 44, got {len(items)}"
    return items


def _build_outdoor() -> list[AssetSpec]:
    # Target: +98 (10 -> 108)
    items: list[AssetSpec] = []

    # Template hero outdoor machinery (2)
    items.append(AssetSpec(
        "outdoor", "tbm-shield-machine", "隧道盾构机", "城市重型设备",
        (3.4, 3.4, 8.5), "tbm_shield",
        params={"hull": "#0284c7", "cutter": "#f59e0b", "steel": "#64748b"},
    ))
    items.append(AssetSpec(
        "outdoor", "mining-conveyor", "矿井皮带输送机", "城市重型设备",
        (1.8, 2.2, 6.4), "conveyor_truss",
        params={"frame": "#eab308", "belt": "#1e293b"},
    ))

    # 健身器材 (9)
    gym_names = [
        ("fitness-elliptical", "室外椭圆漫步机"),
        ("fitness-pullup-bar", "双位单杠引体架"),
        ("fitness-leg-press", "双位蹬力器"),
        ("fitness-waist-twister", "三位扭腰器"),
        ("fitness-chest-press", "双位推举训练器"),
        ("fitness-parallel-bars", "室外双杠"),
        ("fitness-rowing-machine", "室外划船器"),
        ("fitness-rider", "室外健骑机"),
        ("fitness-ab-bench", "仰卧起坐板"),
    ]
    for idx, (iid, nm) in enumerate(gym_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "健身器材", (1.2, 1.6, 1.0), "outdoor_prop",
            params={"kind": "gym", "variant": idx, "accent": "#f97316", "frame": "#334155"},
        ))

    # 楼顶设施 (10)
    roof_names = [
        ("rooftop-hvac-unit", "楼顶中央空调主机", (2.2, 1.4, 1.6)),
        ("rooftop-chiller-dual", "双机头冷水机组", (2.8, 1.6, 1.8)),
        ("rooftop-solar-array", "屋顶光伏发电方阵", (3.2, 0.9, 2.4)),
        ("rooftop-antenna-5g", "楼顶5G通信基站塔", (1.2, 3.2, 1.2)),
        ("rooftop-exhaust-fan", "排烟离心风机组", (1.4, 1.2, 1.4)),
        ("rooftop-water-tank", "屋顶不锈钢消防水箱", (2.4, 1.6, 2.0)),
        ("rooftop-helipad-mark", "楼顶直升机停机坪", (4.8, 0.25, 4.8)),
        ("rooftop-skylight-dome", "采光玻璃天窗罩", (2.6, 0.9, 2.0)),
        ("rooftop-cooling-bank", "模块化冷却塔组", (2.6, 1.8, 1.6)),
        ("rooftop-lightning-rod", "避雷针塔架", (0.8, 3.4, 0.8)),
    ]
    for idx, (iid, nm, sz) in enumerate(roof_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "楼顶设施", sz, "outdoor_prop",
            params={"kind": "rooftop", "variant": idx, "frame": "#64748b", "accent": "#38bdf8"},
        ))

    # 安防设施 (9)
    sec_names = [
        ("sec-ptz-pole", "立杆球机监控立柱", (0.6, 3.6, 0.6)),
        ("sec-box-camera", "枪机卡口抓拍杆", (0.8, 3.8, 0.8)),
        ("sec-perimeter-radar", "周界防入侵雷达", (0.9, 2.4, 0.9)),
        ("sec-barrier-gate", "智能车牌识别道闸", (1.4, 1.2, 3.6)),
        ("sec-bollard-retract", "液压升降防冲撞柱", (0.6, 0.9, 0.6)),
        ("sec-face-turnstile", "室外人脸识别闸机", (1.4, 1.4, 1.2)),
        ("sec-sos-column", "一键报警紧急呼叫柱", (0.6, 2.4, 0.6)),
        ("sec-infrared-beam", "红外对射周界立柱", (0.5, 1.6, 0.5)),
        ("sec-drone-dock", "无人机自动机库巢", (1.6, 1.2, 1.6)),
    ]
    for idx, (iid, nm, sz) in enumerate(sec_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "安防设施", sz, "outdoor_prop",
            params={"kind": "security", "variant": idx, "frame": "#cbd5e1", "accent": "#ef4444"},
        ))

    # 城市重型设备 (8)
    heavy_names = [
        ("heavy-tower-crane-tall", "建筑塔式起重机", (5.2, 8.6, 2.0)),
        ("heavy-gantry-crane", "门式龙门吊机", (6.4, 5.4, 2.8)),
        ("heavy-quay-crane", "港口岸桥集装箱吊", (6.8, 7.2, 3.2)),
        ("heavy-piling-rig", "旋挖钻机打桩设备", (2.6, 6.2, 3.4)),
        ("heavy-concrete-pump", "混凝土泵车臂架", (2.6, 4.8, 5.2)),
        ("heavy-mobile-crane", "轮式全地面起重机", (2.6, 4.2, 5.8)),
        ("heavy-crawler-crane", "履带式起重机", (3.2, 6.0, 4.2)),
        ("heavy-stacker-reclaimer", "堆取料机装备", (5.8, 4.4, 4.8)),
    ]
    for idx, (iid, nm, sz) in enumerate(heavy_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "城市重型设备", sz, "heavy_machinery",
            params={"variant": idx, "body": "#f59e0b", "frame": "#334155"},
        ))

    # 城市设施 (12)
    city_names = [
        ("city-bus-shelter", "智慧电子公交站台", (4.2, 2.6, 1.6)),
        ("city-smart-pole", "多杆合一智慧路灯", (0.8, 4.8, 0.8)),
        ("city-digital-totem", "户外LED信息导视牌", (1.2, 2.8, 0.5)),
        ("city-ev-charger-fast", "双枪直流快充桩", (0.9, 1.9, 0.7)),
        ("city-bike-rack", "公共自行车停放桩", (3.2, 1.0, 1.0)),
        ("city-trash-recycle", "分类环保垃圾箱", (1.2, 1.1, 0.6)),
        ("city-news-kiosk", "城市便民书报亭", (2.4, 2.5, 2.0)),
        ("city-mailbox-post", "市政邮筒信箱", (0.6, 1.3, 0.6)),
        ("city-tree-grate", "行道树铸铁树篦子", (1.6, 0.15, 1.6)),
        ("city-solar-bench", "太阳能无线充电长椅", (2.0, 0.95, 0.7)),
        ("city-weather-kiosk", "微型空气质量监测站", (0.8, 2.6, 0.8)),
        ("city-wayfinding-sign", "街区行人指路牌", (0.9, 2.6, 0.4)),
    ]
    for idx, (iid, nm, sz) in enumerate(city_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "城市设施", sz, "outdoor_prop",
            params={"kind": "city", "variant": idx, "frame": "#475569", "accent": "#38bdf8"},
        ))

    # 货物 (10)
    cargo_names = [
        ("cargo-container-blue-20", "20尺标准集装箱（蓝）", (1.6, 1.5, 3.2), "#2563eb"),
        ("cargo-container-green-40", "40尺高柜集装箱（绿）", (1.6, 1.7, 5.2), "#16a34a"),
        ("cargo-container-orange", "危险品专用集装箱（橙）", (1.6, 1.5, 3.2), "#ea580c"),
        ("cargo-pallet-boxes", "木托盘堆码纸箱", (1.4, 1.3, 1.2), "#b45309"),
        ("cargo-steel-drums", "化工油桶托盘组", (1.4, 1.1, 1.4), "#0284c7"),
        ("cargo-ibc-tote", "IBC吨桶储液箱", (1.2, 1.2, 1.2), "#e2e8f0"),
        ("cargo-cable-reels", "工业高压电缆盘", (1.4, 1.5, 1.0), "#d97706"),
        ("cargo-steel-coils", "冷轧钢卷垛组", (1.8, 1.2, 1.6), "#64748b"),
        ("cargo-pipe-bundle", "无缝钢管捆扎垛", (1.4, 0.9, 3.4), "#475569"),
        ("cargo-crate-wooden", "出口木质包装箱", (1.6, 1.3, 1.6), "#a16207"),
    ]
    for idx, (iid, nm, sz, col) in enumerate(cargo_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "货物", sz, "cargo_prop",
            params={"variant": idx, "body": col},
        ))

    # 公园设施 (10)
    park_names = [
        ("park-pergola-wood", "防腐木景观花架廊", (4.2, 2.8, 2.6)),
        ("park-fountain-tier", "多层石材喷泉池", (3.6, 1.9, 3.6)),
        ("park-sculpture-ring", "现代不锈钢环雕塑", (2.2, 3.4, 1.2)),
        ("park-planter-stone", "景观花岗岩树池", (1.8, 0.7, 1.8)),
        ("park-boardwalk-seg", "滨水木栈道模块", (3.6, 0.4, 2.2)),
        ("park-lawn-lamp", "庭院草坪照明灯", (0.4, 0.9, 0.4)),
        ("park-swing-set", "儿童双人秋千架", (2.8, 2.4, 1.6)),
        ("park-slide-play", "儿童组合滑梯", (3.4, 2.4, 2.2)),
        ("park-drinking-fountain", "景区直饮水台", (0.7, 1.1, 0.7)),
        ("park-picnic-table", "户外野餐桌椅组", (2.0, 0.85, 1.6)),
    ]
    for idx, (iid, nm, sz) in enumerate(park_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "公园设施", sz, "outdoor_prop",
            params={"kind": "park", "variant": idx, "frame": "#78533a", "accent": "#22c55e"},
        ))

    # 其他设施 (10)
    other_names = [
        ("other-flagpole-3", "三联升旗旗杆组", (2.6, 5.8, 0.6)),
        ("other-billboard-t", "高速T型立柱广告牌", (4.2, 4.8, 1.2)),
        ("other-clock-tower-sm", "广场景观钟表柱", (1.2, 4.2, 1.2)),
        ("other-solar-flower", "智能向日葵光伏树", (2.2, 3.2, 2.2)),
        ("other-led-arch", "园区迎宾发光拱门", (4.8, 3.6, 0.8)),
        ("other-stage-truss", "户外桁架舞台棚", (5.4, 3.8, 3.8)),
        ("other-tent-pavilion", "白色张拉膜凉棚", (4.0, 3.0, 4.0)),
        ("other-stone-lion", "传统石狮雕塑座", (1.0, 1.5, 1.3)),
        ("other-gate-pillar", "石材园区大门柱", (1.2, 3.0, 1.2)),
    ]
    for idx, (iid, nm, sz) in enumerate(other_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "其他设施", sz, "outdoor_prop",
            params={"kind": "other", "variant": idx, "frame": "#64748b", "accent": "#f59e0b"},
        ))

    # 公共设备 (9)
    peq2_names = [
        ("pub-fire-cabinet", "室外消火栓箱柜", (0.9, 1.5, 0.5)),
        ("pub-transformer-box", "箱式配电变压器", (2.2, 1.8, 1.6)),
        ("pub-charging-canopy", "两轮车充电棚", (3.8, 2.4, 1.8)),
        ("pub-water-pump-box", "二次供水增压泵箱", (1.8, 1.4, 1.2)),
        ("pub-gas-regulator", "燃气调压箱柜", (1.4, 1.5, 0.9)),
        ("pub-telecom-junction", "光交接箱户外柜", (1.0, 1.6, 0.6)),
        ("pub-aed-station", "户外应急AED急救亭", (0.9, 1.8, 0.6)),
        ("pub-defog-cannon", "工地抑尘雾炮机", (1.6, 2.0, 1.8)),
        ("pub-air-monitor-box", "噪声扬尘在线监测仪", (0.8, 2.8, 0.8)),
    ]
    for idx, (iid, nm, sz) in enumerate(peq2_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "公共设备", sz, "outdoor_prop",
            params={"kind": "pub_eq", "variant": idx, "frame": "#94a3b8", "accent": "#ef4444"},
        ))

    # 构件 (11)
    comp_names = [
        ("comp-railing-steel", "不锈钢安全护栏段", (3.0, 1.1, 0.2)),
        ("comp-fence-wrought", "园区铁艺围墙段", (3.2, 1.8, 0.25)),
        ("comp-stairs-steel", "室外钢结构楼梯", (1.6, 2.6, 3.4)),
        ("comp-ramp-accessible", "无障碍坡道构件", (3.6, 0.7, 1.4)),
        ("comp-canopy-glass", "玻璃雨棚挑檐构件", (3.6, 0.6, 1.8)),
        ("comp-louver-facade", "铝合金百叶幕墙单元", (2.4, 3.2, 0.3)),
        ("comp-pipe-rack", "厂区架空管廊支架", (3.2, 3.4, 1.4)),
        ("comp-cable-bridge", "户外电缆桥架转弯段", (2.8, 0.5, 2.0)),
        ("comp-column-hbeam", "H型钢厂房立柱", (0.6, 4.2, 0.6)),
        ("comp-roof-truss-space", "空间网架屋盖单元", (4.0, 0.9, 4.0)),
    ]
    for idx, (iid, nm, sz) in enumerate(comp_names):
        items.append(AssetSpec(
            "outdoor", iid, nm, "构件", sz, "structural_component",
            params={"variant": idx, "steel": "#64748b", "glass": "#38bdf8"},
        ))

    assert len(items) == 98, f"outdoor expected 98, got {len(items)}"
    return items


def _build_furniture() -> list[AssetSpec]:
    # Target: +4 (4 -> 8)
    return [
        AssetSpec("furniture", "exec-desk-l", "经理L型办公桌", "家具", (2.2, 0.78, 1.8), "furniture_piece", params={"kind": "desk_l", "wood": "#8b5e3c", "metal": "#334155"}),
        AssetSpec("furniture", "office-chair-ergo", "人体工学办公椅", "家具", (0.72, 1.18, 0.72), "furniture_piece", params={"kind": "chair", "fabric": "#1e293b", "metal": "#cbd5e1"}),
        AssetSpec("furniture", "reception-desk", "大厅弧形接待台", "家具", (2.8, 1.1, 1.1), "furniture_piece", params={"kind": "reception", "stone": "#f1f5f9", "wood": "#92400e"}),
        AssetSpec("furniture", "basketball-stand", "标准移动篮球架", "运动器材", (1.8, 3.4, 2.2), "furniture_piece", params={"kind": "basketball", "frame": "#2563eb", "board": "#e0f2fe"}),
    ]


def _build_samples() -> list[AssetSpec]:
    # Target: +2 (5 -> 7)
    return [
        AssetSpec("samples", "laptop", "笔记本电脑", "", (0.42, 0.30, 0.32), "sample_prop", params={"kind": "laptop", "body": "#94a3b8", "screen": "#0ea5e9"}),
        AssetSpec("samples", "smart-speaker", "智能音箱", "", (0.24, 0.34, 0.24), "sample_prop", params={"kind": "speaker", "body": "#1e293b", "ring": "#38bdf8"}),
    ]


def _build_traffic_kit() -> list[AssetSpec]:
    # Target: +96 (5 -> 101)
    items: list[AssetSpec] = []

    # 设施 (48)
    fac_list = [
        ("tk-guardrail-w", "波形梁钢护栏"),
        ("tk-guardrail-double", "中央双面防撞护栏"),
        ("tk-jersey-barrier", "水泥防撞隔离墩"),
        ("tk-water-barrier", "注水施工围挡墩"),
        ("tk-cone-orange", "反光交通锥桶"),
        ("tk-cone-tall", "警示立柱反光筒"),
        ("tk-speed-bump", "橡胶减速带"),
        ("tk-wheel-stop", "停车场车轮挡车器"),
        ("tk-convex-mirror", "广角凸面镜立柱"),
        ("tk-toll-booth", "高速公路收费亭"),
        ("tk-etc-gantry", "ETC门架龙门架"),
        ("tk-signal-cantilever", "悬臂式信号灯杆"),
        ("tk-signal-pedestrian", "人行横道红绿灯"),
        ("tk-crosswalk-beacon", "行人过街警示柱"),
        ("tk-radar-speed", "雷达车速反馈屏"),
        ("tk-vms-overhead", "跨线可变情报板"),
        ("tk-sound-barrier", "高架声屏障隔音墙"),
        ("tk-crash-cushion", "匝道防撞缓冲垫"),
        ("tk-lane-separator", "机非隔离护栏"),
        ("tk-subway-entrance", "地铁站出入口雨棚"),
        ("tk-bus-bay-island", "BRT公交站台岛"),
        ("tk-tunnel-portal", "公路隧道洞门段"),
        ("tk-tunnel-fan", "隧道射流风机组"),
        ("tk-tunnel-light", "隧道LED照明灯带"),
        ("tk-bridge-railing", "桥梁防撞钢护栏"),
        ("tk-parking-gate", "停车场智能道闸"),
        ("tk-parking-meter", "路侧智慧咪表桩"),
        ("tk-ev-bus-charger", "公交场站大功率充电机"),
        ("tk-weigh-station", "治超动态称重台"),
        ("tk-cat-eye-stud", "太阳能道钉轮廓标"),
        ("tk-anti-glare-board", "中央防眩板组"),
        ("tk-pedestrian-bridge", "人行天桥标准段"),
        ("tk-traffic-cabinet", "交通信号控制机柜"),
        ("tk-camera-epolice", "电子警察抓拍龙门架"),
        ("tk-fog-beacon", "团雾诱导发光立柱"),
        ("tk-snow-fence", "防风雪栅栏段"),
        ("tk-emergency-phone", "高速紧急救援电话亭"),
        ("tk-fire-hydrant-road", "道路地下消火栓井"),
        ("tk-manhole-cover", "智慧监测井盖"),
        ("tk-curb-ramp", "无障碍缘石坡道"),
        ("tk-bike-lane-curb", "非机动车道隔离墩"),
        ("tk-zebra-crosswalk", "人行横道斑马线模块"),
        ("tk-stop-line-pad", "路口停止线标线块"),
        ("tk-bus-shelter-tk", "智慧交通候车亭"),
        ("tk-rail-crossing-gate", "道口自动栏木机"),
        ("tk-helipad-beacon", "起降坪边界助航灯"),
        ("tk-port-bollard", "码头系船柱"),
        ("tk-runway-edge-light", "跑道边灯组件"),
    ]
    for idx, (iid, nm) in enumerate(fac_list):
        sz = (4.8, 3.6, 1.2) if ("gantry" in iid or "vms" in iid or "bridge" in iid or "tunnel-portal" in iid) else (1.8, 1.6, 1.0)
        items.append(AssetSpec(
            "traffic-kit", iid, nm, "设施", sz, "traffic_facility",
            params={"variant": idx, "steel": "#64748b", "accent": "#f59e0b"},
        ))

    # 标识牌 (48)
    sign_list = [
        ("tk-sign-speed-30", "限速30标志牌", "circle", "#dc2626"),
        ("tk-sign-speed-40", "限速40标志牌", "circle", "#dc2626"),
        ("tk-sign-speed-60", "限速60标志牌", "circle", "#dc2626"),
        ("tk-sign-speed-80", "限速80标志牌", "circle", "#dc2626"),
        ("tk-sign-speed-100", "限速100标志牌", "circle", "#dc2626"),
        ("tk-sign-speed-120", "限速120标志牌", "circle", "#dc2626"),
        ("tk-sign-stop", "停车让行八角牌", "octagon", "#dc2626"),
        ("tk-sign-yield", "减速让行倒三角牌", "triangle_inv", "#dc2626"),
        ("tk-sign-no-entry", "禁止驶入标志牌", "circle", "#dc2626"),
        ("tk-sign-no-parking", "禁止停车标志牌", "circle", "#2563eb"),
        ("tk-sign-no-uturn", "禁止掉头标志牌", "circle", "#dc2626"),
        ("tk-sign-no-left", "禁止左转标志牌", "circle", "#dc2626"),
        ("tk-sign-no-right", "禁止右转标志牌", "circle", "#dc2626"),
        ("tk-sign-no-truck", "禁止货车通行牌", "circle", "#dc2626"),
        ("tk-sign-no-horn", "禁止鸣笛标志牌", "circle", "#dc2626"),
        ("tk-sign-straight", "直行指示标志牌", "circle", "#2563eb"),
        ("tk-sign-turn-left", "左转指示标志牌", "circle", "#2563eb"),
        ("tk-sign-turn-right", "右转指示标志牌", "circle", "#2563eb"),
        ("tk-sign-roundabout", "环岛行驶标志牌", "circle", "#2563eb"),
        ("tk-sign-oneway", "单行线指示牌", "rect", "#2563eb"),
        ("tk-sign-parking-p", "P停车场指示牌", "rect", "#2563eb"),
        ("tk-sign-crosswalk", "人行横道蓝底牌", "rect", "#2563eb"),
        ("tk-sign-bus-lane", "公交专用道标志牌", "rect", "#2563eb"),
        ("tk-sign-school", "注意儿童警告牌", "triangle", "#eab308"),
        ("tk-sign-pedestrian", "注意行人警告牌", "triangle", "#eab308"),
        ("tk-sign-curve-left", "向左急弯警告牌", "triangle", "#eab308"),
        ("tk-sign-curve-right", "向右急弯警告牌", "triangle", "#eab308"),
        ("tk-sign-winding", "连续弯路警告牌", "triangle", "#eab308"),
        ("tk-sign-steep-down", "陡坡下坡警告牌", "triangle", "#eab308"),
        ("tk-sign-slippery", "易滑路面警告牌", "triangle", "#eab308"),
        ("tk-sign-tunnel", "前方隧道警告牌", "triangle", "#eab308"),
        ("tk-sign-merge", "注意合流警告牌", "triangle", "#eab308"),
        ("tk-sign-crossroad", "十字交叉路口牌", "triangle", "#eab308"),
        ("tk-sign-workzone", "前方施工警告牌", "triangle", "#f97316"),
        ("tk-sign-danger", "注意危险感叹号牌", "triangle", "#eab308"),
        ("tk-sign-height-45", "限高4.5米标志牌", "circle", "#dc2626"),
        ("tk-sign-width-30", "限宽3.0米标志牌", "circle", "#dc2626"),
        ("tk-sign-weight-30t", "限重30吨标志牌", "circle", "#dc2626"),
        ("tk-sign-hwy-exit", "高速出口绿色指路牌", "board", "#15803d"),
        ("tk-sign-hwy-dist", "高速里程预告牌", "board", "#15803d"),
        ("tk-sign-hwy-service", "高速服务区指示牌", "board", "#15803d"),
        ("tk-sign-hwy-toll", "收费站前方预告牌", "board", "#15803d"),
        ("tk-sign-city-dir", "城市道路蓝底指路牌", "board", "#1d4ed8"),
        ("tk-sign-scenic-dir", "景区棕色指路牌", "board", "#78350f"),
        ("tk-sign-chevron-left", "急弯左向线形诱导标", "rect", "#eab308"),
        ("tk-sign-chevron-right", "急弯右向线形诱导标", "rect", "#eab308"),
        ("tk-sign-etc-lane", "ETC专用车道牌", "rect", "#15803d"),
        ("tk-sign-ev-charging", "新能源汽车充电站牌", "rect", "#16a34a"),
    ]
    for idx, (iid, nm, shp, col) in enumerate(sign_list):
        sz = (2.2, 2.4, 0.4) if shp == "board" else (0.9, 2.1, 0.4)
        items.append(AssetSpec(
            "traffic-kit", iid, nm, "标识牌", sz, "traffic_sign",
            params={"shape": shp, "color": col, "variant": idx},
        ))

    assert len(items) == 96, f"traffic-kit expected 96, got {len(items)}"
    return items


def _build_agri_kit() -> list[AssetSpec]:
    # Target: +11 (4 -> 15)
    specs = [
        ("agri-drip-station", "水肥一体化滴灌首部", (1.6, 1.5, 1.2)),
        ("agri-weather-station", "田间自动气象站", (1.1, 3.2, 1.1)),
        ("agri-insect-lamp", "太阳能杀虫灯柱", (0.7, 2.6, 0.7)),
        ("agri-sprinkler-pivot", "指针式喷灌机臂架", (4.8, 2.2, 1.4)),
        ("agri-grain-silo", "不锈钢储粮立筒仓", (2.4, 4.6, 2.4)),
        ("agri-tractor", "农用大马力拖拉机", (2.0, 2.2, 3.6)),
        ("agri-harvester", "联合收割机", (2.6, 2.6, 4.4)),
        ("agri-hydroponic-rack", "多层立体水培架", (2.2, 2.1, 1.0)),
        ("agri-pump-house", "农田灌溉泵房柜", (1.8, 1.6, 1.4)),
        ("agri-soil-probe", "墒情监测物联网柱", (0.6, 1.8, 0.6)),
        ("agri-drone-sprayer", "农用植保喷洒无人机", (1.8, 0.7, 1.8)),
    ]
    return [
        AssetSpec("agri-kit", iid, nm, "", sz, "agri_unit", params={"variant": idx})
        for idx, (iid, nm, sz) in enumerate(specs)
    ]


def _build_interior_kit() -> list[AssetSpec]:
    # Target: +33 (3 -> 36)
    specs = [
        ("int-sofa-l", "现代布艺L型沙发", (2.8, 0.9, 1.9), "sofa"),
        ("int-sofa-single", "单人休闲扶手沙发", (1.0, 0.88, 0.95), "sofa"),
        ("int-coffee-table", "大理石圆茶几", (1.1, 0.45, 1.1), "table"),
        ("int-tv-console", "简约实木电视柜", (2.2, 0.55, 0.48), "cabinet"),
        ("int-dining-table", "六人实木餐桌椅组", (2.0, 0.78, 1.1), "dining"),
        ("int-wardrobe-door", "四门衣柜组合", (2.0, 2.2, 0.62), "cabinet"),
        ("int-bookshelf-tall", "开放式铁艺书架", (1.6, 2.1, 0.42), "shelf"),
        ("int-kitchen-island", "现代厨房中岛台", (2.2, 0.92, 1.0), "counter"),
        ("int-kitchen-cabinet", "整体厨柜操作台", (2.8, 2.1, 0.65), "cabinet"),
        ("int-bed-king", "双人主卧大床", (2.1, 1.15, 2.3), "bed"),
        ("int-bedside-table", "床头柜台灯组合", (0.55, 0.72, 0.45), "cabinet"),
        ("int-office-workstation-4", "四人办公卡位组", (2.8, 1.15, 1.5), "desk_group"),
        ("int-office-workstation-2", "双人对称工位", (1.6, 1.15, 1.4), "desk_group"),
        ("int-conf-table-long", "大型长条会议桌", (4.2, 0.78, 1.5), "dining"),
        ("int-conf-chair", "会议室网布座椅", (0.65, 1.05, 0.65), "chair"),
        ("int-file-cabinet", "钢制三层资料文件柜", (0.95, 1.85, 0.45), "cabinet"),
        ("int-reception-counter", "企业大厅前台台面", (3.0, 1.08, 0.95), "counter"),
        ("int-bar-stool", "高脚吧台椅", (0.48, 0.95, 0.48), "chair"),
        ("int-lab-bench", "实验室中央实验台", (2.8, 0.9, 1.2), "counter"),
        ("int-fume-hood", "实验室通风橱柜", (1.5, 2.2, 0.85), "cabinet"),
        ("int-display-showcase", "展厅玻璃陈列展柜", (1.4, 2.0, 0.65), "shelf"),
        ("int-display-island", "零售中岛陈列货架", (2.0, 1.45, 0.9), "shelf"),
        ("int-supermarket-shelf", "商超双面货架", (2.2, 1.9, 0.95), "shelf"),
        ("int-locker-bank", "员工更衣储物柜组", (1.8, 1.95, 0.5), "cabinet"),
        ("int-potted-ficus", "室内大型绿植盆栽", (0.7, 1.65, 0.7), "planter"),
        ("int-partition-screen", "办公磨砂玻璃隔断", (2.4, 1.8, 0.15), "partition"),
        ("int-pendant-ring", "环形吊灯灯具", (1.1, 0.8, 1.1), "lamp"),
        ("int-floor-lamp", "现代落地阅读灯", (0.45, 1.75, 0.45), "lamp"),
        ("int-projector-screen", "会议投影大屏白板", (2.6, 1.6, 0.18), "screen"),
        ("int-water-dispenser", "立式直饮水机", (0.42, 1.22, 0.42), "cabinet"),
        ("int-copier-mfp", "商用高速复合一体机", (0.72, 1.15, 0.68), "cabinet"),
        ("int-vanity-bath", "卫生间洗手台镜柜", (1.2, 1.9, 0.55), "counter"),
        ("int-waiting-bench", "大厅三人联排候诊椅", (1.9, 0.82, 0.65), "sofa"),
    ]
    return [
        AssetSpec("interior-kit", iid, nm, "", sz, "interior_piece", params={"kind": kd, "variant": idx})
        for idx, (iid, nm, sz, kd) in enumerate(specs)
    ]


def _build_datacenter_kit() -> list[AssetSpec]:
    # Target: +23 (4 -> 27)
    items: list[AssetSpec] = []
    # Hero substation GIS switchgear
    items.append(AssetSpec(
        "datacenter-kit", "substation-gis", "GIS组合电器开关站", "",
        (3.4, 2.5, 1.8), "datacenter_unit",
        params={"kind": "gis", "variant": 0},
    ))
    specs = [
        ("dc-server-rack-open", "42U网孔双开机柜", (0.8, 2.15, 1.1), "rack"),
        ("dc-blade-rack", "高密度刀片服务器柜", (0.8, 2.15, 1.2), "rack"),
        ("dc-storage-array", "全闪存存储阵列机柜", (0.85, 2.1, 1.1), "rack"),
        ("dc-network-core", "核心交换机网络柜", (0.8, 2.15, 1.0), "rack"),
        ("dc-cold-aisle-pod", "微模块冷通道封闭舱", (3.2, 2.45, 2.8), "pod"),
        ("dc-crac-cooling", "行级精密空调机组", (0.65, 2.15, 1.15), "crac"),
        ("dc-crac-room", "机房立式恒温恒湿空调", (1.6, 2.15, 0.95), "crac"),
        ("dc-ups-cabinet", "模块化UPS主机柜", (0.85, 2.05, 1.05), "ups"),
        ("dc-battery-rack", "磷酸铁锂电池柜组", (1.2, 2.05, 0.9), "ups"),
        ("dc-pdu-cabinet", "精密配电列头柜", (0.8, 2.05, 0.85), "pdu"),
        ("dc-hv-switchgear", "10kV高压中置开关柜", (1.0, 2.2, 1.4), "pdu"),
        ("dc-dry-transformer", "干式配电变压器柜", (1.6, 2.0, 1.2), "transformer"),
        ("dc-diesel-generator", "柴发集装箱备用电源", (2.4, 2.6, 5.4), "generator"),
        ("dc-chiller-water", "水冷离心冷水机组", (2.2, 2.2, 3.8), "chiller"),
        ("dc-cable-tray-3tier", "三层强弱电桥架段", (2.6, 0.85, 0.6), "tray"),
        ("dc-raised-floor", "防静电通风架空地板", (2.4, 0.4, 2.4), "floor"),
        ("dc-kvm-console", "运维KVM操作控制台", (1.6, 1.25, 0.95), "console"),
        ("dc-monitoring-wall", "机房动环监控大屏墙", (3.4, 2.2, 0.4), "wall"),
        ("dc-fire-fm200", "七氟丙烷气体灭火瓶组", (1.6, 1.85, 0.65), "fire"),
        ("dc-busway-tap", "智能母线槽插接箱段", (2.4, 0.45, 0.35), "tray"),
        ("dc-edge-micro-dc", "一体化边缘微型机房", (1.2, 2.15, 1.25), "rack"),
        ("dc-liquid-cooling-cdu", "液冷CDU冷量分配单元", (0.9, 2.05, 1.15), "crac"),
    ]
    for idx, (iid, nm, sz, kd) in enumerate(specs, start=1):
        items.append(AssetSpec(
            "datacenter-kit", iid, nm, "", sz, "datacenter_unit",
            params={"kind": kd, "variant": idx},
        ))
    assert len(items) == 23, f"datacenter-kit expected 23, got {len(items)}"
    return items


def _build_medical_kit() -> list[AssetSpec]:
    # Target: +21 (4 -> 25)
    specs = [
        ("med-ct-scanner", "螺旋CT扫描仪", (2.2, 2.1, 2.8), "ring_scanner"),
        ("med-pet-ct", "PET-CT融合影像仪", (2.3, 2.15, 3.2), "ring_scanner"),
        ("med-dr-xray", "悬吊式DR拍片机", (2.2, 2.4, 2.0), "xray"),
        ("med-dsa-angio", "DSA血管造影机", (2.0, 2.3, 2.2), "c_arm"),
        ("med-operating-table", "电动液压手术台", (0.85, 1.1, 2.1), "table"),
        ("med-shadowless-lamp", "双头LED无影手术灯", (1.4, 2.2, 1.4), "lamp"),
        ("med-anesthesia", "多功能麻醉机", (0.85, 1.45, 0.78), "cart"),
        ("med-ventilator", "ICU有创呼吸机", (0.65, 1.5, 0.65), "cart"),
        ("med-icu-pendant", "医用电动吊塔气柱", (0.95, 2.3, 0.95), "pendant"),
        ("med-monitor-stand", "多参数生命体征监护仪", (0.55, 1.5, 0.55), "cart"),
        ("med-infusion-tower", "四通道输液泵架", (0.5, 1.75, 0.5), "stand"),
        ("med-dialysis", "血液透析机", (0.72, 1.48, 0.72), "cart"),
        ("med-dental-chair", "综合口腔治疗牙椅", (1.35, 1.55, 1.9), "chair"),
        ("med-autoclave", "大型脉动真空灭菌器", (1.2, 1.95, 1.4), "cabinet"),
        ("med-biosafety-cab", "二级生物安全柜", (1.5, 2.1, 0.85), "cabinet"),
        ("med-pharmacy-dispenser", "智能自动发药机柜", (2.2, 2.2, 1.1), "cabinet"),
        ("med-nurse-station", "智慧病房护士站台", (3.2, 1.15, 1.2), "station"),
        ("med-stretcher-trolley", "急诊液压转运平车", (0.82, 0.98, 2.05), "table"),
        ("med-crash-cart", "抢救急救车除颤仪", (0.8, 1.25, 0.6), "cart"),
        ("med-wheelchair", "医用折叠轮椅", (0.68, 0.98, 0.95), "wheelchair"),
        ("med-oxygen-manifold", "医用制氧中心机组", (2.0, 2.0, 1.3), "cabinet"),
    ]
    return [
        AssetSpec("medical-kit", iid, nm, "", sz, "medical_unit", params={"kind": kd, "variant": idx})
        for idx, (iid, nm, sz, kd) in enumerate(specs)
    ]


def _build_military_kit() -> list[AssetSpec]:
    # Target: +81 (5 -> 86)
    items: list[AssetSpec] = []

    # 导弹类 (16)
    missile_defs = [
        ("mil-sam-launcher", "防空导弹发射车", (2.5, 3.0, 6.8)),
        ("mil-icbm-tel", "洲际导弹发射车", (2.8, 3.4, 9.2)),
        ("mil-coastal-missile", "岸舰导弹发射车", (2.5, 2.9, 7.0)),
        ("mil-mlrs-heavy", "重型远程火箭炮车", (2.5, 2.8, 6.6)),
        ("mil-sam-fixed-quad", "固定四联装防空发射架", (2.6, 3.1, 3.2)),
        ("mil-vls-cell-8", "八单元垂直发射井", (2.8, 1.4, 2.2)),
        ("mil-anti-ship-pod", "反舰导弹箱式发射架", (2.2, 2.0, 4.4)),
        ("mil-cruise-missile", "巡航导弹展示弹体", (0.9, 1.1, 4.8)),
        ("mil-ballistic-missile", "战术弹道导弹弹体", (1.1, 1.3, 5.6)),
        ("mil-manpads-tripod", "便携式防空导弹架", (1.2, 1.5, 1.4)),
        ("mil-ciws-gatling", "近防炮导弹合一系统", (2.2, 2.6, 2.2)),
        ("mil-missile-reload", "导弹装填运输车", (2.5, 2.8, 6.8)),
        ("mil-radar-guidance", "导弹制导雷达车", (2.5, 3.3, 6.2)),
        ("mil-short-sam-track", "履带野战防空导弹车", (2.6, 2.8, 5.6)),
        ("mil-atgm-turret", "反坦克导弹发射车", (2.2, 2.2, 4.6)),
        ("mil-decoy-launcher", "无源干扰箔条发射器", (1.6, 1.5, 1.6)),
    ]
    for idx, (iid, nm, sz) in enumerate(missile_defs):
        items.append(AssetSpec(
            "military-kit", iid, nm, "导弹类", sz, "military_missile",
            params={"variant": idx, "olive": "#3f4f36"},
        ))

    # 装甲车 (17)
    armor_defs = [
        ("mil-mbt-main", "主战坦克"),
        ("mil-mbt-desert", "荒漠涂装主战坦克"),
        ("mil-ifv-tracked", "履带步兵战车"),
        ("mil-ifv-wheeled-8x8", "8x8轮式步战车"),
        ("mil-apc-amphibious", "两栖装甲输送车"),
        ("mil-spg-155", "155mm自行榴弹炮"),
        ("mil-spaag-twin", "双管自行高射炮"),
        ("mil-mrap-4x4", "防雷反伏击装甲车"),
        ("mil-recon-scout", "轻型装甲侦察车"),
        ("mil-command-apc", "装甲野战指挥车"),
        ("mil-armored-ambulance", "履带装甲救护车"),
        ("mil-bridge-layer", "装甲架桥工程车"),
        ("mil-mine-clearer", "扫雷破障装甲车"),
        ("mil-recovery-arv", "装甲抢修牵引车"),
        ("mil-mortar-carrier", "120mm自行迫榴炮"),
        ("mil-at-tank-destroyer", "轮式突击炮车"),
        ("mil-ugv-combat", "无人履带战斗机器人"),
    ]
    for idx, (iid, nm) in enumerate(armor_defs):
        col = "#b59d6b" if "desert" in iid else "#3b4732"
        items.append(AssetSpec(
            "military-kit", iid, nm, "装甲车", (2.6, 2.3, 5.4), "military_armor",
            params={"variant": idx, "olive": col},
        ))

    # 掩体 (16)
    bunker_defs = [
        ("mil-bunker-command", "地下钢筋指挥掩体", (4.4, 2.1, 4.0)),
        ("mil-bunker-pillbox", "机枪火力碉堡掩体", (3.2, 1.8, 3.2)),
        ("mil-bunker-artillery", "火炮半地下掩蔽部", (4.8, 2.2, 4.6)),
        ("mil-bunker-hangar", "加固军机掩体机堡", (6.2, 3.2, 5.8)),
        ("mil-bunker-ammo", "覆土式弹药储存库", (4.6, 2.2, 5.0)),
        ("mil-bunker-radar-dome", "雷达天线罩防空掩体", (3.6, 3.8, 3.6)),
        ("mil-trench-sandbag", "沙袋战壕防线模块", (4.0, 1.3, 1.6)),
        ("mil-watchtower-guard", "边防哨所瞭望塔", (2.2, 4.8, 2.2)),
        ("mil-hesco-wall", "防爆笼防御围墙段", (4.2, 1.8, 1.1)),
        ("mil-dragons-teeth", "反坦克三角锥障碍", (3.6, 0.95, 1.6)),
        ("mil-tent-command", "野战迷彩指挥帐篷", (4.4, 2.4, 3.6)),
        ("mil-tent-medical", "野战方舱医疗帐篷", (4.6, 2.4, 3.8)),
        ("mil-shelter-iso", "军用三防机动方舱", (2.5, 2.4, 5.2)),
        ("mil-comm-tower-mil", "野战高机动通信塔", (1.6, 5.6, 1.6)),
        ("mil-revetment-u", "U型防护防爆掩墙", (4.4, 2.2, 3.6)),
        ("mil-checkpoint-bar", "军事检查站岗哨", (3.8, 2.6, 2.4)),
    ]
    for idx, (iid, nm, sz) in enumerate(bunker_defs):
        items.append(AssetSpec(
            "military-kit", iid, nm, "掩体", sz, "military_bunker",
            params={"variant": idx, "concrete": "#6b7068", "olive": "#4a543c"},
        ))

    # 舰船 (16)
    ship_defs = [
        ("mil-ship-destroyer", "导弹驱逐舰", (2.2, 2.6, 8.6)),
        ("mil-ship-frigate", "隐身护卫舰", (1.9, 2.3, 7.4)),
        ("mil-ship-cruiser", "大型防空巡洋舰", (2.4, 2.8, 9.2)),
        ("mil-ship-lhd", "两栖攻击舰", (2.8, 3.0, 9.0)),
        ("mil-ship-lpd", "船坞登陆舰", (2.4, 2.5, 8.0)),
        ("mil-ship-sub-nuclear", "攻击型核潜艇", (1.5, 1.8, 7.8)),
        ("mil-ship-sub-diesel", "常规动力潜艇", (1.4, 1.6, 6.4)),
        ("mil-ship-corvette", "轻型导弹护卫艇", (1.6, 1.9, 5.6)),
        ("mil-ship-missile-boat", "双体穿浪导弹艇", (1.8, 1.6, 4.8)),
        ("mil-ship-supply", "综合远洋补给舰", (2.5, 2.7, 8.4)),
        ("mil-ship-hospital", "海上医疗医院船", (2.3, 2.5, 7.6)),
        ("mil-ship-minesweeper", "扫雷猎雷舰", (1.6, 1.8, 5.2)),
        ("mil-ship-hovercraft", "气垫登陆艇", (2.4, 1.5, 4.6)),
        ("mil-ship-usv", "无人作战水面艇", (1.3, 1.1, 3.8)),
        ("mil-ship-tracking", "航天远洋测量船", (2.3, 2.9, 7.8)),
        ("mil-ship-coastguard", "海警万吨巡逻舰", (2.1, 2.4, 7.2)),
    ]
    for idx, (iid, nm, sz) in enumerate(ship_defs):
        items.append(AssetSpec(
            "military-kit", iid, nm, "舰船", sz, "military_ship",
            params={"variant": idx, "hull": "#64748b"},
        ))

    # 飞行器 (16)
    air_defs = [
        ("mil-jet-stealth-j20", "重型隐身战斗机", (4.6, 1.4, 6.2), "jet"),
        ("mil-jet-fighter-multirole", "多用途歼击机", (4.2, 1.4, 5.6), "jet"),
        ("mil-jet-carrier-born", "舰载折叠翼战机", (4.4, 1.4, 5.6), "jet"),
        ("mil-jet-bomber", "战略隐身轰炸机", (6.8, 1.5, 5.4), "jet"),
        ("mil-jet-transport-y20", "大型军用运输机", (6.6, 2.4, 6.8), "plane"),
        ("mil-jet-tanker", "空中加油机", (6.4, 2.3, 6.6), "plane"),
        ("mil-jet-ew", "电子战干扰飞机", (4.4, 1.5, 5.6), "jet"),
        ("mil-jet-maritime-patrol", "反潜巡逻机", (5.8, 2.1, 6.0), "plane"),
        ("mil-heli-attack", "重型武装直升机", (3.0, 1.9, 5.4), "heli"),
        ("mil-heli-transport", "重型运输直升机", (3.2, 2.2, 6.2), "heli"),
        ("mil-heli-asw", "舰载反潜直升机", (2.8, 1.9, 5.2), "heli"),
        ("mil-tiltrotor", "倾转旋翼运输机", (5.2, 2.0, 5.4), "plane"),
        ("mil-uav-male", "中高空察打一体无人机", (4.8, 1.0, 3.6), "uav"),
        ("mil-uav-stealth-wing", "飞翼隐身无人战机", (4.6, 0.8, 3.2), "uav"),
        ("mil-uav-hale", "高空长航时侦察无人机", (5.6, 1.1, 3.8), "uav"),
        ("mil-uav-loitering", "巡飞弹蜂群发射架", (1.6, 1.4, 2.0), "uav"),
    ]
    for idx, (iid, nm, sz, kind) in enumerate(air_defs):
        items.append(AssetSpec(
            "military-kit", iid, nm, "飞行器", sz, "military_air",
            params={"kind": kind, "variant": idx},
        ))

    assert len(items) == 81, f"military-kit expected 81, got {len(items)}"
    return items


def _build_crops_kit() -> list[AssetSpec]:
    # Target: +15 (4 -> 19)
    specs = [
        ("crop-corn", "玉米植株", (0.7, 1.85, 0.7), "#4d7c0f", "#eab308"),
        ("crop-rice", "水稻禾丛", (0.65, 0.95, 0.65), "#65a30d", "#facc15"),
        ("crop-soybean", "大豆苗株", (0.65, 0.85, 0.65), "#22c55e", "#a3e635"),
        ("crop-cotton", "棉花植株", (0.8, 1.15, 0.8), "#3f6212", "#f8fafc"),
        ("crop-apple-tree", "矮化苹果果树", (1.8, 2.4, 1.8), "#15803d", "#ef4444"),
        ("crop-grape-trellis", "葡萄棚架", (2.2, 2.0, 1.6), "#16a34a", "#7e22ce"),
        ("crop-tea-bush", "梯田茶树垄", (1.8, 0.95, 1.0), "#166534", "#4ade80"),
        ("crop-strawberry", "草莓高架槽", (1.6, 0.65, 0.8), "#22c55e", "#e11d48"),
        ("crop-watermelon", "西瓜藤蔓瓜地", (1.5, 0.45, 1.5), "#15803d", "#166534"),
        ("crop-chili", "辣椒植株", (0.7, 0.95, 0.7), "#16a34a", "#dc2626"),
        ("crop-eggplant", "茄子植株", (0.75, 1.0, 0.75), "#15803d", "#6b21a8"),
        ("crop-lettuce", "结球生菜", (0.6, 0.42, 0.6), "#4ade80", "#86efac"),
        ("crop-carrot", "胡萝卜苗垄", (0.9, 0.48, 0.9), "#22c55e", "#f97316"),
        ("crop-sugarcane", "甘蔗丛", (0.85, 2.4, 0.85), "#3f6212", "#84cc16"),
        ("crop-rapeseed", "油菜花田块", (1.4, 1.05, 1.4), "#4d7c0f", "#facc15"),
    ]
    return [
        AssetSpec("crops-kit", iid, nm, "", sz, "crop_plant", params={"leaf": leaf, "fruit": fr, "variant": idx})
        for idx, (iid, nm, sz, leaf, fr) in enumerate(specs)
    ]


def build_all_generation_specs() -> list[AssetSpec]:
    new_specs = (
        _build_buildings()
        + _build_vehicles()
        + _build_outdoor()
        + _build_furniture()
        + _build_samples()
        + _build_traffic_kit()
        + _build_agri_kit()
        + _build_interior_kit()
        + _build_datacenter_kit()
        + _build_medical_kit()
        + _build_military_kit()
        + _build_crops_kit()
    )
    assert len(new_specs) == 523, f"Expected 523 new specs, got {len(new_specs)}"
    return MIGRATED_SPECS + new_specs


CATEGORY_META: dict[str, tuple[str, str, list[str]]] = {
    "ai-samples": ("AI建模", "基础模型", []),
    "vegetation": ("植被", "模型库", ["全部", "推荐", "风格化", "乔木", "草本植物", "灌木", "水生植物", "鸟瞰树"]),
    "buildings": ("建筑物", "模型库", ["全部", "住宅建筑", "商业建筑", "工厂建筑", "公共建筑", "公共设备", "构筑物", "其他建筑", "工业建筑"]),
    "vehicles": ("交通工具", "模型库", ["全部", "中小型汽车", "工具类汽车", "货车", "特殊车辆", "飞行器", "船舶"]),
    "outdoor": ("室外装饰", "模型库", ["全部", "健身器材", "楼顶设施", "安防设施", "城市重型设备", "城市设施", "货物", "公园设施", "其他设施", "公共设备", "构件"]),
    "furniture": ("家具装饰", "模型库", ["全部", "家具", "运动器材"]),
    "equipment": ("设备", "模型库", ["全部", "公共设施", "公共设备"]),
    "traffic": ("交通设施", "模型库", ["全部", "路灯", "道路", "基础设施", "构筑物", "道路设施"]),
    "people-animals": ("人和动物", "模型库", ["全部", "人物", "鸟类", "鱼类", "家畜"]),
    "environment": ("环境", "模型库", ["全部", "地形", "岩石"]),
    "samples": ("商品样品", "模型库", []),
    "sprites": ("精灵图", "模型库", []),
    "traffic-kit": ("交通套件", "模型套件", ["全部", "设施", "标识牌"]),
    "agri-kit": ("农业基础", "模型套件", []),
    "industrial-kit": ("工业套件", "模型套件", ["全部", "机械臂", "AGV", "物流生产", "仓储", "货物", "生产设备", "化工", "环境治理", "锻造熔炼", "储能电力", "污水处理"]),
    "interior-kit": ("室内家具", "模型套件", []),
    "datacenter-kit": ("机房套件", "模型套件", []),
    "medical-kit": ("医疗设备", "模型套件", []),
    "military-kit": ("军事模型", "模型套件", ["全部", "导弹类", "装甲车", "掩体", "舰船", "飞行器"]),
    "crops-kit": ("农作物", "模型套件", []),
}
