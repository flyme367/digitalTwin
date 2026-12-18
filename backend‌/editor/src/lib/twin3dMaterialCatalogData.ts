/**
 * Synced official Shanhaibi (山海鲸 v4.7.14) 68-material catalog data & preset builder.
 * Generated from `materials_synced_manifest.json`; all thumbnails & textures live under `/kits/materials/`.
 */
import type { Twin3DPreset } from "@/lib/editorTypes"

export type SyncedMaterialIndexType = "pbr-material" | "water-material" | "decal-v2"

export type SyncedMaterialTextures = {
  albedo?: string
  bump?: string
  metallic?: string
  lightmap?: string
  decal?: string
}

export type SyncedMaterialOptions = {
  albedoColor?: string
  roughness?: number
  metallic?: number
  albedoStrength?: number
  normalStrength?: number
  albedoUvScale?: [number, number]
  backfaceCulling?: boolean
  ssrEnabled?: boolean
  f0Coeff?: number
  depthOffset?: number
  receiveSnow?: boolean
  receiveWater?: boolean
  disableLighting?: boolean
  albedoAlphaChannel?: boolean
  normalSpace?: "tangent" | "object"
  transparencyMode?: "opaque"
  waterAlpha?: number
  foamWidth?: number
  animSpeed?: number
  depthAlphaFactor?: number
}

export type SyncedMaterialCatalogEntry = {
  slug: string
  name: string
  subCategory: string
  tertiaryTag?: string
  categoryTags: readonly string[]
  vip: boolean
  indexType: SyncedMaterialIndexType
  thumbnailUrl: string
  fallbackHex: string
  textures: SyncedMaterialTextures
  options: SyncedMaterialOptions
}

export const SHANHAIBI_SYNCED_MATERIALS: readonly SyncedMaterialCatalogEntry[] = [
  {
    "slug": "3d-mat-187",
    "name": "白墙砖",
    "subCategory": "石材",
    "tertiaryTag": "墙砖",
    "categoryTags": [
      "墙砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-187.webp",
    "fallbackHex": "#ddd7d3",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-187_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-187_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-187_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0
    }
  },
  {
    "slug": "3d-mat-235",
    "name": "大理石白",
    "subCategory": "石材",
    "tertiaryTag": "大理石",
    "categoryTags": [
      "大理石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-235.webp",
    "fallbackHex": "#ebebeb",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-235_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-235_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-235_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.5,
      "albedoStrength": 1,
      "ssrEnabled": false,
      "f0Coeff": 0,
      "depthOffset": 0
    }
  },
  {
    "slug": "3d-mat-238",
    "name": "大理石黑",
    "subCategory": "石材",
    "tertiaryTag": "大理石",
    "categoryTags": [
      "大理石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-238.webp",
    "fallbackHex": "#3d3f3e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-238_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-238_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-238_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.99
    }
  },
  {
    "slug": "3d-mat-239",
    "name": "铺路石01",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-239.webp",
    "fallbackHex": "#7e827e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-239_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-239_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-239_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.3,
      "normalStrength": 1
    }
  },
  {
    "slug": "3d-mat-240",
    "name": "铺路石02",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-240.webp",
    "fallbackHex": "#9d9a91",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-240_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-240_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-240_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.31
    }
  },
  {
    "slug": "3d-mat-241",
    "name": "仿古黑砖",
    "subCategory": "石材",
    "tertiaryTag": "墙砖",
    "categoryTags": [
      "墙砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-241.webp",
    "fallbackHex": "#605f5d",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-241_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-241_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-241_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.25,
      "albedoUvScale": [
        2,
        1
      ]
    }
  },
  {
    "slug": "3d-mat-242",
    "name": "水磨石地砖",
    "subCategory": "石材",
    "tertiaryTag": "水磨石",
    "categoryTags": [
      "水磨石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-242.webp",
    "fallbackHex": "#dbd9db",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-242_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-242_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-242_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "albedoUvScale": [
        1,
        1
      ]
    }
  },
  {
    "slug": "3d-mat-245",
    "name": "深色地砖",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-245.webp",
    "fallbackHex": "#767677",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-245_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-245_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-245_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.2,
      "albedoStrength": 1,
      "albedoUvScale": [
        1,
        1
      ]
    }
  },
  {
    "slug": "3d-mat-246",
    "name": "条形铺路石",
    "subCategory": "石材",
    "tertiaryTag": "铺路石",
    "categoryTags": [
      "铺路石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-246.webp",
    "fallbackHex": "#8d8f8c",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-246_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-246_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-246_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.2,
      "normalStrength": 1
    }
  },
  {
    "slug": "3d-mat-251",
    "name": "白墙",
    "subCategory": "石材",
    "tertiaryTag": "墙砖",
    "categoryTags": [
      "墙砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-251.webp",
    "fallbackHex": "#d7d7d6",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-251_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-251_bump.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-252",
    "name": "红墙",
    "subCategory": "石材",
    "tertiaryTag": "墙砖",
    "categoryTags": [
      "墙砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-252.webp",
    "fallbackHex": "#96644e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-252_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-252_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0.25,
      "albedoUvScale": [
        1,
        1
      ]
    }
  },
  {
    "slug": "3d-mat-378",
    "name": "深色花岗岩",
    "subCategory": "石材",
    "tertiaryTag": "花岗岩",
    "categoryTags": [
      "花岗岩"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-378.webp",
    "fallbackHex": "#7c8087",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-378_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-378_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0.5,
      "normalStrength": 1,
      "albedoUvScale": [
        2,
        2
      ],
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-462",
    "name": "户外墙砖",
    "subCategory": "石材",
    "tertiaryTag": "墙砖",
    "categoryTags": [
      "墙砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-462.webp",
    "fallbackHex": "#7f7670",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-462_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-462_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-462_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "ssrEnabled": false,
      "f0Coeff": 0,
      "depthOffset": 0,
      "albedoAlphaChannel": false
    }
  },
  {
    "slug": "3d-mat-476",
    "name": "文化砖01",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-476.webp",
    "fallbackHex": "#948d83",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-476_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-476_bump.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-083c0f167a64",
    "name": "停车位铺面石",
    "subCategory": "石材",
    "tertiaryTag": "铺路石",
    "categoryTags": [
      "铺路石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-083c0f167a64.webp",
    "fallbackHex": "#a2a17f",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-083c0f167a64_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-083c0f167a64_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-083c0f167a64_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-481",
    "name": "灰色地砖",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-481.webp",
    "fallbackHex": "#969794",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-481_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-481_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-481_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-482",
    "name": "仿古旧墙砖",
    "subCategory": "石材",
    "tertiaryTag": "墙砖",
    "categoryTags": [
      "墙砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-482.webp",
    "fallbackHex": "#514b43",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-482_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-482_bump.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-486",
    "name": "地砖浅灰色",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-486.webp",
    "fallbackHex": "#b6b5b2",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-486_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-486_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-486_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1.5,
      "normalStrength": 0.5,
      "albedoUvScale": [
        1,
        2
      ],
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-489",
    "name": "人形铺路石仿古",
    "subCategory": "石材",
    "tertiaryTag": "铺路石",
    "categoryTags": [
      "铺路石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-489.webp",
    "fallbackHex": "#545454",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-489_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-489_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-489_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1.5,
      "normalStrength": 0.5,
      "albedoUvScale": [
        1,
        1
      ],
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-627",
    "name": "广场地砖",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-627.webp",
    "fallbackHex": "#97928d",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-627_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-627_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-627_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0
    }
  },
  {
    "slug": "3d-mat-628",
    "name": "广场地砖2",
    "subCategory": "石材",
    "tertiaryTag": "地砖",
    "categoryTags": [
      "地砖"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-628.webp",
    "fallbackHex": "#858581",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-628_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-628_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-628_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.2,
      "albedoStrength": 1,
      "albedoUvScale": [
        1,
        1
      ]
    }
  },
  {
    "slug": "3d-mat-5f5d0590ab21",
    "name": "地面拼砖",
    "subCategory": "石材",
    "tertiaryTag": "铺路石",
    "categoryTags": [
      "铺路石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-5f5d0590ab21.webp",
    "fallbackHex": "#ceccc8",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-5f5d0590ab21_albedo.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.86,
      "metallic": 0,
      "albedoStrength": 0.6,
      "albedoUvScale": [
        10,
        10
      ],
      "transparencyMode": "opaque"
    }
  },
  {
    "slug": "3d-mat-226",
    "name": "金属（带斑）",
    "subCategory": "金属",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-226.webp",
    "fallbackHex": "#7e7e7e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-226_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-226_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-226_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 1,
      "normalStrength": 1
    }
  },
  {
    "slug": "3d-mat-232",
    "name": "金属（划痕）",
    "subCategory": "金属",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-232.webp",
    "fallbackHex": "#97999c",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-232_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-232_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-232_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 1,
      "albedoStrength": 1
    }
  },
  {
    "slug": "3d-mat-233",
    "name": "金属（拉丝）",
    "subCategory": "金属",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-233.webp",
    "fallbackHex": "#7d8994",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-233_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-233_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-233_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 1,
      "albedoStrength": 1.9,
      "normalStrength": 2
    }
  },
  {
    "slug": "3d-mat-234",
    "name": "金属",
    "subCategory": "金属",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-234.webp",
    "fallbackHex": "#929598",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-234_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-234_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-234_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 1,
      "albedoStrength": 1
    }
  },
  {
    "slug": "3d-mat-248",
    "name": "条形钢",
    "subCategory": "金属",
    "categoryTags": [
      "金属制品"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-248.webp",
    "fallbackHex": "#999b9e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-248_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-248_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-248_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.5,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-249",
    "name": "条形钢（蓝）",
    "subCategory": "金属",
    "categoryTags": [
      "金属制品"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-249.webp",
    "fallbackHex": "#2faeda",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-249_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-249_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-249_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0.69,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-253",
    "name": "条形钢（黄）",
    "subCategory": "金属",
    "categoryTags": [
      "金属制品"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-253.webp",
    "fallbackHex": "#da995e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-253_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-253_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-253_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.5,
      "normalStrength": 1,
      "albedoUvScale": [
        2,
        2
      ],
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-479",
    "name": "金属板01",
    "subCategory": "金属",
    "categoryTags": [
      "金属制品"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-479.webp",
    "fallbackHex": "#787f7f",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-479_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-479_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-479_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-64648e887eec",
    "name": "钢索",
    "subCategory": "金属",
    "categoryTags": [
      "金属制品"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-64648e887eec.webp",
    "fallbackHex": "#565551",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-64648e887eec_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-64648e887eec_bump.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 0.4,
      "metallic": 1,
      "albedoStrength": 1.5,
      "normalStrength": 0.64,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-224",
    "name": "草地",
    "subCategory": "自然",
    "tertiaryTag": "草皮",
    "categoryTags": [
      "草皮"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-224.webp",
    "fallbackHex": "#3f5418",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-224_albedo.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0
    }
  },
  {
    "slug": "3d-mat-227",
    "name": "泥土01",
    "subCategory": "自然",
    "tertiaryTag": "土地",
    "categoryTags": [
      "土地"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-227.webp",
    "fallbackHex": "#95734e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-227_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-227_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0,
      "normalStrength": 1
    }
  },
  {
    "slug": "3d-mat-228",
    "name": "泥土02",
    "subCategory": "自然",
    "tertiaryTag": "土地",
    "categoryTags": [
      "土地"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-228.webp",
    "fallbackHex": "#967858",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-228_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-228_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-228_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0,
      "albedoUvScale": [
        1,
        1
      ]
    }
  },
  {
    "slug": "3d-mat-229",
    "name": "泥土03",
    "subCategory": "自然",
    "tertiaryTag": "土地",
    "categoryTags": [
      "土地"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-229.webp",
    "fallbackHex": "#d1a174",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-229_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-229_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "ssrEnabled": false,
      "f0Coeff": 0,
      "depthOffset": 0,
      "albedoAlphaChannel": false
    }
  },
  {
    "slug": "3d-mat-230",
    "name": "泥土04",
    "subCategory": "自然",
    "tertiaryTag": "土地",
    "categoryTags": [
      "土地"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-230.webp",
    "fallbackHex": "#6e4227",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-230_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-230_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0
    }
  },
  {
    "slug": "3d-mat-453",
    "name": "岩石01",
    "subCategory": "自然",
    "tertiaryTag": "岩石",
    "categoryTags": [
      "岩石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-453.webp",
    "fallbackHex": "#5e564c",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-453_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-453_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-453_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-454",
    "name": "岩石02",
    "subCategory": "自然",
    "tertiaryTag": "岩石",
    "categoryTags": [
      "岩石"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-454.webp",
    "fallbackHex": "#352d22",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-454_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-454_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-454_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-472",
    "name": "落叶草地",
    "subCategory": "自然",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-472.webp",
    "fallbackHex": "#978359",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-472_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-472_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "ssrEnabled": false,
      "f0Coeff": 0,
      "depthOffset": 0,
      "albedoAlphaChannel": false
    }
  },
  {
    "slug": "3d-mat-485",
    "name": "稀疏草地",
    "subCategory": "自然",
    "tertiaryTag": "草皮",
    "categoryTags": [
      "草皮"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-485.webp",
    "fallbackHex": "#817f6a",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-485_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-485_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-485_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1.5,
      "normalStrength": 0.5,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-655",
    "name": "公园草地",
    "subCategory": "自然",
    "tertiaryTag": "草皮",
    "categoryTags": [
      "草皮"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-655.webp",
    "fallbackHex": "#5f702e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-655_albedo.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 1,
      "albedoUvScale": [
        3,
        3
      ],
      "f0Coeff": 0
    }
  },
  {
    "slug": "3d-mat-063bbd799cda",
    "name": "浅色草地",
    "subCategory": "自然",
    "tertiaryTag": "草皮",
    "categoryTags": [
      "草皮"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-063bbd799cda.webp",
    "fallbackHex": "#5a7236",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-063bbd799cda_albedo.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.91,
      "metallic": 0,
      "albedoUvScale": [
        10,
        10
      ],
      "transparencyMode": "opaque"
    }
  },
  {
    "slug": "3d-mat-247",
    "name": "松木",
    "subCategory": "木材",
    "categoryTags": [
      "木纹"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-247.webp",
    "fallbackHex": "#ceab75",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-247_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-247_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-247_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.2,
      "normalStrength": 2,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-483",
    "name": "木纹棕色松木",
    "subCategory": "木材",
    "categoryTags": [
      "木纹"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-483.webp",
    "fallbackHex": "#7e6140",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-483_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-483_bump.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-484",
    "name": "松木酒红色",
    "subCategory": "木材",
    "categoryTags": [
      "木纹"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-484.webp",
    "fallbackHex": "#2f1414",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-484_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-484_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-484_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1.5,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-225",
    "name": "基础水泥",
    "subCategory": "地面",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-225.webp",
    "fallbackHex": "#808080",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-225_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-225_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0
    }
  },
  {
    "slug": "3d-mat-231",
    "name": "白灰水泥",
    "subCategory": "地面",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-231.webp",
    "fallbackHex": "#7c7c82",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-231_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-231_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-231_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0.5
    }
  },
  {
    "slug": "3d-mat-236",
    "name": "沥青",
    "subCategory": "地面",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-236.webp",
    "fallbackHex": "#414247",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-236_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-236_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-236_metallic.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1.5
    }
  },
  {
    "slug": "3d-mat-237",
    "name": "灰色沥青",
    "subCategory": "地面",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-237.webp",
    "fallbackHex": "#2b2a2b",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-237_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-237_bump.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 2,
      "normalStrength": 1
    }
  },
  {
    "slug": "3d-mat-250",
    "name": "水泥灰（风化）",
    "subCategory": "地面",
    "categoryTags": [
      "混泥土"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-250.webp",
    "fallbackHex": "#8e877a",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-250_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-250_bump.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-45863b12f8b1",
    "name": "黑色绒毛料",
    "subCategory": "人造物",
    "tertiaryTag": "布料",
    "categoryTags": [
      "布料"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-45863b12f8b1.webp",
    "fallbackHex": "#444852",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-45863b12f8b1_albedo.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 0.72,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "f0Coeff": 0,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-4fb842ed9c63",
    "name": "深色地毯",
    "subCategory": "人造物",
    "tertiaryTag": "地毯",
    "categoryTags": [
      "地毯"
    ],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-4fb842ed9c63.webp",
    "fallbackHex": "#343b48",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-4fb842ed9c63_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-4fb842ed9c63_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-4fb842ed9c63_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1,
      "normalStrength": 1,
      "backfaceCulling": true,
      "f0Coeff": 0,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-488",
    "name": "灰色仿古屋顶",
    "subCategory": "屋顶",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-488.webp",
    "fallbackHex": "#706e68",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-488_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-488_bump.webp",
      "metallic": "/kits/materials/textures/3d-mat-488_metallic.webp"
    },
    "options": {
      "albedoColor": "#acacac",
      "roughness": 1,
      "metallic": 0,
      "albedoStrength": 1.5,
      "normalStrength": 0.5,
      "albedoUvScale": [
        1,
        1
      ],
      "backfaceCulling": true,
      "receiveSnow": true,
      "receiveWater": true,
      "disableLighting": false
    }
  },
  {
    "slug": "3d-mat-a82aa3d0780f",
    "name": "水泥顶",
    "subCategory": "屋顶",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-a82aa3d0780f.webp",
    "fallbackHex": "#78746e",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-a82aa3d0780f_albedo.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0.86,
      "metallic": 0,
      "albedoStrength": 1,
      "albedoUvScale": [
        10,
        10
      ],
      "transparencyMode": "opaque"
    }
  },
  {
    "slug": "3d-mat-a82be83645c3",
    "name": "小河",
    "subCategory": "水",
    "categoryTags": [],
    "vip": false,
    "indexType": "water-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-a82be83645c3.webp",
    "fallbackHex": "#394749",
    "textures": {
      "bump": "/kits/materials/textures/3d-mat-a82be83645c3_bump.webp"
    },
    "options": {
      "albedoColor": "#394749",
      "waterAlpha": 0.7471,
      "foamWidth": 0,
      "animSpeed": 0.2,
      "depthAlphaFactor": 0.01
    }
  },
  {
    "slug": "3d-mat-96878dca8168",
    "name": "湖水",
    "subCategory": "水",
    "categoryTags": [],
    "vip": false,
    "indexType": "water-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-96878dca8168.webp",
    "fallbackHex": "#2e4845",
    "textures": {
      "bump": "/kits/materials/textures/3d-mat-96878dca8168_bump.webp"
    },
    "options": {
      "albedoColor": "#2e4845",
      "waterAlpha": 0.7471,
      "foamWidth": 0,
      "animSpeed": 0.2,
      "depthAlphaFactor": 0.01
    }
  },
  {
    "slug": "3d-mat-fdfd6bb87dd3",
    "name": "洪水",
    "subCategory": "水",
    "categoryTags": [],
    "vip": false,
    "indexType": "water-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-fdfd6bb87dd3.webp",
    "fallbackHex": "#514a47",
    "textures": {
      "bump": "/kits/materials/textures/3d-mat-fdfd6bb87dd3_bump.webp"
    },
    "options": {
      "albedoColor": "#514a47",
      "waterAlpha": 0.7471,
      "foamWidth": 0,
      "animSpeed": 0.2,
      "depthAlphaFactor": 0.01
    }
  },
  {
    "slug": "3d-mat-370",
    "name": "大厦玻璃",
    "subCategory": "玻璃",
    "categoryTags": [],
    "vip": false,
    "indexType": "pbr-material",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-370.webp",
    "fallbackHex": "#374a61",
    "textures": {
      "albedo": "/kits/materials/textures/3d-mat-370_albedo.webp",
      "bump": "/kits/materials/textures/3d-mat-370_bump.webp",
      "lightmap": "/kits/materials/textures/3d-mat-370_lightmap.webp"
    },
    "options": {
      "albedoColor": "#ffffff",
      "roughness": 0,
      "metallic": 0.46,
      "albedoStrength": 2,
      "normalStrength": 0.45,
      "albedoUvScale": [
        5,
        1
      ],
      "ssrEnabled": true
    }
  },
  {
    "slug": "3d-mat-9a37b1571ea1",
    "name": "撒落枫叶",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": false,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-9a37b1571ea1.webp",
    "fallbackHex": "#322b22",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-9a37b1571ea1_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-9f50fb677d6e",
    "name": "落叶堆",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-9f50fb677d6e.webp",
    "fallbackHex": "#2f2c24",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-9f50fb677d6e_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-e04088ca7ae3",
    "name": "漆面磨损",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-e04088ca7ae3.webp",
    "fallbackHex": "#333434",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-e04088ca7ae3_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-fc51cf9c3b0f",
    "name": "墙面擦痕",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-fc51cf9c3b0f.webp",
    "fallbackHex": "#1d1d1d",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-fc51cf9c3b0f_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-ef994f8c63d0",
    "name": "墙面老化",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-ef994f8c63d0.webp",
    "fallbackHex": "#32312f",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-ef994f8c63d0_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-3b55f68919a4",
    "name": "墙皮脱落",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-3b55f68919a4.webp",
    "fallbackHex": "#292826",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-3b55f68919a4_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-0f8bcc77cea0",
    "name": "墙砖剥落",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-0f8bcc77cea0.webp",
    "fallbackHex": "#3b3c3b",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-0f8bcc77cea0_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-049236a047b4",
    "name": "石壁破裂",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-049236a047b4.webp",
    "fallbackHex": "#2e2e2e",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-049236a047b4_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-9a50f93b62da",
    "name": "锈迹斑斑",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-9a50f93b62da.webp",
    "fallbackHex": "#2c2927",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-9a50f93b62da_decal.webp"
    },
    "options": {}
  },
  {
    "slug": "3d-mat-2e1b0a09f8a5",
    "name": "砖墙剥落",
    "subCategory": "贴花",
    "categoryTags": [],
    "vip": true,
    "indexType": "decal-v2",
    "thumbnailUrl": "/kits/materials/thumbs/3d-mat-2e1b0a09f8a5.webp",
    "fallbackHex": "#2f2c29",
    "textures": {
      "decal": "/kits/materials/textures/3d-mat-2e1b0a09f8a5_decal.webp"
    },
    "options": {}
  }
]


function unitColorFromHex(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "")
  if (!/^[\da-f]{6}$/i.test(clean)) return [0.5, 0.6, 0.7]
  return [
    Number((parseInt(clean.slice(0, 2), 16) / 255).toFixed(3)),
    Number((parseInt(clean.slice(2, 4), 16) / 255).toFixed(3)),
    Number((parseInt(clean.slice(4, 6), 16) / 255).toFixed(3)),
  ]
}

function buildSyncedMaterialPresetPayload(
  entry: SyncedMaterialCatalogEntry,
): NonNullable<Twin3DPreset["materialPreset"]> {
  const { textures, options, indexType, name, fallbackHex } = entry
  if (indexType === "water-material") {
    return {
      kind: "water",
      pbr: {
        albedoColor: options.albedoColor ?? fallbackHex,
        ...(textures.bump ? { normalTextureUrl: textures.bump } : {}),
        alpha: options.waterAlpha ?? 0.82,
        roughness: 0.06,
        metallic: 0.02,
        backfaceCulling: false,
        ssrEnabled: true,
        albedoUvScale: [10, 10],
      },
      water: {
        foamWidth: options.foamWidth ?? 0.25,
        animSpeed: options.animSpeed ?? 0.2,
        flowDir: [1, 0],
        depthAlphaFactor: options.depthAlphaFactor ?? 0.08,
        foamEnabled: (options.foamWidth ?? 0) > 0,
        waveshapeType: "normalMap",
        waterType: name === "小河" ? "river" : "pool",
      },
    }
  }
  if (indexType === "decal-v2") {
    return {
      kind: "pbr",
      pbr: {
        albedoColor: "#ffffff",
        ...(textures.decal ? { albedoTextureUrl: textures.decal } : {}),
        albedoAlphaChannel: true,
        transparencyMode: "alphaBlend",
        depthWrite: false,
        backfaceCulling: false,
        depthOffset: 1,
        roughness: 0.75,
        metallic: 0.0,
      },
    }
  }
  return {
    kind: "pbr",
    pbr: {
      albedoColor: options.albedoColor ?? "#ffffff",
      ...(textures.albedo ? { albedoTextureUrl: textures.albedo } : {}),
      ...(textures.bump ? { normalTextureUrl: textures.bump } : {}),
      ...(textures.metallic ? { roughnessMetallicTextureUrl: textures.metallic } : {}),
      ...(textures.lightmap ? { lightmapTextureUrl: textures.lightmap } : {}),
      roughness: options.roughness ?? (textures.metallic ? 1.0 : 0.72),
      metallic: options.metallic ?? 0.0,
      ...(options.albedoStrength !== undefined ? { albedoStrength: options.albedoStrength } : {}),
      ...(options.normalStrength !== undefined ? { normalStrength: options.normalStrength } : {}),
      ...(options.albedoUvScale ? { albedoUvScale: [...options.albedoUvScale] } : {}),
      ...(options.backfaceCulling !== undefined ? { backfaceCulling: options.backfaceCulling } : {}),
      ...(options.ssrEnabled !== undefined ? { ssrEnabled: options.ssrEnabled } : {}),
      ...(options.f0Coeff !== undefined ? { f0Coeff: options.f0Coeff } : {}),
      ...(options.depthOffset !== undefined ? { depthOffset: options.depthOffset } : {}),
      ...(options.receiveSnow !== undefined ? { receiveSnow: options.receiveSnow } : {}),
      ...(options.receiveWater !== undefined ? { receiveWater: options.receiveWater } : {}),
      ...(options.disableLighting !== undefined ? { disableLighting: options.disableLighting } : {}),
      ...(options.albedoAlphaChannel !== undefined
        ? { albedoAlphaChannel: options.albedoAlphaChannel }
        : {}),
      ...(options.normalSpace ? { normalSpace: options.normalSpace } : {}),
      ...(options.transparencyMode ? { transparencyMode: options.transparencyMode } : {}),
    },
  }
}

export function buildSyncedMaterialPresets(): Twin3DPreset[] {
  return SHANHAIBI_SYNCED_MATERIALS.map((entry): Twin3DPreset => {
    const materialPreset = buildSyncedMaterialPresetPayload(entry)
    const roughness = Number(materialPreset.pbr?.roughness ?? 0.72)
    const metallic = Number(materialPreset.pbr?.metallic ?? 0.0)
    return {
      id: entry.slug,
      name: entry.name,
      category: "3d",
      twinCategory: "material",
      subCategory: entry.subCategory,
      ...(entry.tertiaryTag ? { tertiaryTag: entry.tertiaryTag } : {}),
      themes: ["dark", "light", "asset"],
      description: `${entry.subCategory}预设材质（粗糙度 ${roughness} / 金属度 ${metallic}）`,
      defaultSize2D: [180, 180, 1],
      defaultSize3D: [1, 1, 1],
      defaultColor: unitColorFromHex(entry.fallbackHex),
      thumbnailUrl: entry.thumbnailUrl,
      accentColor: entry.fallbackHex,
      itemKind: "material",
      ...(entry.vip ? { nodeProps: { vipBadge: true } } : {}),
      materialPreset,
      tags: ["材质", entry.subCategory, ...entry.categoryTags, entry.name],
    }
  })
}
