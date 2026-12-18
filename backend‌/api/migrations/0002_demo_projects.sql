-- Original projects available on a new local workspace.
INSERT INTO projects (id, name, kind, tags, scene, created_at, updated_at)
VALUES
  ('50a17058-5c65-49d5-a832-c3bffb7dcf31', '未来园区沙盘', 'project', '["园区","可视化"]',
    '{"camera":{"position":[11,8.5,13],"target":[0,0.7,0]},"cuboids":[
      {"name":"场地","center":[0,-0.21,0],"size":[9.5,0.42,7.5],"color":[0.12,0.25,0.37]},
      {"name":"办公塔楼 A","center":[-2.8,1.6,-1.1],"size":[1.25,3.2,1.4],"color":[0.2,0.66,0.91]},
      {"name":"办公塔楼 B","center":[-0.6,2.05,-1.6],"size":[1.32,4.1,1.35],"color":[0.3,0.53,0.97]},
      {"name":"办公塔楼 C","center":[1.6,1.25,-1.9],"size":[1.38,2.5,1.48],"color":[0.26,0.81,0.82]},
      {"name":"研发中心","center":[2.65,0.77,0.15],"size":[2.2,1.54,1.85],"color":[0.37,0.57,0.92]},
      {"name":"服务中心","center":[-2.15,0.55,1.8],"size":[2.3,1.1,1.45],"color":[0.22,0.42,0.73]},
      {"name":"中心水景","center":[0.65,0.035,1.65],"size":[2.1,0.07,2.0],"color":[0.13,0.67,0.79]},
      {"name":"绿化带","center":[3.3,0.1,2.15],"size":[1.25,0.2,1.25],"color":[0.22,0.7,0.66]},
      {"name":"塔楼屋顶","center":[-0.6,4.17,-1.6],"size":[1.03,0.14,1.04],"color":[0.62,0.77,1]},
      {"name":"园区主干道","center":[0,0.016,3.02],"size":[8.5,0.032,0.52],"color":[0.3,0.37,0.5]}
    ]}',
    CURRENT_TIMESTAMP(6) - INTERVAL 0 DAY,
    CURRENT_TIMESTAMP(6) - INTERVAL 0 DAY),
  ('a8490fb6-bfd5-441a-b83e-75bc1628d72e', '仓储调度模型', 'project', '["仓储"]',
    '{"camera":{"position":[11,8.5,12],"target":[0,0.35,0]},"cuboids":[
      {"name":"仓储地坪","center":[0,-0.22,0],"size":[9.2,0.44,7.1],"color":[0.22,0.24,0.31]},
      {"name":"货架 A1","center":[-2.9,0.65,-1.2],"size":[0.67,1.3,2.95],"color":[0.54,0.42,0.58]},
      {"name":"货架 A2","center":[-1.65,0.65,-1.2],"size":[0.67,1.3,2.95],"color":[0.54,0.42,0.58]},
      {"name":"货架 A3","center":[-0.4,0.65,-1.2],"size":[0.67,1.3,2.95],"color":[0.54,0.42,0.58]},
      {"name":"货架 B1","center":[1.1,0.65,-1.2],"size":[0.67,1.3,2.95],"color":[0.54,0.42,0.58]},
      {"name":"货架 B2","center":[2.4,0.65,-1.2],"size":[0.67,1.3,2.95],"color":[0.54,0.42,0.58]},
      {"name":"装载平台","center":[1.7,0.19,1.52],"size":[3.28,0.38,1.28],"color":[0.52,0.34,0.29]},
      {"name":"调度车","center":[-2.15,0.25,2.04],"size":[1.22,0.5,0.67],"color":[0.99,0.66,0.26]},
      {"name":"托盘货物","center":[1.15,0.65,1.48],"size":[0.81,0.55,0.74],"color":[0.94,0.55,0.22]},
      {"name":"待检区","center":[2.48,0.05,2.72],"size":[2.9,0.1,0.7],"color":[0.85,0.52,0.25]},
      {"name":"标线","center":[0,0.02,0.45],"size":[7.95,0.04,0.07],"color":[0.95,0.72,0.34]}
    ]}',
    CURRENT_TIMESTAMP(6) - INTERVAL 1 DAY,
    CURRENT_TIMESTAMP(6) - INTERVAL 1 DAY),
  ('aaffb0d8-f8fe-4a72-a4fa-ac18cf887867', '空白场景', 'project', '[]',
    '{"camera":null,"cuboids":[]}',
    CURRENT_TIMESTAMP(6) - INTERVAL 2 DAY,
    CURRENT_TIMESTAMP(6) - INTERVAL 2 DAY),
  ('08973035-b0e4-472a-a110-401001ee2993', '项目素材', 'folder', '[]',
    NULL,
    CURRENT_TIMESTAMP(6) - INTERVAL 0 DAY,
    CURRENT_TIMESTAMP(6) - INTERVAL 0 DAY);
