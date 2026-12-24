# 智慧工厂的 Blender 工程与实时预览

日常演示、编辑看板和预览交互都可以直接在浏览器中完成。Blender 用来修改三维资产、校对镜头和重新烘焙。浏览器加载 GLB、烟雾纹理和看板文档，无需打开 Blender。

## 看效果

检查清晰度时，建议把浏览器里的 PNG 放到原始大小，先看双塔网格和管廊边框，再看后排球罐支架、路灯与远处山脊。

- 当前仓库保留的 13 张实时 WebGPU/WebGL2 实机截图位于 `backend‌/kits/smart-factory/v2/renders/`（早期 4K/宽屏 PNG、MP4 演示视频及中间态截图已在瘦身时移除），其中[夜景全景](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_hud.png)、[隐藏看板](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_clean.png)和[管廊特写](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_closeup_gallery.png)可直接核对。

以下时间轴记录了原 35 秒实机演示的分段检查重点（视频文件已从仓库移除，实时帧率取决于设备、浏览器和画布尺寸）。

| 片中时间 | 画面与检查重点 |
| --- | --- |
| 0–4.7 秒 | 夜景全景，检查蓝橙双塔、烟雾、厂区层次和车辆动线 |
| 4.7–10.3 秒 | 同构图切到白模，随后回到夜景推近发光管廊 |
| 10.3–16.4 秒 | 储罐区，观察球罐上方的网格和前排两只立罐的液面 |
| 16.4–25.3 秒 | 隐藏看板，从[低角度全景](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_closeup_tour_low.png)推近玻璃管廊和屋顶倒影 |
| 25.3–31.7 秒 | [货车正向入厂](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_closeup_gate.png)，车尾过闸后道闸落下，货车左转 |
| 31.7–35 秒 | 镜头回到工厂全景 |

三个工厂画板均在场景加载时播放一次门岗入厂动作（等候、抬杆、上坡、过闸、左转后停在厂内左侧）。门外看到的是带红色尾灯的货厢后门。重新加载场景会从头播放。外围道路上的车辆沿各自的路线行驶。

从项目目录可直接打开实时截图：[夜景](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_hud.png)（[WebGL2](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_hud_webgl2.png)）、[白模日景](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_day_hud.png)（[WebGL2](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_day_hud_webgl2.png)）、[纯净全景](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_clean.png)、[编辑器夜景](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_editor_dark.png)和[储罐区](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_tank_farm.png)（[WebGL2](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_tank_farm_webgl2.png)）。

在暗色全景中，点左前方一蓝一橙两个小罐中的橙罐，可进入储罐区。右侧按键从上到下切换日夜、播放巡游、回到总览和显示或隐藏看板。在储罐区，主页键返回暗色工厂。要检查反光和遮挡，先切到暗色纯净模式，再播放巡游。浏览器底部的工具栏可以切换画板和全屏。

工厂全景、低角度、管廊、屋顶、厂门分别对应 Blender 里的 `Cam_Hero`、`Cam_TourLow`、`Cam_Gallery`、`Cam_Roofs`、`Cam_Gate`。储罐区的三个镜头是 `Cam_TankFarm`、`Cam_Sphere`、`Cam_FrontRow`。工作文件默认使用主相机，按 16∶9 画幅设置。参考构图来自[工厂可视化演示](https://www.bilibili.com/video/BV1Vo8QzcEW5/)，模型、灯光和运镜在本项目中重建。看板数字为演示数据。

## 清晰度与景深

日夜全景共用一个主机位。网页坐标中的相机位置为 `[-105, 79.5, 146]`，目标为 `[0, 8, 0]`，垂直视场角为 16.05°。距相机约 194 米的厂区中心位于距离雾开始位置之前。烟囱和橙塔上方的白色蒸汽由独立粒子生成。

| 画板 | 距离雾的起止范围 | Bloom 权重与核大小 | WebGPU 锐化强度 |
| --- | --- | --- | --- |
| 暗色全景、暗色纯净 | 272–397 米 | 0.40、17 | 0.32 |
| 白模日景 | 260–500 米 | 关闭 | 0.23 |
| 储罐区详情 | 132–181 米 | 0.32、14 | 0.32 |

所有画板关闭镜头景深和独立的 Glow。数据面板的背景模糊仅覆盖两侧，半径为 1.35 像素。隐藏面板时对应的模糊蒙版也会关闭。

WebGPU 根据场景配置节点的 `casStrength`，在抗锯齿后对三维画面进行对比度自适应锐化。文字和图表单独绘制。未配置的场景默认关闭锐化。WebGL2 使用兼容的抗锯齿路径，跳过此锐化和实时屏幕空间反射。两条路径都在内嵌 GLB 纹理首次上传前生成多级纹理，并对斜视表面启用各向异性过滤，以减少巡游时细线闪烁。

## 选用源文件

从仓库根目录进入 `backend*/kits/smart-factory/v2/`。实际后端目录名末尾含 U+200C，示例命令用通配符匹配。

| 工作文件 | 适合检查的内容 |
| --- | --- |
| [factory_dark.blend](../backend%E2%80%8C/kits/smart-factory/v2/blend/factory_dark.blend) | 蓝橙发光表面、结构、管廊、玻璃、夜景灯光与门岗 |
| [factory_day.blend](../backend%E2%80%8C/kits/smart-factory/v2/blend/factory_day.blend) | 白模材质、屋面和日光阴影 |
| [tank_farm.blend](../backend%E2%80%8C/kits/smart-factory/v2/blend/tank_farm.blend) | 球罐、立罐、罐顶网格、告警标记和地面反光 |
| [gate_dark.blend](../backend%E2%80%8C/kits/smart-factory/v2/blend/gate_dark.blend)、[gate_day.blend](../backend%E2%80%8C/kits/smart-factory/v2/blend/gate_day.blend) | 道闸、坡道行驶姿态和车辆动画。24 帧/秒，第 0 至 288 帧完成一次 12 秒的入厂动作。为兼容已有绑定，片段名保留 `GateCycle`，节点 `factory-gate` 的 `animation-loop` 设为 `false` |

静态建筑在 `StaticBaked` 集合内仍可逐个选择。浏览器加载的工厂 GLB 会合并其中的网格。工厂源文件附有门岗动画、示例车辆和可点击储罐，网页中由独立节点加载这些部件。浏览器负责环路交通、粒子烟雾、管道流动、液位、告警浮动、镜头过渡及 HUD。直接在 Blender 渲染不会生成这些浏览器效果。核对最终画面请看发布页或 `renders/` 中的实机截图。

### 修改储罐时保留液位

浏览器按网格名给 `mid_sphere_2`、`front_cyl_1` 和 `front_cyl_3` 绑定液位。外壳下方的 `lining_sphere`、`lining_blue` 和 `lining_amber` 共用不透明材质 `tf_pressure_wall`，为雾效提供正确深度。在 Blender 工程中，内壁跟随外壳移动。导出网页 GLB 时要让内壁保持世界位置并与外壳同级，否则会继承透明材质，远处物体会在[球罐顶部](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_tank_closeup_sphere.png)形成灰色缺口。构建脚本会自动处理层级差异。

**手动精修前请另存工作副本。** 构建脚本从参数化部件和 Python 场景描述重新生成同名文件。手改的 .blend 不会自动回写脚本。只改门岗时可以从单独的门岗工程导出动画。工厂整场导出时需要排除已由浏览器单独加载的车辆、门岗和橙罐，避免重影。移动建筑或改变光源后，地面原来的烘焙阴影仍会保留，需要重烘焙。

## 重新生成

本次在 macOS 上使用 Blender 5.3.1、Cycles 和 Metal。以下命令从仓库根目录执行，使用已存在的 `scripts/smart_factory/raw/*.glb`。

```sh
SF_SKIP_RENDERS=1 SF_BAKE_SAMPLES=96 \
  /Applications/Blender.app/Contents/MacOS/Blender \
  --background --factory-startup --python-exit-code 1 \
  --python scripts/build-smart-factory-assets.py
```

- `SF_SKIP_RENDERS=1` 只跳过额外的 Cycles 预览图，仍会烘焙光照并生成 GLB、工作文件和清单。预览图独立使用 `SF_RENDER_SAMPLES`，默认 36。
- `SF_BAKE_SAMPLES` 默认为 64。当前日夜工厂的地面、平台和建筑主光照贴图使用 96 次采样，山体及辅助光照图使用 48 次。现有储罐区保留 64 次采样。要按这个采样数单独生成储罐区，可设置 `SF_ONLY_SCENE=tank SF_BAKE_SAMPLES=64`。
- `SF_ONLY_SCENE` 留空时完整生成。使用 `dark`、`day`、`tank`、`gate` 或 `trucks` 可做局部迭代。工厂构建会同时重建门岗和独立部件，储罐区也会重建独立部件。修改共享部件后，完整生成一次，让所有工作文件保持同步。
- 版本目录 `v2` 保留早期项目使用的上级目录资源。共用的看板图标和图表仍由上级目录提供。模板由 `backend*/api/src/template_smart_factory.rs` 生成。编译并启动更新后的 API 后，新建模板会引用 v2。现有看板保存自己的场景和 URL，后端模板更新不会重写它们。

## 核对烘焙和交互

重新生成后，以下命令会在独立的 Blender 进程里打开五份工作文件，检查贴图是否内嵌、建筑能否单独编辑、相机与网页清单是否一致，并逐帧核对车辆朝向、闸杆净空和停车位置。它不会保存或重新烘焙任何场景。

```sh
/Applications/Blender.app/Contents/MacOS/Blender \
  --background --factory-startup --python-exit-code 1 \
  --python scripts/smart_factory/check_sources.py
```

- Blender 单位为米，Z 轴朝上。导出到 glTF 和 Bevy 时坐标由 `(x, y, z)` 变成 `(x, z, -y)`。`scene_manifest.json` 保存镜头、关键节点、道路与管线坐标。相机 FOV 取垂直方向。
- UV0 保存表面纹理，UV1 保存按网格展开的光照贴图。修改共享材质时，避免让独立零件采到整栋建筑的 UV1 图集。`scripts/smart_factory/authoring.py` 将合批后的 UV 展开结果按面角还原到可编辑零件。
- `lighting.py` 在场景线性空间处理接触阴影、环境补光和局部反射。夜间 WebGPU 的[屋顶](../backend%E2%80%8C/kits/smart-factory/v2/renders/live_dark_closeup_roofs.png)、平台和钢制底座使用屏幕空间反射。道路保持较高粗糙度，避免反光噪点。烘焙的地面色光在 WebGL2 也可见。`markings.py` 按米绘制道路标线。
- 在已运行更新版 API 的开发环境下执行以下测试。端口按本地实际配置填写。浏览器测试会创建并清理临时项目。

```sh
cargo test --locked --manifest-path backend*/api/Cargo.toml template_smart_factory
cd tests/e2e
npm run typecheck
E2E_BASE_URL=http://127.0.0.1:8080 npm test -- specs/smart_factory_baked_live.spec.ts --workers=1
```

### 当前导出规格

下表按每个 GLB 文件统计，独立加载的烟雾、车辆和界面另计。重新烘焙或改变场景结构后，数字可能变化。

| 模型 | 三角面 | 节点 | 内嵌图像 | 文件大小 |
| --- | ---: | ---: | ---: | ---: |
| `factory_dark.glb` | 172,810 | 111 | 22 | 13.23 MiB |
| `factory_day.glb` | 103,674 | 64 | 9 | 11.08 MiB |
| `tank_farm.glb` | 108,822 | 34 | 9 | 9.81 MiB |
| `gate_dark.glb` | 3,172 | 18 | 1 | 0.34 MiB |
| `gate_day.glb` | 3,170 | 17 | 0 | 0.28 MiB |
