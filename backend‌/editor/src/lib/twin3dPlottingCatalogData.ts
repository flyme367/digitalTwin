/**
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

export const SHANHAIBI_SYNCED_PLOTTING: readonly SyncedPlottingCatalogEntry[] = [
  {
    "slug": "3d-plot-mk-001-4dd49ef0",
    "remoteId": "4dd49ef0a7b0432c6ed893768defb769",
    "name": "定位-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-001-4dd49ef0.webp",
    "fallbackHex": "#282c33",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        2.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/2adb96c43dbb472f.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-g2pmoqg3vut0",
          "label": "状态2",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/d2c72fe79fe4f86f.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-002-4179a74b",
    "remoteId": "4179a74b7d714877328ac51fa0e5d0c3",
    "name": "定位-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-002-4179a74b.webp",
    "fallbackHex": "#282b31",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        2.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/d184a3db5a5ae893.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-rc0enqzwzzba",
          "label": "状态2",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/d2c72fe79fe4f86f.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-003-a4229eb8",
    "remoteId": "a4229eb8d2ceb7b4a75fb7bfa728d71f",
    "name": "定位-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-003-a4229eb8.webp",
    "fallbackHex": "#282b30",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        2.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/f7f2dad3144a946d.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-518j6fteijc9",
          "label": "状态2",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/d2c72fe79fe4f86f.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-004-7ba55c0a",
    "remoteId": "7ba55c0a7d8443807d780084a4c3ae45",
    "name": "定位-D",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-004-7ba55c0a.webp",
    "fallbackHex": "#282b31",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        2.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/57a19e73a9105b0e.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-jmmmpe68az9x",
          "label": "状态2",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/d2c72fe79fe4f86f.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-005-0e0e5b2b",
    "remoteId": "0e0e5b2be1680f8b4d5165e357682ec3",
    "name": "定位-E",
    "subCategory": "标记",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-005-0e0e5b2b.webp",
    "fallbackHex": "#272a30",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        2.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/e21c867ea747eea1.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-k9b7k20f34kb",
          "label": "状态2",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/d2c72fe79fe4f86f.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-006-43b75467",
    "remoteId": "43b75467cbb43cf1eb3f22a7ca750db4",
    "name": "点位-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-006-43b75467.webp",
    "fallbackHex": "#25272c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        12.0,
        12.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/7e24471b2762919e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-007-17315f8b",
    "remoteId": "17315f8b9bad6c102d7beb9d06beb396",
    "name": "点位-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-007-17315f8b.webp",
    "fallbackHex": "#25272c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        12.0,
        12.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/10e72bd4f0481f7f.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-008-e25dfe68",
    "remoteId": "e25dfe68cd1172c7ea6dabee878f4578",
    "name": "点位-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-008-e25dfe68.webp",
    "fallbackHex": "#25272b",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        12.0,
        12.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/393e7c38ddf5c64e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-009-e316d06c",
    "remoteId": "e316d06c7fab403638fe99ffbc10e048",
    "name": "点位-D",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-009-e316d06c.webp",
    "fallbackHex": "#25272c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        12.0,
        12.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/5bae22e93eb3dd82.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-010-f76605db",
    "remoteId": "f76605dbbd367f342407798cfdb12094",
    "name": "点位-E",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-010-f76605db.webp",
    "fallbackHex": "#25272b",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        12.0,
        12.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d801448f98bc5a32.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-011-3c907cab",
    "remoteId": "3c907cabcc70d17bec27644fe0d1f508",
    "name": "人员-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-011-3c907cab.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-012-badf2657",
    "remoteId": "badf2657e73fba1aecdabe204b8adb2e",
    "name": "监控-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-012-badf2657.webp",
    "fallbackHex": "#2a2a2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/520672e22cf8c90b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-013-1cc98476",
    "remoteId": "1cc984761dfb188ad913865d7daaead1",
    "name": "厂房-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-013-1cc98476.webp",
    "fallbackHex": "#2c2c2e",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/97276667d59e3e76.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-014-b8266437",
    "remoteId": "b82664375996d3c38168458d15885376",
    "name": "园区-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-014-b8266437.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/6d600974a21a6d18.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-015-61ee5a29",
    "remoteId": "61ee5a291c5fed82a28fa5f629a64ec9",
    "name": "设备-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-015-61ee5a29.webp",
    "fallbackHex": "#2c2c2e",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/89d9ecd602a6d52b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-016-acc1c4f1",
    "remoteId": "acc1c4f16ab13689a9884971e30a000e",
    "name": "车辆-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-016-acc1c4f1.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/a1b78869a3773322.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-017-d3c84f65",
    "remoteId": "d3c84f652bfca54d0f8e38024d9117cf",
    "name": "传感器-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-017-d3c84f65.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/2aff13c2c4da8401.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-018-b7ce0fa5",
    "remoteId": "b7ce0fa5eb8ccd0a5d04f4a876e10437",
    "name": "报警-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-018-b7ce0fa5.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/653c40380487a2b6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-019-5b12eab5",
    "remoteId": "5b12eab50beddd73204b05684e90402e",
    "name": "停车场-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-019-5b12eab5.webp",
    "fallbackHex": "#2a2a2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d13539f4a8837beb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-020-57dde546",
    "remoteId": "57dde546bb33d17292eb18c5abd64eaf",
    "name": "消防站-B",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-020-57dde546.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/60be695832d05e84.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-021-070a62a3",
    "remoteId": "070a62a38e0f3c6b253f9164ef4cf63c",
    "name": "人员-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-021-070a62a3.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0db8b90dadd5b3c6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-022-24fd4fa0",
    "remoteId": "24fd4fa07728d4ac622121ceeb730095",
    "name": "监控-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-022-24fd4fa0.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/921af21854070add.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-023-18b26f59",
    "remoteId": "18b26f5934a8abeb6618788559e2b7ec",
    "name": "厂房-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-023-18b26f59.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/c280d30db12e9879.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-024-ed86bc21",
    "remoteId": "ed86bc21ea54cf5fcf8da93b10e6d346",
    "name": "园区-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-024-ed86bc21.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/854b7e95b7703f3f.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-025-eb8567bf",
    "remoteId": "eb8567bff3a08e9f6982549d1b4571c9",
    "name": "设备-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-025-eb8567bf.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b4e758eeb135ee6b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-026-a5173aae",
    "remoteId": "a5173aaee378a2d8480ad7907c5b0989",
    "name": "车辆-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-026-a5173aae.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/df20f5f7949b1ff4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-027-bd294855",
    "remoteId": "bd294855982a81b287bc045c7d67bd01",
    "name": "传感器-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-027-bd294855.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/842ed802cc603cde.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-028-bdc419ea",
    "remoteId": "bdc419eae1d526e2f68092c7c321e34a",
    "name": "报警-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-028-bdc419ea.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/2622eaf26088dcfd.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-029-204f0353",
    "remoteId": "204f0353cbbb99f999b0db97bdfcda59",
    "name": "停车场-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-029-204f0353.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/14c8946b40ec772f.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-030-f1263e89",
    "remoteId": "f1263e89ab1a627ac49d70b8d48fe8d6",
    "name": "消防站-A",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-030-f1263e89.webp",
    "fallbackHex": "#2b2b2c",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        16.0,
        4.1
      ],
      "markOffset": [
        0.0,
        10.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/54f9176e5990e431.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e130a425fa82d56b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-031-1f3c557d",
    "remoteId": "1f3c557d63ce6dc6ffd2af50c49284b1",
    "name": "人员-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-031-1f3c557d.webp",
    "fallbackHex": "#2f353d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8df9d756c0d0f611.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-032-e346dc00",
    "remoteId": "e346dc00d72262b3021488957227244d",
    "name": "监控-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-032-e346dc00.webp",
    "fallbackHex": "#30313d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/1252bc72234da6a5.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-033-ef01cc70",
    "remoteId": "ef01cc70949811fffc1708f30f9ac9b0",
    "name": "厂房-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-033-ef01cc70.webp",
    "fallbackHex": "#30363e",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/796ebb8974edb000.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-034-93b559a2",
    "remoteId": "93b559a21e74d9e5e26eed960e92e4e3",
    "name": "园区-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-034-93b559a2.webp",
    "fallbackHex": "#2f353d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e0e21fad94fc1aa3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-035-af441425",
    "remoteId": "af4414256d03ada38277de4bc771da6a",
    "name": "设备-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-035-af441425.webp",
    "fallbackHex": "#31333e",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d06b8bae7b2c851d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-036-e8d2190c",
    "remoteId": "e8d2190c09fff167cb2c25aec7b204d1",
    "name": "车辆-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-036-e8d2190c.webp",
    "fallbackHex": "#2f3935",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e5c82d1824270961.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-037-72149e2d",
    "remoteId": "72149e2de94789dc732eb73ca7b2d61a",
    "name": "传感器-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-037-72149e2d.webp",
    "fallbackHex": "#31323d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/cf720f97d30eb5fa.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-038-fee71018",
    "remoteId": "fee71018d56652aa8739ec8b00d23acd",
    "name": "报警-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-038-fee71018.webp",
    "fallbackHex": "#3b3132",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/296f0196b10bbbf2.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-039-31dc1f78",
    "remoteId": "31dc1f781a6be9e83cb6a9d169b615d6",
    "name": "停车场-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-039-31dc1f78.webp",
    "fallbackHex": "#2e3934",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/94887fd846ac076b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-040-12b4b984",
    "remoteId": "12b4b984f631233ecf1abe8a5f8265d6",
    "name": "消防站-C",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-040-12b4b984.webp",
    "fallbackHex": "#3b3132",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/671dcb3805e64532.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-041-11d6e82a",
    "remoteId": "11d6e82a06a00ab6f21ecede193aaaed",
    "name": "免费标记2",
    "subCategory": "标记",
    "categoryTags": [
      "免费标记"
    ],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-041-11d6e82a.webp",
    "fallbackHex": "#232528",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        35.5,
        8.0
      ],
      "markOffset": [
        0.0,
        8.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/982b11a4e7a545da.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/53151858cfaea02b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-042-bffb2542",
    "remoteId": "bffb254294ead77b6a0f29d8077ff3f7",
    "name": "监控2-故障",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-042-bffb2542.webp",
    "fallbackHex": "#3e2720",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        2.2,
        3.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d725e2966ea35a78.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-043-0d819cb3",
    "remoteId": "0d819cb33a1f6e3b2b1e6aee5a4118a8",
    "name": "监控2-正常",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-043-0d819cb3.webp",
    "fallbackHex": "#202a43",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        2.2,
        3.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/13cade6199868232.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-044-ce605c7b",
    "remoteId": "ce605c7b2ea5af66cd4ccab201e07b97",
    "name": "楼宇标记",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-044-ce605c7b.webp",
    "fallbackHex": "#151619",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        20.0,
        8.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/912238638612fd0d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-045-33f12735",
    "remoteId": "33f12735f4154963bb534b2fb6caecd9",
    "name": "标记36",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-045-33f12735.webp",
    "fallbackHex": "#0d1115",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        18.38,
        4.13
      ],
      "markOffset": [
        6.8,
        8.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0cdded09f2a79d27.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-jmvjxzuw2wd1",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8a8b27146a0b7241.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-p38mq1z5od8l",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-045-33f12735.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-046-206d7022",
    "remoteId": "206d70226032a259de8956d08868f325",
    "name": "标记34",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-046-206d7022.webp",
    "fallbackHex": "#0d1319",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.4,
        7.65
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/ee89da21b73a8417.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-047-32d616ad",
    "remoteId": "32d616adcf02bde99f5fbd8ef355bc7e",
    "name": "标记点37",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-047-32d616ad.webp",
    "fallbackHex": "#16181a",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        6.0,
        1.8
      ],
      "markOffset": [
        0.0,
        5.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/24ed3d3be085ecf4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-p80wapyus1li",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b234dd19b34febc3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-048-c19d6d36",
    "remoteId": "c19d6d36860097d4cba902be6202ce2b",
    "name": "标记1",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-048-c19d6d36.webp",
    "fallbackHex": "#2e2b28",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        20.0,
        20.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-048-c19d6d36.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-048-c19d6d36.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-048-c19d6d36.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-049-17ce85c4",
    "remoteId": "17ce85c4bf8e965e405454f6ed411129",
    "name": "标记2",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-049-17ce85c4.webp",
    "fallbackHex": "#2a2929",
    "options": {
      "faceMode": "face-sky",
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-049-17ce85c4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-049-17ce85c4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b43f9ba4b8f8f2cf.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-050-7e4d8b98",
    "remoteId": "7e4d8b9872de3489bb3020d7eac7f206",
    "name": "标记3",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-050-7e4d8b98.webp",
    "fallbackHex": "#282e33",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        9.0,
        20.0
      ],
      "markOffset": [
        0.0,
        -2.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-050-7e4d8b98.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-050-7e4d8b98.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-050-7e4d8b98.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-051-a0aa78e5",
    "remoteId": "a0aa78e5d1ebefe3beaf7e51a1138b6b",
    "name": "标记4",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-051-a0aa78e5.webp",
    "fallbackHex": "#282f36",
    "options": {
      "faceMode": "face-sky",
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-051-a0aa78e5.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-051-a0aa78e5.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-051-a0aa78e5.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-052-23a756a9",
    "remoteId": "23a756a9970275e1596dbe29e2ca0499",
    "name": "标记5",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-052-23a756a9.webp",
    "fallbackHex": "#242728",
    "options": {
      "faceMode": "face-sky",
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-052-23a756a9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/9eb07c0d5fa5f985.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-052-23a756a9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dn4rqe8myxo7",
          "label": "状态4",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/fb03f0310bb79313.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-053-e903b768",
    "remoteId": "e903b768585d2b093eae0395d96a0bf9",
    "name": "标记6",
    "subCategory": "标记",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-053-e903b768.webp",
    "fallbackHex": "#252a2f",
    "options": {
      "faceMode": "face-sky",
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-053-e903b768.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d4e61b2c741650d2.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/4f5365e083139134.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-2bpwmh5b58oq",
          "label": "状态4",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e8d645d559a2a22b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-054-56f6299a",
    "remoteId": "56f6299a34a3f33d7de1a8744faa2f20",
    "name": "标记11",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-054-56f6299a.webp",
    "fallbackHex": "#242a2e",
    "options": {
      "faceMode": "face-sky",
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-054-56f6299a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-054-56f6299a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-054-56f6299a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-055-90768daa",
    "remoteId": "90768daa2c9340f2cea7938798c825b6",
    "name": "标记12",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-055-90768daa.webp",
    "fallbackHex": "#23262a",
    "options": {
      "faceMode": "face-sky",
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-055-90768daa.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-055-90768daa.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/426e6b1ae3b6953d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-056-2840d2e9",
    "remoteId": "2840d2e9c4db49956fb1075bcd3eb69a",
    "name": "标记13",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-056-2840d2e9.webp",
    "fallbackHex": "#242529",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        20.0,
        20.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-056-2840d2e9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/edff08035e46a198.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e0312d135b05d841.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-057-9cd6a09c",
    "remoteId": "9cd6a09cc43c9487b399f78e049ec50c",
    "name": "标记24",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-057-9cd6a09c.webp",
    "fallbackHex": "#222727",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        143.0,
        43.0
      ],
      "markOffset": [
        0.0,
        81.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/47e9633e6a9884f4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/46cfe8da82d3bb10.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-058-00868113",
    "remoteId": "00868113c2d88ff73ab4ceb39e6d6442",
    "name": "标记25",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-058-00868113.webp",
    "fallbackHex": "#222b35",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        234.0,
        63.0
      ],
      "markOffset": [
        0.0,
        120.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/5f999cb4d35adb95.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/561796216ea94e5c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-059-1ea4dafd",
    "remoteId": "1ea4dafd6e8eec6d92b104dcbf8c540f",
    "name": "标记26",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-059-1ea4dafd.webp",
    "fallbackHex": "#292726",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        41.0,
        141.0
      ],
      "markOffset": [
        0.0,
        64.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/030e313bcb7a7b4c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/512c18f134c6b5ff.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-060-6c4af5cc",
    "remoteId": "6c4af5cc94025f6a08135fc7c2c3704a",
    "name": "标记27",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-060-6c4af5cc.webp",
    "fallbackHex": "#222628",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        11.0,
        33.0
      ],
      "markOffset": [
        0.0,
        18.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/92b8b1e67f02edbd.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-znikbzt42858",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/418900c4a96e8fb8.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-061-ebd21209",
    "remoteId": "ebd21209fc458602ec3983c3bdc77444",
    "name": "标记28",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-061-ebd21209.webp",
    "fallbackHex": "#242727",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        74.0,
        18.0
      ],
      "markOffset": [
        -5.0,
        24.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/1e1ac0b92452c8b1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-062-178fbc4f",
    "remoteId": "178fbc4f5ee537dab4856223551c04a4",
    "name": "标记29",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-062-178fbc4f.webp",
    "fallbackHex": "#21282c",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        30.0,
        17.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/de6c9465c806f31a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-063-b9b13725",
    "remoteId": "b9b137256702f49e3139071e158bf330",
    "name": "标记30",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-063-b9b13725.webp",
    "fallbackHex": "#222a2b",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        44.0,
        14.0
      ],
      "markOffset": [
        0.0,
        16.0,
        0.0
      ],
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/cbedcf9a4eead273.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b9f9ca5fcbee37b6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-064-a41d7d3c",
    "remoteId": "a41d7d3c0dc60348258776ed4637a1fb",
    "name": "标记31",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-064-a41d7d3c.webp",
    "fallbackHex": "#22282d",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        20.0,
        4.0
      ],
      "markOffset": [
        0.0,
        6.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/27b5643699a3b4a1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-065-4cb01a21",
    "remoteId": "4cb01a21b7a704c147d58d986bab07d2",
    "name": "标记32",
    "subCategory": "标记",
    "categoryTags": [
      "大场景标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-065-4cb01a21.webp",
    "fallbackHex": "#242629",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        30.0,
        5.0
      ],
      "markOffset": [
        0.0,
        3.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/f29840364d707926.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-066-f9fe6c4f",
    "remoteId": "f9fe6c4f07882a8a51aadb9f6db5477c",
    "name": "店铺",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-066-f9fe6c4f.webp",
    "fallbackHex": "#3e2e1c",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/models/095df9f323e59e37.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-067-56334a19",
    "remoteId": "56334a19b1010548150ef45edce8a136",
    "name": "监控1-故障",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-067-56334a19.webp",
    "fallbackHex": "#ab3c1d",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/models/e69ffc40aa249649.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-068-a18f6634",
    "remoteId": "a18f6634b0b44d658a488fdde3f24024",
    "name": "监控1-正常",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-068-a18f6634.webp",
    "fallbackHex": "#2b2f3a",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/models/1c8449b9977983e1.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-069-3e9348b2",
    "remoteId": "3e9348b2bf7f2833a2b5c7aa16f896af",
    "name": "物业",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-069-3e9348b2.webp",
    "fallbackHex": "#1d2d3d",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/models/8807e8e2893c406d.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-070-e008405d",
    "remoteId": "e008405d369280b15294c4661a1e1f48",
    "name": "水能标记",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-070-e008405d.webp",
    "fallbackHex": "#24292f",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        2.0,
        1.6
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/687d66659775c160.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-e8zymbd998os",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/2b1fe2513bb18b05.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-071-ebb17a0e",
    "remoteId": "ebb17a0ef2f1f8a87be8dc1a915a2059",
    "name": "电能标记",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-071-ebb17a0e.webp",
    "fallbackHex": "#252930",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        2.0,
        1.6
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/c53f28e8fce3369b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bjf85ioi6lue",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/2b1fe2513bb18b05.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-072-7b8be539",
    "remoteId": "7b8be539d2897d52e66257765a1c6344",
    "name": "标记点34",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-072-7b8be539.webp",
    "fallbackHex": "#171a22",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        7.0,
        2.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/cf6fc0d205106fe7.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-073-cc127696",
    "remoteId": "cc1276963b882f6050294cdd90acc4d7",
    "name": "标记点35",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-073-cc127696.webp",
    "fallbackHex": "#2f210a",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        6.0,
        6.0
      ],
      "markOffset": [
        0.0,
        0.1,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-073-cc127696.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-xawcuxyqjrkd",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b43f9ba4b8f8f2cf.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-074-eb01dea8",
    "remoteId": "eb01dea8ac8d40e3d3c791dff520ecdc",
    "name": "标记点36",
    "subCategory": "标记",
    "categoryTags": [
      "智慧园区"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-074-eb01dea8.webp",
    "fallbackHex": "#2a2f38",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        1.4,
        1.6
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/ee519c9bae2858d2.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-nfxd4iso7txk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/05e2388ef627f89d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-075-dc5d9e36",
    "remoteId": "dc5d9e36a472787e6fea2fe7d22e11d5",
    "name": "地铁换乘站",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-075-dc5d9e36.webp",
    "fallbackHex": "#181818",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        3.0,
        3.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/5ff48ac6c52bbb8d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-1g8g0g55pagy",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/f10fdd9b3aac0ac3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-69ewwaciqvyv",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/56e95729e791b875.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-076-79900802",
    "remoteId": "79900802b80977b886ee52e25dc68221",
    "name": "地铁列车",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-076-79900802.webp",
    "fallbackHex": "#161516",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        2.6,
        3.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/9d3a0388d8c56cdb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-077-860bc656",
    "remoteId": "860bc65646f190a9de2970bb25a538b1",
    "name": "地铁站点",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-077-860bc656.webp",
    "fallbackHex": "#151416",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        1.8,
        1.8
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/04c6a3ca1b8f3858.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-hrfxajv9h3jp",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/32f81f18fb36e567.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-078-e2fb9ee6",
    "remoteId": "e2fb9ee676c34a4da3ab04cdd6cdd59c",
    "name": "公安",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-078-e2fb9ee6.webp",
    "fallbackHex": "#1c1b1a",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.1,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/553592b1cae2f0a9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-pg7osrls4nyt",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/4de1d22af3bb747a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-4pmcuwroznqs",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0ef6f71440046084.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-079-4734b270",
    "remoteId": "4734b2709f1e74d009ed5a7bf2333214",
    "name": "消防站",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-079-4734b270.webp",
    "fallbackHex": "#1a1918",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.1,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/553592b1cae2f0a9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-l53riw2hniex",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8c068a7cc65379af.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-gkby2zevbb2d",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0ef6f71440046084.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-080-8e90fa10",
    "remoteId": "8e90fa10d676ada6c1cee51e19aa44dd",
    "name": "医院1",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-080-8e90fa10.webp",
    "fallbackHex": "#1b1a18",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.1,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/553592b1cae2f0a9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-g8fdxqsn3k8q",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/128b573701f59b05.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-4ynd65e40ze0",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0ef6f71440046084.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-081-8ac6d74f",
    "remoteId": "8ac6d74fdf32516fab8f33fa9493eadc",
    "name": "应急事件",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-081-8ac6d74f.webp",
    "fallbackHex": "#1b1919",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        5.0,
        5.0
      ],
      "markOffset": [
        0.0,
        0.1,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b46ade87d3e8e2de.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-f2lr3h3kil0e",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/efd2113599a661f2.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-q26jtlfh3bn3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/f22a3792d419ec8f.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-082-2c0afe8d",
    "remoteId": "2c0afe8d12feb25ac8fd2041375cfd55",
    "name": "公交站1",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-082-2c0afe8d.webp",
    "fallbackHex": "#1a1a18",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        2.4,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/01a79bb7096ceb0a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-mflbdrqa80e4",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/56e95729e791b875.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-083-a51f5e02",
    "remoteId": "a51f5e02a9515cb561b93b4d3b9337d6",
    "name": "机场",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-083-a51f5e02.webp",
    "fallbackHex": "#191818",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        6.6,
        6.6
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-083-a51f5e02.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-qcal4bei3l9l",
          "label": "状态2",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-083-a51f5e02.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-pjyki96xrgwe",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/58f054948f988c3b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-084-098dc43e",
    "remoteId": "098dc43ee58e651a24dbfc4997a568b3",
    "name": "标记点38",
    "subCategory": "标记",
    "categoryTags": [
      "智慧城市"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-084-098dc43e.webp",
    "fallbackHex": "#151617",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        3.0,
        3.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/54f4a790a9ce05f3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-pm53dt45il5q",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/3ea1754b91e9f4a3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-rwrucecciog1",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/a8fbe166178be77c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-nu14yqlaz0nf",
          "label": "状态4",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-084-098dc43e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-085-91b6a1b4",
    "remoteId": "91b6a1b4ef712b26409de1b286bb44d8",
    "name": "传感器-处理中",
    "subCategory": "标记",
    "categoryTags": [
      "智慧管廊"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-085-91b6a1b4.webp",
    "fallbackHex": "#141518",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        1.8,
        2.0
      ],
      "markOffset": [
        0.0,
        0.3,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/f40f12bdf8d2dcf1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-086-82d36810",
    "remoteId": "82d368103806fbc8f5f416969dd84452",
    "name": "传感器-异常",
    "subCategory": "标记",
    "categoryTags": [
      "智慧管廊"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-086-82d36810.webp",
    "fallbackHex": "#1a1617",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        1.8,
        2.0
      ],
      "markOffset": [
        0.0,
        0.3,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/c665a57044da72ed.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-nte997zkkohr",
          "label": "状态2",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-086-82d36810.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-ncrmf2frg8s8",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-086-82d36810.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-087-6195a529",
    "remoteId": "6195a52915c2338a2cd05e13d288fb85",
    "name": "传感器-正常",
    "subCategory": "标记",
    "categoryTags": [
      "智慧管廊"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-087-6195a529.webp",
    "fallbackHex": "#141717",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        1.8,
        2.0
      ],
      "markOffset": [
        0.0,
        0.3,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/aa7c65927dea100e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-088-b6b8d398",
    "remoteId": "b6b8d39822d5bc4ef0239bf00690ead1",
    "name": "标记点39",
    "subCategory": "标记",
    "categoryTags": [
      "智慧管廊"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-088-b6b8d398.webp",
    "fallbackHex": "#14171b",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        5.6,
        1.8
      ],
      "markOffset": [
        0.1,
        0.6,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/564f40fa950a7ced.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-qoid0pf7tyn9",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/53d3aff20656b31e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-089-6a98d10e",
    "remoteId": "6a98d10ec4f8363dd05013e4df263670",
    "name": "标记点40",
    "subCategory": "标记",
    "categoryTags": [
      "智慧管廊"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-089-6a98d10e.webp",
    "fallbackHex": "#151616",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        6.0,
        1.6
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/5282448e09a69507.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-090-0edf7ed5",
    "remoteId": "0edf7ed59c2b95fada3ee5f547e87021",
    "name": "标记35",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-090-0edf7ed5.webp",
    "fallbackHex": "#0c141c",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        6.0,
        7.0
      ],
      "markOffset": [
        0.0,
        0.5,
        0.0
      ],
      "selfLit": true,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/93c4acd1ea90d620.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-rc63sbjvzvwr",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d45a5c0a7d942a01.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-091-63a26b0c",
    "remoteId": "63a26b0cc814107f3e015f63393b0687",
    "name": "标记37",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-091-63a26b0c.webp",
    "fallbackHex": "#0d1218",
    "options": {
      "markSize": [
        5.0,
        6.2
      ],
      "markOffset": [
        0.0,
        0.75,
        0.0
      ],
      "states": [
        {
          "stateId": "idx-q9jiznh95mu9",
          "label": "状态1",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/6b0b208015eea3b9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-ar8byin3rmrq",
          "label": "状态2",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-091-63a26b0c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-092-5c06fdc4",
    "remoteId": "5c06fdc4c459feabe69fa64591c29d75",
    "name": "标记38",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-092-5c06fdc4.webp",
    "fallbackHex": "#0e1117",
    "options": {
      "markSize": [
        4.62,
        5.3
      ],
      "states": [
        {
          "stateId": "idx-qjk1myqquipt",
          "label": "状态1",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/330eb23167d00bf1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-093-a02265b9",
    "remoteId": "a02265b9e329d3b67cc08a5a5ca21b2e",
    "name": "标记39",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-093-a02265b9.webp",
    "fallbackHex": "#0d1116",
    "options": {
      "markSize": [
        4.0,
        4.67
      ],
      "markOffset": [
        0.0,
        4.0,
        0.0
      ],
      "states": [
        {
          "stateId": "idx-dmoxlew6jtms",
          "label": "状态1",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d49c2f1837f4ff4b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-t157ur27ozcy",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/5678adb11771ef4e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-d7l9dbmzn6mq",
          "label": "状态3",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-093-a02265b9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-094-4ba4c2c9",
    "remoteId": "4ba4c2c9ae6428cdab8e9eba6444597e",
    "name": "标记40",
    "subCategory": "标记",
    "categoryTags": [
      "通用标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-094-4ba4c2c9.webp",
    "fallbackHex": "#27656f",
    "options": {
      "markOffset": [
        0.0,
        1.5,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "idx-5ot1ynis8n9l",
          "label": "状态1",
          "bodyKind": 1,
          "bodyUrl": "/kits/plotting/models/6a3133b210efbcfd.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-zt580g08i7d0",
          "label": "状态2",
          "bodyKind": 2,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-094-4ba4c2c9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-095-b0409acf",
    "remoteId": "b0409acf6139ee108e13ee66d8d74ae0",
    "name": "免费标记1",
    "subCategory": "标记",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-095-b0409acf.webp",
    "fallbackHex": "#272627",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/models/2e1a79b28c56e5ad.glb",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-096-3fb5fa06",
    "remoteId": "3fb5fa06fcc8bd560888139ae0b07390",
    "name": "服务大厅",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-096-3fb5fa06.webp",
    "fallbackHex": "#362123",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/312085f6f3e91227.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/7350c14256cc74a7.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-096-3fb5fa06.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-097-fd026fe3",
    "remoteId": "fd026fe3349074bbce62a6c8b8a41acf",
    "name": "修理厂",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-097-fd026fe3.webp",
    "fallbackHex": "#352023",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/da2278b9944554d1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/7350c14256cc74a7.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-097-fd026fe3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-098-fa0a85cd",
    "remoteId": "fa0a85cd09e85103ad014bb5d99819f4",
    "name": "照相馆",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-098-fa0a85cd.webp",
    "fallbackHex": "#362923",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/7cbcc7791da5fd1b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-099-6837ef17",
    "remoteId": "6837ef1788b5c3eea1fab644b5b78e8b",
    "name": "ATM",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-099-6837ef17.webp",
    "fallbackHex": "#342721",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/9f599907681dfc79.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-099-6837ef17.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-100-c2f0e65e",
    "remoteId": "c2f0e65eac44d293bd2a97d4e3cd8159",
    "name": "便利店",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-100-c2f0e65e.webp",
    "fallbackHex": "#352922",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/bd994af96edcc876.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-100-c2f0e65e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-101-448c496d",
    "remoteId": "448c496dd2d731692d64692e5521d530",
    "name": "医院",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-101-448c496d.webp",
    "fallbackHex": "#352821",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/9c81fd9549b74064.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-101-448c496d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-102-7484d31f",
    "remoteId": "7484d31f596d3e608bd25153bc93d350",
    "name": "学校",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-102-7484d31f.webp",
    "fallbackHex": "#372a23",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/3e6c41d40b2ac50b.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-102-7484d31f.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-103-d36ebbdc",
    "remoteId": "d36ebbdc9a4a2ade040d44407184a1dc",
    "name": "公用电话",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-103-d36ebbdc.webp",
    "fallbackHex": "#342721",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/d1ef1b640d5e3c1c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-103-d36ebbdc.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-104-116a16f8",
    "remoteId": "116a16f8ec4f135cce0ac5d4dd0d5dec",
    "name": "办公楼",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-104-116a16f8.webp",
    "fallbackHex": "#352822",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0d36e746c6df1f29.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-104-116a16f8.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-105-9a44539e",
    "remoteId": "9a44539ed6e3c7e4d5f29b56a1e3236a",
    "name": "监控",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-105-9a44539e.webp",
    "fallbackHex": "#342721",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/2b4cc03f37c10dc2.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-105-9a44539e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-106-181238f3",
    "remoteId": "181238f37133f9dfbf1a10c613473e1c",
    "name": "商场",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-106-181238f3.webp",
    "fallbackHex": "#352822",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8f87bd517447012e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-106-181238f3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-107-67fd513e",
    "remoteId": "67fd513e5d1d93d8b84983d0a65c7e8f",
    "name": "灯光",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-107-67fd513e.webp",
    "fallbackHex": "#363629",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/dea67f713ec264ff.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-107-67fd513e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-107-67fd513e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-108-0d7a1829",
    "remoteId": "0d7a1829b04594c7a7663cb241c98b94",
    "name": "红绿灯",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-108-0d7a1829.webp",
    "fallbackHex": "#363327",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0195dee2ede0d0fa.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-108-0d7a1829.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-108-0d7a1829.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-109-cf463d67",
    "remoteId": "cf463d679168c93dee104ef1d90153ab",
    "name": "电子眼",
    "subCategory": "标记",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-109-cf463d67.webp",
    "fallbackHex": "#363227",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/4660b5138cb7ef22.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-109-cf463d67.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-109-cf463d67.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-110-2abb28cb",
    "remoteId": "2abb28cba94183d23ca3ea72fcd0b92c",
    "name": "加油站",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-110-2abb28cb.webp",
    "fallbackHex": "#373327",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/52d924246416c319.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-110-2abb28cb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-110-2abb28cb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-111-0ab3122d",
    "remoteId": "0ab3122daac0526b3a88cfe53531805e",
    "name": "汽车",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-111-0ab3122d.webp",
    "fallbackHex": "#372f27",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/bb1af7001c202ce4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-111-0ab3122d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-111-0ab3122d.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-112-f794e411",
    "remoteId": "f794e411280130ccf95c98ca44237600",
    "name": "轮船",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-112-f794e411.webp",
    "fallbackHex": "#362f27",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8903593e8c056d38.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-112-f794e411.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-112-f794e411.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-113-836538b8",
    "remoteId": "836538b8405ed361a3e4fd282f7bd7ce",
    "name": "购物车",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-113-836538b8.webp",
    "fallbackHex": "#362f27",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/47e509594cb467ef.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-113-836538b8.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-113-836538b8.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-114-10593bdb",
    "remoteId": "10593bdb40fe3141a18d4420b5758482",
    "name": "货车",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-114-10593bdb.webp",
    "fallbackHex": "#372f27",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/840874095aa20d5c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-114-10593bdb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-114-10593bdb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-115-e3d2bacc",
    "remoteId": "e3d2bacc2c18bc81db00f1369fa0e2a0",
    "name": "警报",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-115-e3d2bacc.webp",
    "fallbackHex": "#362c2b",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/27ea70f77db82ec8.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-115-e3d2bacc.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-115-e3d2bacc.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-116-e83df5a6",
    "remoteId": "e83df5a6e8ef5ea255faa48516f75fcd",
    "name": "仪表盘",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-116-e83df5a6.webp",
    "fallbackHex": "#362c2b",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/994c23dc0930980c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-116-e83df5a6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-116-e83df5a6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-117-431aa183",
    "remoteId": "431aa183ea5a039871996d2d918f4e8a",
    "name": "电量",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-117-431aa183.webp",
    "fallbackHex": "#27362f",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/1dc0cd4418b7ba37.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-117-431aa183.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-117-431aa183.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-118-c75bd86a",
    "remoteId": "c75bd86aa9aacf1669e704493cda011f",
    "name": "网络",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-118-c75bd86a.webp",
    "fallbackHex": "#27352e",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e5b08568295091be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-118-c75bd86a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-118-c75bd86a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-119-bfa1d644",
    "remoteId": "bfa1d644371982b03343b0c446600274",
    "name": "水电",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-119-bfa1d644.webp",
    "fallbackHex": "#27362e",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/39cd5b3e31af50ee.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-119-bfa1d644.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-119-bfa1d644.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-120-9bdbe3d9",
    "remoteId": "9bdbe3d9e3db1001a16e21661b3b4a67",
    "name": "天气",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-120-9bdbe3d9.webp",
    "fallbackHex": "#273434",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/5964f54141a701f4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-120-9bdbe3d9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-120-9bdbe3d9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-121-2764c58a",
    "remoteId": "2764c58a112905948bcd972fca093e4a",
    "name": "降水量",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-121-2764c58a.webp",
    "fallbackHex": "#273434",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/00612f9c67152826.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-121-2764c58a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-121-2764c58a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-122-b881f7bd",
    "remoteId": "b881f7bd2d517418bb225efa1e2e59a1",
    "name": "公共厕所",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-122-b881f7bd.webp",
    "fallbackHex": "#352821",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/dbe6ab8f61bc8cd9.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-122-b881f7bd.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-123-d7d5c9ee",
    "remoteId": "d7d5c9ee0175552d133f607c01f6b82c",
    "name": "超市",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-123-d7d5c9ee.webp",
    "fallbackHex": "#352821",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/72bde51e7503a6bd.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b7a01ebb6a6112be.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-123-d7d5c9ee.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-124-4427215e",
    "remoteId": "4427215ef038bc52b401756ef12921e3",
    "name": "温度计",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-124-4427215e.webp",
    "fallbackHex": "#352e36",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        5.0,
        5.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/75537b0a8a3be54f.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-124-4427215e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-124-4427215e.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-125-5b11a90a",
    "remoteId": "5b11a90a0c9b9a82d75922437c04b6ed",
    "name": "救助站",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-125-5b11a90a.webp",
    "fallbackHex": "#362124",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/646a658d3ebbfa46.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/7350c14256cc74a7.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-125-5b11a90a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-126-95e53e29",
    "remoteId": "95e53e296bd07221a7e961338b8c533d",
    "name": "地铁站",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-126-95e53e29.webp",
    "fallbackHex": "#263634",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/2576b5d2b59d23f4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/ad57a824be670ae1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-126-95e53e29.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-127-857095a4",
    "remoteId": "857095a45ea8371fb2645034676ac367",
    "name": "公交站",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-127-857095a4.webp",
    "fallbackHex": "#263534",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b3c61793055824a8.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/ad57a824be670ae1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-127-857095a4.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-128-3d4fa523",
    "remoteId": "3d4fa5230c31f73bbd97968c4a22f38a",
    "name": "停车场",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-128-3d4fa523.webp",
    "fallbackHex": "#253534",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/cafaff031e98f604.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/ad57a824be670ae1.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-128-3d4fa523.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-129-dbea1e10",
    "remoteId": "dbea1e10ac0664cc422c639c45ddeadc",
    "name": "游乐园",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-129-dbea1e10.webp",
    "fallbackHex": "#2c2436",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/b4a4e14bf645b39c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/fbf8030941918922.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-129-dbea1e10.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-130-983b47db",
    "remoteId": "983b47dba4da2e9bb12f95e7c47d257b",
    "name": "图书馆",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-130-983b47db.webp",
    "fallbackHex": "#2c2436",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8d62bbf5bcd4b4ec.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/fbf8030941918922.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-130-983b47db.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-131-191953c6",
    "remoteId": "191953c6718acb026fa41714aa3dafc8",
    "name": "动物园",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-131-191953c6.webp",
    "fallbackHex": "#2d2537",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/70244e0a765ee6ea.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/fbf8030941918922.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-131-191953c6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-132-037efb4a",
    "remoteId": "037efb4a20382096ee851cbfa4db5381",
    "name": "体育场",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-132-037efb4a.webp",
    "fallbackHex": "#2c2436",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/9acdd516cc333a11.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-j4688j3wnfuk",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/fbf8030941918922.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bafpnq1semg3",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-132-037efb4a.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-133-da2c2830",
    "remoteId": "da2c2830ba09c07361c0c6a4a6c2033e",
    "name": "电影院",
    "subCategory": "标记",
    "categoryTags": [
      "主题标记"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-133-da2c2830.webp",
    "fallbackHex": "#2c2436",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        4.0,
        5.0
      ],
      "markOffset": [
        0.0,
        1.0,
        0.0
      ],
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/ef3067e095e2c2fe.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-5lerjtp6zpd3",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/fbf8030941918922.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-dd8krmkus7st",
          "label": "状态3",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-133-da2c2830.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-134-dd1d0009",
    "remoteId": "dd1d0009fc6c01917ee045c648475d30",
    "name": "中心区域",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-134-dd1d0009.webp",
    "fallbackHex": "#d4c6c7",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        11.2,
        4.4
      ],
      "markOffset": [
        0.0,
        7.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "idx-kq9nifbkuvhq",
          "label": "状态1",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/05fbc9a685f1f2ba.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-135-bf0078b7",
    "remoteId": "bf0078b71c6a29d80d39fd4eaafad400",
    "name": "周边区域",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-135-bf0078b7.webp",
    "fallbackHex": "#c7d1ca",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        9.8,
        4.4
      ],
      "markOffset": [
        0.0,
        7.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "idx-mjpqz5h1mrmr",
          "label": "状态1",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-135-bf0078b7.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-136-436a10ab",
    "remoteId": "436a10ab3e7fc09676bf369fe352dbfe",
    "name": "大桥（隧道）",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-136-436a10ab.webp",
    "fallbackHex": "#d1d4d8",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8df9d756c0d0f611.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-137-02b4de87",
    "remoteId": "02b4de876002ed140724e157cc8ffe41",
    "name": "路线起点",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-137-02b4de87.webp",
    "fallbackHex": "#c8cdcd",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        300.0,
        300.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-137-02b4de87.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-138-a442b334",
    "remoteId": "a442b334e7bcc28957c89297aa9e482d",
    "name": "路线起点底部",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-138-a442b334.webp",
    "fallbackHex": "#cad2cf",
    "options": {
      "faceMode": "face-sky",
      "markSize": [
        30.0,
        30.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/01bdfe4dfd8d61f0.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-139-9c44096d",
    "remoteId": "9c44096dcd1dc00533b205f09669196c",
    "name": "路线终点",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-139-9c44096d.webp",
    "fallbackHex": "#cdcacc",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8df9d756c0d0f611.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-140-0102d0e0",
    "remoteId": "0102d0e00abd5855829032e856c83f18",
    "name": "路线终点底部",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-140-0102d0e0.webp",
    "fallbackHex": "#d3cdd0",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8df9d756c0d0f611.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-141-96a86f83",
    "remoteId": "96a86f83e80fcd3d93d15d4149f8f233",
    "name": "网点",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-141-96a86f83.webp",
    "fallbackHex": "#ced0d5",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8df9d756c0d0f611.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-142-bafa647c",
    "remoteId": "bafa647c5a5d75c4cef2dca9c17b7127",
    "name": "红灯",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-142-bafa647c.webp",
    "fallbackHex": "#d1d0d4",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-142-bafa647c.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-143-2b87a7cb",
    "remoteId": "2b87a7cbf7e3c67eb00fd33adc00d0f0",
    "name": "绿灯",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-143-2b87a7cb.webp",
    "fallbackHex": "#ced2d4",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-143-2b87a7cb.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-144-7ea53baa",
    "remoteId": "7ea53baa7187e25c862fff70b52f6e6f",
    "name": "监控-浅色系",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-144-7ea53baa.webp",
    "fallbackHex": "#cbd3d2",
    "options": {
      "selfLit": false,
      "states": [
        {
          "stateId": "idx-p1998r6ueb1c",
          "label": "状态1",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-144-7ea53baa.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-bbul8m0bldxd",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/thumbs/3d-plot-mk-144-7ea53baa.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-145-b981448d",
    "remoteId": "b981448d2fac59e5ab14958c242722c7",
    "name": "建筑",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-145-b981448d.webp",
    "fallbackHex": "#d4d2d6",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-146-102e535a",
    "remoteId": "102e535ac7bc06b2f1bdd59f0c17e07e",
    "name": "停车",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-146-102e535a.webp",
    "fallbackHex": "#b2bfda",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-147-6c99a55d",
    "remoteId": "6c99a55d68b5cb87ddc707dc041521f1",
    "name": "大门",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-147-6c99a55d.webp",
    "fallbackHex": "#d2d4d9",
    "options": {
      "faceMode": "face-camera",
      "markSize": [
        0.2,
        6.0
      ],
      "markOffset": [
        0.0,
        0.0,
        0.0
      ],
      "selfLit": false,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/e2ddab09b5cac460.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-148-54f4f7de",
    "remoteId": "54f4f7dedbd44daa22088fc59d5795d1",
    "name": "充电桩",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-148-54f4f7de.webp",
    "fallbackHex": "#afced5",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": false,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/47b8a99d763206e3.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-149-8a2c9bf3",
    "remoteId": "8a2c9bf3c4f74b1d4b5f9ed96a8b1cba",
    "name": "消防",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-149-8a2c9bf3.webp",
    "fallbackHex": "#d7bcba",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-150-501f321e",
    "remoteId": "501f321e72394c48a6876d52d922dbed",
    "name": "照明",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-150-501f321e.webp",
    "fallbackHex": "#d9ccb9",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-151-172d6365",
    "remoteId": "172d63652836137c680d837424843639",
    "name": "走水管道",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-151-172d6365.webp",
    "fallbackHex": "#cbd2d7",
    "options": {}
  },
  {
    "slug": "3d-plot-mk-152-4601b5e5",
    "remoteId": "4601b5e5e92d43030fab48e25a248447",
    "name": "走电管道",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-152-4601b5e5.webp",
    "fallbackHex": "#d3d2d1",
    "options": {}
  },
  {
    "slug": "3d-plot-mk-153-2e425936",
    "remoteId": "2e425936e495dc1fbbe4ab66d4dc4247",
    "name": "水电能耗",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-153-2e425936.webp",
    "fallbackHex": "#ced0d5",
    "options": {}
  },
  {
    "slug": "3d-plot-mk-154-e90653d9",
    "remoteId": "e90653d970a063c6df5cfbfa4fb8d736",
    "name": "能源设备",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-154-e90653d9.webp",
    "fallbackHex": "#d7bdbb",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-155-984db383",
    "remoteId": "984db383830a53fa0bbbaf98576668bc",
    "name": "货车装货",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-155-984db383.webp",
    "fallbackHex": "#cecad0",
    "options": {
      "faceMode": "normal",
      "markSize": [
        12.6,
        6.4
      ],
      "markOffset": [
        0.0,
        -3.2,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/489004a3abc2cdde.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-156-2bfc9ce4",
    "remoteId": "2bfc9ce4b513f91e15d74c7a8653ae90",
    "name": "货车信息",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-156-2bfc9ce4.webp",
    "fallbackHex": "#d6d8dc",
    "options": {
      "faceMode": "face-camera-all",
      "markSize": [
        4.0,
        4.0
      ],
      "markOffset": [
        0.0,
        1.4,
        0.0
      ],
      "selfLit": true,
      "disableLighting": false,
      "states": [
        {
          "stateId": "default",
          "label": "默认状态",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/0aa2616de2565ae6.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        },
        {
          "stateId": "idx-12f4ma9tb6ba",
          "label": "状态2",
          "bodyKind": 0,
          "bodyUrl": "/kits/plotting/textures/8e97494c3e1c2e89.webp",
          "textColor": "#ffffff",
          "textSize": 14.0
        }
      ]
    }
  },
  {
    "slug": "3d-plot-mk-157-62e613ce",
    "remoteId": "62e613ce9c7097575580fd84223dc662",
    "name": "冷库温度",
    "subCategory": "标记",
    "categoryTags": [
      "浅色系"
    ],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "marker-manager-v2",
    "nodeKind": "marker",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mk-157-62e613ce.webp",
    "fallbackHex": "#d1d3d8",
    "options": {}
  },
  {
    "slug": "3d-plot-fl-01",
    "remoteId": "372c6a2c68870aa82dcaeb5d27dea8fa",
    "name": "曳光箭头",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-01.webp",
    "fallbackHex": "#292a2c",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/e5deab228249cb04.webp",
      "emissiveColor": "#2452baff",
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "emissiveIntensity": 0.74,
      "thickness": 0.15,
      "yOffset": 0.0,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fl-02",
    "remoteId": "380aee0d7b9151d8fa675024392c5904",
    "name": "双色飞线",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-02.webp",
    "fallbackHex": "#2c2c2f",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/0cb5d3e63f930d09.webp",
      "emissiveColor": "#7743e6ff",
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "emissiveIntensity": 0.48,
      "thickness": 0.17,
      "straight": false,
      "emissiveAtNight": true
    }
  },
  {
    "slug": "3d-plot-fl-03",
    "remoteId": "420ffc4ff6a422581571c63148aad7ad",
    "name": "绿色星光",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-03.webp",
    "fallbackHex": "#292929",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/e0d0f6599b493134.webp",
      "emissiveColor": "#0066ffff",
      "emissiveUvScale": [
        1.0,
        35.0
      ],
      "emissiveIntensity": 0.97,
      "thickness": 0.1,
      "straight": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fl-04",
    "remoteId": "198a55ff539a46547cfcf973f957a25e",
    "name": "红色警报",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-04.webp",
    "fallbackHex": "#2a2929",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/dfdfeece257ca322.webp",
      "emissiveColor": "#e05454ff",
      "emissiveUvScale": [
        4.0,
        5.0
      ],
      "emissiveIntensity": 0.29,
      "straight": false
    }
  },
  {
    "slug": "3d-plot-fl-05",
    "remoteId": "9fda50016f2311a9bfe83a473cd682c4",
    "name": "蓝色通道",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-05.webp",
    "fallbackHex": "#292a2b",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/575b29fc23a6056c.webp",
      "emissiveColor": "#11ff94ff",
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "emissiveIntensity": 1.35,
      "thickness": 0.1,
      "straight": false
    }
  },
  {
    "slug": "3d-plot-fl-06",
    "remoteId": "0f1e49d40a8d728b912d5194fbb7c03c",
    "name": "移动白点",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-06.webp",
    "fallbackHex": "#2a2a2c",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/8b59b602a80356ab.webp",
      "emissiveColor": "#acc2f6ff",
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "emissiveIntensity": 3.0,
      "straight": false
    }
  },
  {
    "slug": "3d-plot-fl-07",
    "remoteId": "6571d026e1abb06d20d7cbbf0db94d75",
    "name": "尖锐光芒",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-07.webp",
    "fallbackHex": "#292929",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/3c4d3bc100a4a42f.webp",
      "emissiveColor": "#acc2f6ff",
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "emissiveIntensity": 0.23,
      "straight": false
    }
  },
  {
    "slug": "3d-plot-fl-08",
    "remoteId": "aa6dd8324e66fac928eb9623d2ecc1b8",
    "name": "五星连珠",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-08.webp",
    "fallbackHex": "#292929",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/086d8c274e0e60db.webp",
      "emissiveColor": "#acc2f6ff",
      "emissiveUvScale": [
        1.0,
        2.0
      ],
      "emissiveIntensity": 3.0,
      "thickness": 0.01
    }
  },
  {
    "slug": "3d-plot-fl-09",
    "remoteId": "d806066168b97add86c8fb7093a2323a",
    "name": "黄色闪电",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-09.webp",
    "fallbackHex": "#322f2b",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/9bc0ddd4c98ca435.webp",
      "emissiveColor": "#ffc000ff",
      "emissiveUvScale": [
        1.0,
        0.5
      ],
      "emissiveIntensity": 0.81
    }
  },
  {
    "slug": "3d-plot-fl-10",
    "remoteId": "cf7d0f975ea62621852cbe3e0c200579",
    "name": "黄色虚线",
    "subCategory": "飞线",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "flyline-manager",
    "nodeKind": "flyline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fl-10.webp",
    "fallbackHex": "#2c2b2a",
    "options": {
      "emissiveTextureUrl": "/kits/plotting/textures/b647876539fc44d1.webp",
      "emissiveColor": "#ffc000ff",
      "emissiveUvScale": [
        1.0,
        5.0
      ],
      "emissiveIntensity": 0.26
    }
  },
  {
    "slug": "3d-plot-fn-01",
    "remoteId": "d83c3e6130696c00c4e3faf78d97a15f",
    "name": "方块网格",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-01.webp",
    "fallbackHex": "#7f5f2a",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "emissiveTextureUrl": "/kits/plotting/thumbs/3d-plot-fn-01.webp",
      "emissiveTextureUrlIsVideo": true,
      "color": "#ffa220ff",
      "emissiveColor": "#ffa220ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        4.0,
        1.0
      ],
      "albedoLevel": 0.5,
      "emissiveIntensity": 1.0,
      "emissiveUvSpeed": 3.0,
      "height": 50.0,
      "straight": true,
      "playEmissiveAnimation": false,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-02",
    "remoteId": "e945bdd4eab48025f87c8636792e6de1",
    "name": "斜纹",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-02.webp",
    "fallbackHex": "#765925",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/5b3f636d1a7e72b6.webp",
      "color": "#ffa220ff",
      "emissiveColor": "#ffa220ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        15.0,
        1.0
      ],
      "albedoLevel": 0.5,
      "emissiveIntensity": 0.5,
      "emissiveUvSpeed": 25.0,
      "height": 50.0,
      "straight": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-03",
    "remoteId": "fbcbf78c52eec7858ce3972aa01bfbc3",
    "name": "六边形",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-03.webp",
    "fallbackHex": "#876932",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/aa5d6bfb66fa9a35.webp",
      "emissiveTextureUrl": "/kits/plotting/thumbs/3d-plot-fn-03.webp",
      "emissiveTextureUrlIsVideo": true,
      "color": "#ffa220ff",
      "emissiveColor": "#ffa72fff",
      "albedoUvScale": [
        3.0,
        1.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 1.0,
      "uvSpeed": 1.0,
      "emissiveUvSpeed": 1.0,
      "height": 50.0,
      "pipeRadius": 0.125,
      "straight": true,
      "hasPipe": true,
      "hasAlpha": true,
      "playAnimation": true,
      "animationLoop": true,
      "playEmissiveAnimation": false,
      "emissiveAtNight": false,
      "animationDirection": "uOffset"
    }
  },
  {
    "slug": "3d-plot-fn-04",
    "remoteId": "8b29126e4007108bce627984a3944b97",
    "name": "砖块",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-04.webp",
    "fallbackHex": "#5a441a",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/9db5b37587d2d9aa.webp",
      "color": "#ffa220ff",
      "emissiveColor": "#ffa220ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        4.0,
        2.0
      ],
      "albedoLevel": 0.5,
      "emissiveIntensity": 2.5,
      "emissiveUvSpeed": 2.5,
      "height": 50.0,
      "straight": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-05",
    "remoteId": "d0fd3f4799dd20b438b45cad5ba36ce0",
    "name": "渐变横线",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-05.webp",
    "fallbackHex": "#614a1f",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/36044185b3d6857a.webp",
      "color": "#ffa220ff",
      "emissiveColor": "#ffa72fff",
      "albedoUvScale": [
        3.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        0.75
      ],
      "albedoLevel": 0.5,
      "emissiveIntensity": 2.5,
      "uvSpeed": 1.0,
      "emissiveUvSpeed": 5.0,
      "height": 50.0,
      "pipeRadius": 0.125,
      "straight": true,
      "hasPipe": true,
      "hasAlpha": true,
      "playAnimation": true,
      "animationLoop": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false,
      "animationDirection": "uOffset"
    }
  },
  {
    "slug": "3d-plot-fn-06",
    "remoteId": "ada6e7b86f093bd3f9447a78c97b8cfd",
    "name": "方块粒子",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-06.webp",
    "fallbackHex": "#1f5085",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "color": "#006affff",
      "emissiveColor": "#006affff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 1.0,
      "emissiveUvSpeed": 3.0,
      "height": 50.0,
      "pipeRadius": 0.125,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": false,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-07",
    "remoteId": "3b9bbbe45bb58e2d6ca7645b220cd51f",
    "name": "波纹",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-07.webp",
    "fallbackHex": "#134980",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "color": "#006affff",
      "emissiveColor": "#006affff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "albedoLevel": 0.75,
      "emissiveIntensity": 0.75,
      "emissiveUvSpeed": 3.0,
      "height": 50.0,
      "pipeRadius": 0.125,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": false,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-08",
    "remoteId": "605172bced55d96d236556facd1e238b",
    "name": "光点",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-08.webp",
    "fallbackHex": "#0a4074",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "color": "#005effff",
      "emissiveColor": "#005effff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        3.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 2.0,
      "emissiveUvSpeed": 3.0,
      "height": 50.0,
      "pipeRadius": 0.125,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": false,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-09",
    "remoteId": "270a18165aa7fe091ce3e5d8f247c95d",
    "name": "渐变竖线",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-09.webp",
    "fallbackHex": "#013e69",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/42334575212ebad8.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/7b322abd95a3608f.webp",
      "color": "#005effff",
      "emissiveColor": "#005effff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 0.25,
      "emissiveUvSpeed": 3.0,
      "height": 50.0,
      "pipeRadius": 0.1,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-10",
    "remoteId": "dcaf34f0ca21ef9404789310c573f96e",
    "name": "电子光墙",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-10.webp",
    "fallbackHex": "#002272",
    "options": {
      "color": "#005effff",
      "emissiveColor": "#7ca5ffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 10.0,
      "emissiveUvSpeed": 3.0,
      "height": 10.0,
      "straight": true,
      "playEmissiveAnimation": false,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-11",
    "remoteId": "c8352edaba0f04dd4d3f5b3122b411b9",
    "name": "科技菱形线条",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-11.webp",
    "fallbackHex": "#0446a0",
    "options": {
      "color": "#0057ffff",
      "emissiveColor": "#00ff8cff",
      "emissiveUvScale": [
        11.5,
        0.6
      ],
      "emissiveIntensity": 1.0,
      "emissiveUvSpeed": 2.0,
      "height": 10.0,
      "straight": true,
      "hasAlpha": true,
      "playEmissiveAnimation": false
    }
  },
  {
    "slug": "3d-plot-fn-12",
    "remoteId": "759b6951380965a3e8bfd391f233802e",
    "name": "科技流动线条",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-12.webp",
    "fallbackHex": "#052a6b",
    "options": {
      "color": "#0051b1ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        20.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 300.0,
      "emissiveUvSpeed": 4.0,
      "height": 10.0,
      "straight": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-13",
    "remoteId": "5a9416f9d21153dd7c07794afbf3c87a",
    "name": "科技光点",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-13.webp",
    "fallbackHex": "#022e68",
    "options": {
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        14.0,
        0.7
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 50.0,
      "emissiveUvSpeed": 1.0,
      "height": 10.0,
      "straight": true
    }
  },
  {
    "slug": "3d-plot-fn-14",
    "remoteId": "1c78ae96318ffa0e06119d7009bb0beb",
    "name": "流动电网",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-14.webp",
    "fallbackHex": "#145395",
    "options": {
      "color": "#008cffff",
      "emissiveColor": "#0085ffff",
      "albedoUvScale": [
        2.0,
        1.0
      ],
      "emissiveUvScale": [
        12.0,
        1.0
      ],
      "albedoLevel": 2.0,
      "emissiveIntensity": 20.0,
      "emissiveUvSpeed": 5.0,
      "height": 10.0,
      "pipeRadius": 1.27,
      "straight": true,
      "hasPipe": true
    }
  },
  {
    "slug": "3d-plot-fn-15",
    "remoteId": "6aa06f3f5e67642a2633fb20340e2170",
    "name": "六边形熔岩",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-15.webp",
    "fallbackHex": "#7f3913",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/64b3ac463bf7abe8.webp",
      "color": "#ff4141ff",
      "emissiveColor": "#b5ff0080",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        24.0,
        1.0
      ],
      "albedoLevel": 0.5,
      "emissiveIntensity": 15.0,
      "emissiveUvSpeed": 3.0,
      "height": 10.0,
      "straight": true,
      "playEmissiveAnimation": true
    }
  },
  {
    "slug": "3d-plot-fn-16",
    "remoteId": "e8d4ef037b9fae833b40584664538db9",
    "name": "飘雪",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-16.webp",
    "fallbackHex": "#0a6174",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/fab264c4e44c5fcd.webp",
      "color": "#00abffff",
      "emissiveColor": "#ffffffff",
      "emissiveUvScale": [
        10.0,
        0.6
      ],
      "albedoLevel": 2.0,
      "emissiveIntensity": 50.0,
      "emissiveUvSpeed": 0.2,
      "height": 10.0,
      "straight": true
    }
  },
  {
    "slug": "3d-plot-fn-17",
    "remoteId": "63bd0b3898c787d92e1f9d336b99d166",
    "name": "落叶",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-17.webp",
    "fallbackHex": "#118727",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/6e05484349dbb966.webp",
      "color": "#00ff5e00",
      "emissiveColor": "#05ff0080",
      "emissiveUvScale": [
        18.0,
        1.0
      ],
      "albedoLevel": 0.9,
      "emissiveIntensity": 80.0,
      "emissiveUvSpeed": 0.5,
      "height": 10.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-18",
    "remoteId": "163fd57b91c404993be7c6b92f3ecf0d",
    "name": "漂浮方块",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-18.webp",
    "fallbackHex": "#0a407e",
    "options": {
      "emissiveColor": "#009cffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        15.0,
        1.0
      ],
      "albedoLevel": 1.2,
      "emissiveIntensity": 8.0,
      "emissiveUvSpeed": 0.5,
      "height": 10.0,
      "straight": true
    }
  },
  {
    "slug": "3d-plot-fn-19",
    "remoteId": "611382661fda9a062bc77560d27cd9dd",
    "name": "网格墙",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-19.webp",
    "fallbackHex": "#003473",
    "options": {
      "emissiveUvScale": [
        16.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 8.0,
      "emissiveUvSpeed": 0.5,
      "height": 10.0,
      "straight": true
    }
  },
  {
    "slug": "3d-plot-fn-20",
    "remoteId": "40a169e0652599c85760649dacc07ea3",
    "name": "炫彩流光",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-20.webp",
    "fallbackHex": "#6c4a94",
    "options": {
      "color": "#914ffeff",
      "emissiveUvScale": [
        5.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 1.0,
      "emissiveUvSpeed": 0.1,
      "height": 10.0,
      "straight": true,
      "playEmissiveAnimation": true
    }
  },
  {
    "slug": "3d-plot-fn-21",
    "remoteId": "8e1fcd1d22c153a5b18ada1f2f155154",
    "name": "火焰围栏",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-21.webp",
    "fallbackHex": "#65401b",
    "options": {
      "color": "#ff2300ff",
      "emissiveColor": "#ff8245ff",
      "emissiveUvScale": [
        16.0,
        1.0
      ],
      "albedoLevel": 2.0,
      "emissiveIntensity": 6.0,
      "height": 20.0,
      "straight": true,
      "playEmissiveAnimation": false
    }
  },
  {
    "slug": "3d-plot-fn-22",
    "remoteId": "ab0a225b49df50f4059169da8aa3b730",
    "name": "线条星星",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-22.webp",
    "fallbackHex": "#073f76",
    "options": {
      "emissiveUvScale": [
        9.0,
        0.8
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 2.0,
      "height": 20.0,
      "yOffset": 0.0,
      "straight": true,
      "playEmissiveAnimation": false
    }
  },
  {
    "slug": "3d-plot-fn-23",
    "remoteId": "aa17e9fea8d961f5037f95c3c3b82644",
    "name": "科技方框",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-23.webp",
    "fallbackHex": "#064a9a",
    "options": {
      "emissiveColor": "#006effff",
      "emissiveUvScale": [
        16.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 20.0,
      "emissiveUvSpeed": 2.0,
      "height": 10.0,
      "straight": true
    }
  },
  {
    "slug": "3d-plot-fn-24",
    "remoteId": "6e88475dfe9d49a59eb272e40d8ca666",
    "name": "流动科技方框",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-24.webp",
    "fallbackHex": "#044383",
    "options": {
      "emissiveUvScale": [
        15.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 6.0,
      "emissiveUvSpeed": 2.0,
      "height": 10.0,
      "straight": true
    }
  },
  {
    "slug": "3d-plot-fn-25",
    "remoteId": "393e583e72608b26cce7c60f084963a9",
    "name": "流动电路网",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-25.webp",
    "fallbackHex": "#0d4783",
    "options": {
      "emissiveUvScale": [
        8.0,
        0.5
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 2.0,
      "emissiveUvSpeed": 1.0,
      "height": 10.0,
      "straight": true,
      "playEmissiveAnimation": true
    }
  },
  {
    "slug": "3d-plot-fn-26",
    "remoteId": "108d355f440d4eaadf7452cf68f8cd1e",
    "name": "垂直光波",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-26.webp",
    "fallbackHex": "#5a82ca",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/c472eeef54885e40.webp",
      "color": "#004fffff",
      "emissiveColor": "#007dffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 2.0,
      "emissiveIntensity": 16.0,
      "uvSpeed": 2.0,
      "emissiveUvSpeed": 4.0,
      "height": 12.0,
      "pipeRadius": 1.2,
      "pipeYOffset": 1.0,
      "straight": false,
      "hasPipe": true,
      "hasAlpha": true,
      "playAnimation": false,
      "animationLoop": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false,
      "animationDirection": "vOffset"
    }
  },
  {
    "slug": "3d-plot-fn-27",
    "remoteId": "b783d20f212ef75ea46652610361c9e0",
    "name": "靛蓝脉冲",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-27.webp",
    "fallbackHex": "#247095",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/3b100be779c12587.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/da43a0310e1299d4.webp",
      "color": "#33ccffff",
      "emissiveColor": "#33ddffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 2.0,
      "emissiveIntensity": 10.0,
      "uvSpeed": 2.0,
      "emissiveUvSpeed": 12.0,
      "height": 16.0,
      "pipeRadius": 1.2,
      "pipeYOffset": 1.0,
      "straight": false,
      "hasPipe": false,
      "hasAlpha": true,
      "playAnimation": false,
      "animationLoop": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false,
      "animationDirection": "vOffset"
    }
  },
  {
    "slug": "3d-plot-fn-28",
    "remoteId": "eeb21791fcb2bdf8517ebda9bea76ba7",
    "name": "黄色警戒",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-28.webp",
    "fallbackHex": "#95872c",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/d767e86c58c97128.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/6000c24dd126465e.webp",
      "color": "#f5cd03ff",
      "emissiveColor": "#ffffffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        40.0,
        1.0
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 1.5,
      "uvSpeed": 40.0,
      "emissiveUvSpeed": 48.0,
      "height": 16.0,
      "pipeRadius": 1.2,
      "pipeYOffset": 1.0,
      "straight": false,
      "hasPipe": false,
      "hasAlpha": true,
      "playAnimation": false,
      "animationLoop": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false,
      "animationDirection": "uOffset"
    }
  },
  {
    "slug": "3d-plot-fn-29",
    "remoteId": "aea7a62ac191d4123a4cbcdabc2e4628",
    "name": "危险信号",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-29.webp",
    "fallbackHex": "#761f21",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/70eb6e1305e73545.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/fffe4a3fde8408d8.webp",
      "color": "#ffc2c2ff",
      "emissiveColor": "#ffc2c2ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        48.0,
        0.8
      ],
      "albedoLevel": 1.0,
      "emissiveIntensity": 16.0,
      "uvSpeed": 2.0,
      "emissiveUvSpeed": 16.0,
      "height": 16.0,
      "pipeRadius": 1.2,
      "pipeYOffset": 1.0,
      "straight": false,
      "hasPipe": false,
      "hasAlpha": true,
      "playAnimation": false,
      "animationLoop": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false,
      "animationDirection": "vOffset"
    }
  },
  {
    "slug": "3d-plot-fn-30",
    "remoteId": "2f8143fb440340e8acb681b34f19f758",
    "name": "光线",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-30.webp",
    "fallbackHex": "#5c3005",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/2e26faf67947839a.webp",
      "emissiveTextureUrl": "/kits/plotting/thumbs/3d-plot-fn-30.webp",
      "emissiveTextureUrlIsVideo": true,
      "tubeEmissiveTextureUrl": "/kits/plotting/textures/8975bd3ffedd18b0.webp",
      "color": "#ff6a00ff",
      "emissiveColor": "#ff6a00ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        5.0,
        1.0
      ],
      "albedoLevel": 0.75,
      "emissiveIntensity": 100.0,
      "emissiveUvSpeed": 10.0,
      "height": 10.0,
      "pipeRadius": 0.15,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-31",
    "remoteId": "99738b6e89532eb550f6e4c12b7269cd",
    "name": "波浪",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-31.webp",
    "fallbackHex": "#146456",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/2e26faf67947839a.webp",
      "emissiveTextureUrl": "/kits/plotting/thumbs/3d-plot-fn-31.webp",
      "emissiveTextureUrlIsVideo": true,
      "tubeEmissiveTextureUrl": "/kits/plotting/textures/72582217bd992169.webp",
      "color": "#00ffd4ff",
      "emissiveColor": "#00ffd4ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "albedoLevel": 0.4,
      "emissiveIntensity": 7.5,
      "emissiveUvSpeed": 2.0,
      "height": 10.0,
      "pipeRadius": 0.15,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-fn-32",
    "remoteId": "d90b04b38f7a40e96feb25a67470b232",
    "name": "菱形",
    "subCategory": "电子围栏",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "fence-manager",
    "nodeKind": "fence",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-fn-32.webp",
    "fallbackHex": "#0b384c",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/92b8eafdb4df8ea4.webp",
      "emissiveTextureUrl": "/kits/plotting/thumbs/3d-plot-fn-32.webp",
      "emissiveTextureUrlIsVideo": true,
      "tubeEmissiveTextureUrl": "/kits/plotting/textures/f012822bd4f8304d.webp",
      "color": "#00aaffff",
      "emissiveColor": "#00aaffff",
      "albedoUvScale": [
        30.0,
        0.75
      ],
      "emissiveUvScale": [
        30.0,
        0.75
      ],
      "albedoLevel": 1.5,
      "emissiveIntensity": 25.0,
      "emissiveUvSpeed": 0.0,
      "height": 10.0,
      "pipeRadius": 0.15,
      "straight": true,
      "hasPipe": true,
      "playEmissiveAnimation": true,
      "emissiveAtNight": false
    }
  },
  {
    "slug": "3d-plot-tb-01",
    "remoteId": "b5b046a79fd47508742c299eae83aefa",
    "name": "红色管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-01.webp",
    "fallbackHex": "#352c2a",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/eb479b0a4793785d.webp",
      "alphaTextureUrl": "/kits/plotting/textures/f80738902a9640fd.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        2.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-02",
    "remoteId": "01794ba296dfd03d4154d685d9101958",
    "name": "黄色管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-02.webp",
    "fallbackHex": "#35322b",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/21efd27d4e8a2ffa.webp",
      "alphaTextureUrl": "/kits/plotting/textures/2a444e33ce02381b.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        2.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-03",
    "remoteId": "c49836efa8f40798ef5482d5eb02cd3e",
    "name": "蓝色管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-03.webp",
    "fallbackHex": "#2d2e32",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/1df396b630f8e699.webp",
      "alphaTextureUrl": "/kits/plotting/textures/47d8b7ac4facf68a.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        2.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-04",
    "remoteId": "71eaead0fb286f37974efe4a1236b34e",
    "name": "绿色管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-04.webp",
    "fallbackHex": "#30332e",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/b77088a02a17038a.webp",
      "alphaTextureUrl": "/kits/plotting/textures/8ea92b406d583551.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        2.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-05",
    "remoteId": "969e288ceef466b83b4387eebb86be87",
    "name": "紫色管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-05.webp",
    "fallbackHex": "#342c32",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/8026c9d7864b8190.webp",
      "alphaTextureUrl": "/kits/plotting/textures/60063a5d53d5c328.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        2.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-06",
    "remoteId": "610d7d89899ebf46c45aa781d32bd7fd",
    "name": "蓝色环形管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-06.webp",
    "fallbackHex": "#2c2b29",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/57bfc15267d79956.webp",
      "alphaTextureUrl": "/kits/plotting/textures/1df396b630f8e699.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        50.0
      ],
      "albedoLevel": 1.5,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "animationDirection": "uOffset",
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-07",
    "remoteId": "3d372811698d115293d80f5e996c5600",
    "name": "蓝色箭头管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-07.webp",
    "fallbackHex": "#2b2b2a",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/05ea753e676f3933.webp",
      "color": "#0066ffff",
      "albedoUvScale": [
        1.0,
        8.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "animationDirection": "vOffset",
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-08",
    "remoteId": "14b6190cc25f3785e6a4fe2bea0f69bc",
    "name": "蓝色飘带管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-08.webp",
    "fallbackHex": "#2c2c2f",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/e52df5575271ef7b.webp",
      "alphaTextureUrl": "/kits/plotting/textures/1df396b630f8e699.webp",
      "color": "#0066ffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "animationDirection": "uOffset",
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-09",
    "remoteId": "8ebc74ce0f3466c2f1d6ab6f5764fc62",
    "name": "蓝色线条管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-09.webp",
    "fallbackHex": "#2b2b2a",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/9f2f60ed1227a2d2.webp",
      "color": "#0066ffff",
      "albedoUvScale": [
        6.0,
        2.0
      ],
      "albedoLevel": 3.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "animationDirection": "vOffset",
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-tb-10",
    "remoteId": "eef4f7618a6c495dbe211a9591568045",
    "name": "绿色渐变管道",
    "subCategory": "管道",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "tube-marker-manager",
    "nodeKind": "pipeline",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-tb-10.webp",
    "fallbackHex": "#2e312f",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/845bf91c514b9bb5.webp",
      "alphaTextureUrl": "/kits/plotting/textures/b77088a02a17038a.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        4.0,
        1.0
      ],
      "albedoLevel": 2.0,
      "uvSpeed": 5.0,
      "pipeYOffset": 3.0,
      "radius": 1.5,
      "playAnimation": true,
      "disableLighting": false,
      "unlit": true,
      "animationDirection": "uOffset",
      "transparencyMode": "0"
    }
  },
  {
    "slug": "3d-plot-lt-01",
    "remoteId": "7fc83df93243e689127fe5ef2801d603",
    "name": "蓝色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-01.webp",
    "fallbackHex": "#163f53",
    "options": {
      "color": "#c4dbffff",
      "emissiveColor": "#c4dbffff",
      "width": 2.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.5,
        0.0
      ],
      "direction": "forward",
      "textureType": "colors",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-02",
    "remoteId": "24644c6ddee2cb2897a88004ecd390f0",
    "name": "玫红色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-02.webp",
    "fallbackHex": "#4d163a",
    "options": {
      "color": "#ffe5c9ff",
      "emissiveColor": "#ffe5c9ff",
      "emissiveIntensity": 1.0,
      "width": 2.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "emissiveAtNight": false,
      "direction": "forward",
      "textureType": "colors",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#f80064",
        "0.5|#9831da00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-03",
    "remoteId": "9ad982ef9a0de37c9500afcecca90821",
    "name": "绿色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-03.webp",
    "fallbackHex": "#375519",
    "options": {
      "color": "#c9ffddff",
      "emissiveColor": "#c9ffddff",
      "emissiveIntensity": 0.5,
      "width": 0.5,
      "speed": 100.0,
      "emissiveAtNight": false,
      "direction": "forward",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#33ff00",
        "0.5|#ebff0000"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-04",
    "remoteId": "55cd485ef762c4104d2a0fcf2b162ec7",
    "name": "红色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-04.webp",
    "fallbackHex": "#551919",
    "options": {
      "color": "#ffc9c9ff",
      "emissiveColor": "#ffc9c9ff",
      "emissiveIntensity": 0.5,
      "width": 0.5,
      "speed": 100.0,
      "emissiveAtNight": false,
      "direction": "forward",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#ff0000",
        "0.5|#ff060600"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-05",
    "remoteId": "f1e8b5db7c91f2019fe7738333127912",
    "name": "紫色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-05.webp",
    "fallbackHex": "#471750",
    "options": {
      "color": "#d5c9ffff",
      "emissiveColor": "#d5c9ffff",
      "emissiveIntensity": 0.5,
      "width": 0.5,
      "speed": 100.0,
      "emissiveAtNight": false,
      "direction": "forward",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#f200ff",
        "0.5|#e300ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-06",
    "remoteId": "06b6f67e68b2751084846a17845391f3",
    "name": "蓝绿渐变流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-06.webp",
    "fallbackHex": "#1b3433",
    "options": {
      "color": "#c9ffe3ff",
      "emissiveColor": "#c9ffe3ff",
      "emissiveIntensity": 0.5,
      "width": 10.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "gradientColors": [
        "0.0|#01f4ae00",
        "0.15|#4285f8",
        "0.5|#01f4ae00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-07",
    "remoteId": "fb046ee6e7ff7c1be8f21001dc00c5d6",
    "name": "黄紫渐变流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-07.webp",
    "fallbackHex": "#392b2d",
    "options": {
      "color": "#ffe5c9ff",
      "emissiveColor": "#ffe5c9ff",
      "emissiveIntensity": 1.0,
      "width": 2.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "gradientColors": [
        "0.0|#d291ff00",
        "0.15|#fab354",
        "0.5|#d291ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-08",
    "remoteId": "5de2385d708ebe8e238e9a74e521787f",
    "name": "玫紫渐变流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-08.webp",
    "fallbackHex": "#390e2b",
    "options": {
      "color": "#e9c9ffff",
      "emissiveColor": "#e9c9ffff",
      "emissiveIntensity": 1.0,
      "width": 2.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "gradientColors": [
        "0.0|#9831da00",
        "0.15|#f80064",
        "0.5|#9831da00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-09",
    "remoteId": "b1a8ec98ba61ffc8979c9edc3fbff8a0",
    "name": "蓝紫渐变流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-09.webp",
    "fallbackHex": "#322039",
    "options": {
      "color": "#f4c9ffff",
      "emissiveColor": "#f4c9ffff",
      "emissiveIntensity": 1.0,
      "width": 2.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "gradientColors": [
        "0.0|#f176d200",
        "0.15|#513ad6",
        "0.5|#f176d200"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-10",
    "remoteId": "7d8569b8332d6109699849760ded85bd",
    "name": "青绿渐变流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-10.webp",
    "fallbackHex": "#29432c",
    "options": {
      "color": "#ccffc9ff",
      "emissiveColor": "#ccffc9ff",
      "emissiveIntensity": 0.5,
      "width": 0.5,
      "speed": 100.0,
      "emissiveAtNight": false,
      "direction": "forward",
      "gradientColors": [
        "0.0|#f0e44200",
        "0.15|#0dfcf1",
        "0.5|#f0e44200"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-11",
    "remoteId": "299f51f8991fdb10bd1524d369eb1907",
    "name": "橙色线条流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-11.webp",
    "fallbackHex": "#311c0b",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/c6b90d2617acb6f4.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/04c17f9974de08b4.webp",
      "color": "#ffffffff",
      "emissiveColor": "#ff6300ff",
      "albedoUvScale": [
        2.0,
        2.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 5.0,
      "width": 5.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "textureType": "texture"
    }
  },
  {
    "slug": "3d-plot-lt-12",
    "remoteId": "55910e5131dd5cf46c0e5c9d0b211a68",
    "name": "蓝色线条流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-12.webp",
    "fallbackHex": "#171e22",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/60aa63c2acd32d0b.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/6d1b5f8e84616fac.webp",
      "color": "#b6fdffff",
      "emissiveColor": "#022a32ff",
      "albedoUvScale": [
        3.0,
        3.0
      ],
      "emissiveUvScale": [
        2.0,
        2.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 11.4,
      "width": 5.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "offset": [
        0.0,
        0.5,
        0.0
      ],
      "textureType": "texture"
    }
  },
  {
    "slug": "3d-plot-lt-13",
    "remoteId": "6a9e226d60488254847aef75aac6883a",
    "name": "蓝色飘带流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-13.webp",
    "fallbackHex": "#0e2e5c",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/e52df5575271ef7b.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/e52df5575271ef7b.webp",
      "color": "#ffffffff",
      "emissiveColor": "#c4dbffff",
      "albedoLevel": 3.0,
      "emissiveIntensity": 4.0,
      "width": 5.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "direction": "forward",
      "textureType": "texture"
    }
  },
  {
    "slug": "3d-plot-lt-14",
    "remoteId": "f3fe22972f891b19c1867c802f0e2023",
    "name": "彩色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-14.webp",
    "fallbackHex": "#1f1b24",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/1c03f7da14dc7d1b.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/52607807ef5c0cbc.webp",
      "color": "#fff6f6ff",
      "emissiveColor": "#2b2424ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        5.0,
        5.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 0.0,
      "width": 3.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "emissiveAtNight": false,
      "textureType": "texture"
    }
  },
  {
    "slug": "3d-plot-lt-15",
    "remoteId": "6a99fd91ede2891d58d1b3cd5ccb008e",
    "name": "蓝粉线条流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-15.webp",
    "fallbackHex": "#131d24",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/7e6e4463816f293a.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/47a3a5b166d77cff.webp",
      "color": "#00d9ffff",
      "emissiveColor": "#ff006bff",
      "albedoUvScale": [
        3.0,
        3.0
      ],
      "emissiveUvScale": [
        5.0,
        1.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 3.0,
      "width": 3.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "hasAlpha": true,
      "textureType": "texture"
    }
  },
  {
    "slug": "3d-plot-lt-16",
    "remoteId": "cf6f9ad1b44baf69bb298d522215c77b",
    "name": "橘红色流光",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-16.webp",
    "fallbackHex": "#3d1d10",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/3040eb06841ffcdc.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/3040eb06841ffcdc.webp",
      "color": "#ffffffff",
      "emissiveColor": "#ffd7b7ff",
      "albedoUvScale": [
        3.0,
        3.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 12.9,
      "width": 3.0,
      "speed": 100.0,
      "smoothness": 1.0,
      "textureType": "texture"
    }
  },
  {
    "slug": "3d-plot-lt-17",
    "remoteId": "006a65bf7398235c06495f1a538f7f4e",
    "name": "流光样式1",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-17.webp",
    "fallbackHex": "#1d1f27",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/6c6273debc2a3429.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/6c6273debc2a3429.webp",
      "color": "#c0beffff",
      "emissiveColor": "#7470ffff",
      "albedoUvScale": [
        13.0,
        1.0
      ],
      "emissiveUvScale": [
        13.0,
        1.0
      ],
      "albedoLevel": 6.0,
      "emissiveIntensity": 7.0,
      "width": 2.0,
      "speed": 60.0,
      "smoothness": 1.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-18",
    "remoteId": "674ca3ebd3004ef1dba63fbe88480344",
    "name": "流光样式2",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-18.webp",
    "fallbackHex": "#272423",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/8257f922cd1de2c3.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/d24aea6b12edc945.webp",
      "color": "#ff9221ff",
      "emissiveColor": "#ff4500ff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 2.0,
      "width": 2.0,
      "speed": 30.0,
      "smoothness": 1.0,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-19",
    "remoteId": "14ef7e77b989c01756d9f430a11fe6e7",
    "name": "流光样式3",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-19.webp",
    "fallbackHex": "#1b1d22",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/452635ba7716ca93.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/452635ba7716ca93.webp",
      "color": "#ff1919ff",
      "emissiveColor": "#ff0808ff",
      "albedoUvScale": [
        2.0,
        1.0
      ],
      "emissiveUvScale": [
        2.0,
        1.0
      ],
      "emissiveIntensity": 4.5,
      "width": 2.0,
      "speed": 40.0,
      "smoothness": 1.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-20",
    "remoteId": "d9c9df2d5df3e6c50ad2056344c61d25",
    "name": "流光样式4",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-20.webp",
    "fallbackHex": "#1e2237",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/e3e7f297b0b479f5.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/e3e7f297b0b479f5.webp",
      "color": "#4d54ffff",
      "emissiveColor": "#2a4cffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 9.2,
      "width": 2.0,
      "speed": 22.0,
      "smoothness": 1.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-21",
    "remoteId": "94633c4dc9a7a851e0c88d6673d5fe6b",
    "name": "流光样式5",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-21.webp",
    "fallbackHex": "#1b222f",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/71427e73852876f6.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/71427e73852876f6.webp",
      "color": "#1c84ffff",
      "emissiveColor": "#1c84ffff",
      "albedoUvScale": [
        2.6,
        1.0
      ],
      "emissiveUvScale": [
        2.6,
        1.0
      ],
      "albedoLevel": 3.0,
      "emissiveIntensity": 7.8,
      "width": 2.0,
      "speed": 23.0,
      "smoothness": 1.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-22",
    "remoteId": "99d66035531e975db80d89e2ee52c9cb",
    "name": "流光样式6",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-22.webp",
    "fallbackHex": "#242827",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/0e4fa3a782c667ea.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/4b2bbbc958634d22.webp",
      "color": "#ffffffff",
      "emissiveColor": "#ff9100ff",
      "albedoUvScale": [
        14.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 2.6,
      "emissiveIntensity": 2.1,
      "width": 2.0,
      "speed": 23.0,
      "smoothness": 1.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-23",
    "remoteId": "1bd457c5bb03257c8bfee6c9c510b067",
    "name": "流光样式7",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-23.webp",
    "fallbackHex": "#1f1f24",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/0f0d1346707b2bbf.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/a2ff1aec091708da.webp",
      "color": "#ffffffff",
      "emissiveColor": "#ffffffff",
      "albedoUvScale": [
        4.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        3.0
      ],
      "albedoLevel": 12.0,
      "emissiveIntensity": 34.5,
      "width": 2.0,
      "speed": 46.0,
      "smoothness": 1.0,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-24",
    "remoteId": "6021b49105b21d4b69241d00353f4c9c",
    "name": "流光样式8",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-24.webp",
    "fallbackHex": "#1e2832",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/9c7eb6ede270a143.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/66c8c4149c7ed2f3.webp",
      "color": "#cff6ffff",
      "emissiveColor": "#39fff3ff",
      "albedoUvScale": [
        3.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.4
      ],
      "albedoLevel": 5.0,
      "emissiveIntensity": 3.9,
      "width": 2.0,
      "speed": 35.0,
      "smoothness": 1.0,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-25",
    "remoteId": "d028ef968234c260ad72cb09837e2b5a",
    "name": "流光样式9",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-25.webp",
    "fallbackHex": "#20212d",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/8ebf93fbc4c94785.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/aeff93aca118e535.webp",
      "color": "#77ceffff",
      "emissiveColor": "#ff0000ff",
      "albedoUvScale": [
        5.2,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        1.0
      ],
      "albedoLevel": 4.0,
      "emissiveIntensity": 3.1,
      "width": 2.0,
      "speed": 44.0,
      "smoothness": 1.0,
      "straight": false,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-26",
    "remoteId": "8ebc8fa7eab5fdd018ab88fcb3c4e38a",
    "name": "流光样式10",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-26.webp",
    "fallbackHex": "#1a212d",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/62a70dda9c2d9b3e.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/4b2bbbc958634d22.webp",
      "color": "#9bcfffff",
      "emissiveColor": "#004fffff",
      "albedoUvScale": [
        12.0,
        1.0
      ],
      "emissiveUvScale": [
        1.4,
        1.0
      ],
      "albedoLevel": 4.0,
      "emissiveIntensity": 3.6,
      "width": 2.0,
      "speed": 40.0,
      "smoothness": 1.0,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-lt-27",
    "remoteId": "690e77bc2ac433a5f3dc419862aae689",
    "name": "流光样式11",
    "subCategory": "流光",
    "categoryTags": [],
    "vip": true,
    "minPlan": "BUSINESS",
    "pieceType": "light-trail-manager",
    "nodeKind": "streamer",
    "placementMode": [
      "path"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-lt-27.webp",
    "fallbackHex": "#202024",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/8a25bbf1c418a45a.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/4b2bbbc958634d22.webp",
      "color": "#ffffffff",
      "emissiveColor": "#ff9303ff",
      "albedoUvScale": [
        12.0,
        1.0
      ],
      "emissiveUvScale": [
        1.4,
        1.0
      ],
      "albedoLevel": 4.0,
      "emissiveIntensity": 3.0,
      "width": 2.0,
      "speed": 40.0,
      "smoothness": 1.0,
      "straight": true,
      "hasAlpha": true,
      "emissiveAtNight": false,
      "offset": [
        0.0,
        0.1,
        0.0
      ],
      "direction": "forward",
      "textureType": "texture",
      "gradientColors": [
        "0.0|#ffffff",
        "0.15|#00e1ff",
        "0.5|#00d9ff00"
      ]
    }
  },
  {
    "slug": "3d-plot-pg-01",
    "remoteId": "8d527067c74e6455d8da0e2b349f5bab",
    "name": "黄色多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-01.webp",
    "fallbackHex": "#514d37",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/17257a43e820a1e3.webp",
      "emissiveTextureUrl": "/kits/plotting/textures/0b33cee83333f7fe.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "emissiveUvScale": [
        1.0,
        0.6
      ],
      "emissiveIntensity": 0.0,
      "thickness": 10.0,
      "polygonY": 2.0,
      "curved": false,
      "hasAlpha": true,
      "playAnimation": false
    }
  },
  {
    "slug": "3d-plot-pg-02",
    "remoteId": "5c82646ec230c9a53c8a5a7986aac6a5",
    "name": "蓝色多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-02.webp",
    "fallbackHex": "#2d474a",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/ce0eed299b1464d1.webp",
      "color": "#ffffffff",
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-03",
    "remoteId": "e78150d5ce68242b6682493d85c3d41f",
    "name": "绿色多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-03.webp",
    "fallbackHex": "#3e4e3f",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/8787e8033432271a.webp",
      "color": "#ffffffff",
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-04",
    "remoteId": "2a9d6f67cd32f807c2191af5fa8962d0",
    "name": "红色多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-04.webp",
    "fallbackHex": "#4b2526",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/217629e9e2027794.webp",
      "color": "#ffffffff",
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-05",
    "remoteId": "2fac463533f2f480ba2444c30d15adab",
    "name": "粉色多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-05.webp",
    "fallbackHex": "#5b3f49",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/9b8bc9f8c2fe7d34.webp",
      "color": "#ffffffff",
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-06",
    "remoteId": "86fee8a054eed963a21c927978e4357d",
    "name": "蓝色波纹多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-06.webp",
    "fallbackHex": "#32515c",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/abb0adfa2c1ae27e.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-07",
    "remoteId": "d49f762d92a752f8a3cca22dfae6346f",
    "name": "绿色渐变多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-07.webp",
    "fallbackHex": "#395a54",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/845bf91c514b9bb5.webp",
      "color": "#ffffffff",
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-08",
    "remoteId": "b1368c21ccd59b38aab66500f310c550",
    "name": "粉色渐变多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-08.webp",
    "fallbackHex": "#655c56",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/23fd7a74e5c41dd9.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-09",
    "remoteId": "e2e3bffa2a091a21d90fad2ac473d227",
    "name": "橙色渐变多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-09.webp",
    "fallbackHex": "#61472b",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/660a24d01978dbc7.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        1.0,
        1.0
      ],
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-10",
    "remoteId": "533e95cac519e00a2891268761c0f937",
    "name": "黑色科技多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-10.webp",
    "fallbackHex": "#2c2c2f",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/3f99718805a8429d.webp",
      "color": "#ffffffff",
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-pg-11",
    "remoteId": "36a5d4e7081b9d95d2268282d94208bd",
    "name": "条纹状多边形",
    "subCategory": "多边形",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "polygon-manager",
    "nodeKind": "polygon",
    "placementMode": [
      "direct",
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-pg-11.webp",
    "fallbackHex": "#313836",
    "options": {
      "baseTextureUrl": "/kits/plotting/textures/e465bcb820d74b5a.webp",
      "color": "#ffffffff",
      "albedoUvScale": [
        2.0,
        2.0
      ],
      "thickness": 10.0,
      "curved": false,
      "hasAlpha": true,
      "disableLighting": false,
      "unlit": true
    }
  },
  {
    "slug": "3d-plot-hm-01",
    "remoteId": "b44cb1922c84fc62d62931ea731bf9e4",
    "name": "热力图-网格",
    "subCategory": "热力图",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "heatmap",
    "nodeKind": "heatmap",
    "placementMode": [
      "direct"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-hm-01.webp",
    "fallbackHex": "#31442f",
    "options": {
      "maxHeight": 20.0,
      "divisions": 100.0,
      "wireframe": true,
      "transparencyMode": "2",
      "gradientColors": [
        "0.0|#3176dd00",
        "0.135|#23fbfbbd",
        "0.27|#00ff0082",
        "0.485|#e3ff00",
        "0.71|#ff710a",
        "1.0|#ff0000"
      ]
    }
  },
  {
    "slug": "3d-plot-hm-02",
    "remoteId": "eb8495eaa0dbd043bdb6c559a35f0a8f",
    "name": "热力图-面性",
    "subCategory": "热力图",
    "categoryTags": [],
    "vip": false,
    "minPlan": "FREE",
    "pieceType": "heatmap",
    "nodeKind": "heatmap",
    "placementMode": [
      "direct"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-hm-02.webp",
    "fallbackHex": "#38542e",
    "options": {
      "maxHeight": 20.0,
      "divisions": 100.0,
      "wireframe": false,
      "mode": "heatmap",
      "transparencyMode": "2",
      "gradientColors": [
        "0.0|#3176dd00",
        "0.135|#23fbfb33",
        "0.27|#00ff0082",
        "0.485|#e3ff00",
        "0.71|#ff710a",
        "1.0|#ff0000"
      ]
    }
  },
  {
    "slug": "3d-plot-hm-03",
    "remoteId": "730318f97821d8131e2cd1c8fd83745e",
    "name": "热力图-点阵",
    "subCategory": "热力图",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "heatmap",
    "nodeKind": "heatmap",
    "placementMode": [
      "direct"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-hm-03.webp",
    "fallbackHex": "#324927",
    "options": {
      "alphaTextureUrl": "/kits/plotting/textures/a3407487decb75ef.webp",
      "maxHeight": 0.0,
      "divisions": 100.0,
      "wireframe": false,
      "mode": "heatmap",
      "transparencyMode": "2",
      "gradientColors": [
        "0.0|#3176dd00",
        "0.135|#23fbfb33",
        "0.27|#00ff0082",
        "0.485|#e3ff00",
        "0.71|#ff710a",
        "1.0|#ff0000"
      ]
    }
  },
  {
    "slug": "3d-plot-hm-04",
    "remoteId": "33c31a3eec68968bfe7102c0563aff7c",
    "name": "热力图-立住",
    "subCategory": "热力图",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "heatmap",
    "nodeKind": "heatmap",
    "placementMode": [
      "direct"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-hm-04.webp",
    "fallbackHex": "#424d2f",
    "options": {
      "alphaTextureUrl": "/kits/plotting/textures/a3407487decb75ef.webp",
      "radius": 80.0,
      "maxHeight": 0.0,
      "barSize": 5.0,
      "barMinHeight": 20.0,
      "barMaxHeight": 80.0,
      "wireframe": false,
      "mode": "bar3d",
      "transparencyMode": "2",
      "gradientColors": [
        "0.0|#3176dd00",
        "0.135|#23fbfbbd",
        "0.27|#00ff0082",
        "0.485|#e3ff00",
        "0.71|#ff710a",
        "1.0|#ff0000"
      ]
    }
  },
  {
    "slug": "3d-plot-video-projection",
    "remoteId": "builtin-projector-video-fusion",
    "name": "投影视频融合",
    "subCategory": "视频融合",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "fusion-manager-v2",
    "nodeKind": "videoFusion",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-video-projection.webp",
    "fallbackHex": "#393c43",
    "options": {
      "kind": "projection",
      "videoUrl": "/kits/assets/ada3991bd3be8ba62eb7f75808e3a9f367a3422b69d5a00c37d274ffe41a18a6.mp4",
      "fov": 0.8,
      "videoSize": [
        1920,
        1080
      ],
      "zDistance": [
        1,
        10000
      ],
      "zBias": 1,
      "alpha": 1,
      "protocolType": "local"
    }
  },
  {
    "slug": "3d-plot-mil-attack",
    "remoteId": "builtin-military-attack-arrow",
    "name": "攻击箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-attack-arrow",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-attack.webp",
    "fallbackHex": "#29292a",
    "options": {
      "symbolKind": "military-attack-arrow",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-swallow",
    "remoteId": "builtin-military-attack-arrow-yw",
    "name": "燕尾攻击箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-attack-arrow-yw",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-swallow.webp",
    "fallbackHex": "#2a2a2c",
    "options": {
      "symbolKind": "military-attack-arrow-yw",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-flat",
    "remoteId": "builtin-military-attack-arrow-pw",
    "name": "平尾攻击箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-attack-arrow-pw",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-flat.webp",
    "fallbackHex": "#2a2a2c",
    "options": {
      "symbolKind": "military-attack-arrow-pw",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-straight",
    "remoteId": "builtin-military-fine-arrow",
    "name": "粗直箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-fine-arrow",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-straight.webp",
    "fallbackHex": "#28282a",
    "options": {
      "symbolKind": "military-fine-arrow",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-swallow-straight",
    "remoteId": "builtin-military-fine-arrow-yw",
    "name": "燕尾直箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-fine-arrow-yw",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-swallow-straight.webp",
    "fallbackHex": "#28282a",
    "options": {
      "symbolKind": "military-fine-arrow-yw",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-single",
    "remoteId": "builtin-military-straight-arrow",
    "name": "粗单尖直箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-straight-arrow",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-single.webp",
    "fallbackHex": "#28282a",
    "options": {
      "symbolKind": "military-straight-arrow",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-pincer",
    "remoteId": "builtin-military-double-arrow",
    "name": "钳击箭头",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-double-arrow",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-pincer.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "symbolKind": "military-double-arrow",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-closed",
    "remoteId": "builtin-military-close-curve",
    "name": "闭合曲面",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-close-curve",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-closed.webp",
    "fallbackHex": "#2a2a2c",
    "options": {
      "symbolKind": "military-close-curve",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  },
  {
    "slug": "3d-plot-mil-assembly",
    "remoteId": "builtin-military-gathering-place",
    "name": "集结地",
    "subCategory": "军事标绘",
    "categoryTags": [],
    "vip": false,
    "minPlan": null,
    "pieceType": "military-gathering-place",
    "nodeKind": "militaryPlot",
    "placementMode": [
      "point"
    ],
    "thumbnailUrl": "/kits/plotting/thumbs/3d-plot-mil-assembly.webp",
    "fallbackHex": "#2b2b2d",
    "options": {
      "symbolKind": "military-gathering-place",
      "clampToGround": true,
      "solidHeight": 0,
      "fillColor": "#ef444466",
      "outlineColor": "#ef4444",
      "activeOutlineColor": "#facc15",
      "outlineWidth": 2
    }
  }
]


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
