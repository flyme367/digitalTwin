# 数孪工作台

桌面浏览器工作台支持创建项目和文件夹、搜索、排序、标签、复制、移动、导出、删除和发布。新建项目可选择二维看板或三维场景模板。编辑器支持一个项目内的多个子看板。每个看板可以添加、编辑和删除二维矩形或三维方块。首次运行会创建两个示例场景、一个空白场景和一个示例文件夹。

[项目总览](../README.md)可定位各应用。进入本目录后，先按下方步骤启动服务，再按[子模块入口](#编辑器和发布页)定位需要维护的代码。

## 本地启动

先启动 Kiri，并确认 Docker 可以访问 `kiri` context。需要 Rust stable、`wasm32-unknown-unknown` 目标，以及 Node.js 20.19+ 或 22.12+。以下命令在本文档所在的 `backend‌` 目录执行。

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.129
cargo install --locked wasm-bindgen-cli --version 0.2.130 --root ../engine-rs/target/wasm-tools
docker --context kiri compose up -d --wait
npm --prefix editor ci
npm --prefix editor run build
./publish/build.sh
cargo run --locked --manifest-path api/Cargo.toml
```

- [工作台](http://127.0.0.1:8080/)由 Rust 直接提供。
- [健康检查](http://127.0.0.1:8080/api/health)同时检查 MySQL 和 Redis。
- [Compose 配置](compose.yaml)定义 MySQL **5.6.51** 和 Redis 7.4 的端口、数据卷和健康检查。默认绑定本地端口 `3307` 和 `6380`。MySQL 5.6 容器使用 `linux/amd64`，在 Apple Silicon 上由 Kiri 运行。
- API 启动时自动迁移 MySQL。MySQL 持久化项目、草稿和发布版本。素材与发布二进制保存在 `api/data/`，可用 `PROJECT_DATA_DIR` 指向持久化目录。
- 默认 HTTP 地址为 `127.0.0.1:8080`。可用 `HTTP_ADDR`、`DATABASE_URL` 和 `REDIS_URL` 覆盖默认值。修改 Compose 数据库用户、密码或端口时，同步更新 API 连接 URL。

## 建项接口

1. `GET /api/project-templates` 返回内置模板、推荐项目名称和用于预览的场景。
2. `POST /api/projects` 接收项目名称、当前文件夹和模板 ID。Rust 从内置目录读取模板，在事务中保存初始场景并返回 HTTP 201 和项目详情。
3. 工作台使用响应中的 `id` 打开 `/editor/<id>`。后续保存更新这个项目的草稿，发布时另存一份当前快照。

```sh
curl -X POST http://127.0.0.1:8080/api/projects \
  -H 'Content-Type: application/json' \
  -d '{"kind":"project","name":"园区展示","folderId":null,"templateId":"industrial-park"}'
```

MySQL 启动迁移创建 `projects` 和 `workspace_lock` 两张业务表。前者保存文件夹关系、草稿场景及发布快照，后者用于串行化项目树的写入。迁移 `0003` 为现有项目表增加可空的 `template_id`，记录创建时选用的模板。模板目录内置在 Rust 服务中。

## 子看板

在编辑器底部点击「新建子看板」添加标签。双击标签可以重命名，右键菜单和「看板操作」提供复制、删除和排序。拖动标签也可以排序，排在首位的看板作为项目首页。保存会写入所有看板。

- `GET /api/projects/<id>` 返回 `boards` 和 `draftRevision`。旧项目从已有 `scene` 读取默认看板。
- `PATCH /api/projects/<id>` 接收完整、有序的 `boards`，每个看板包含 `id`、`name` 和 `scene`。传入读取时的 `draftRevision` 作为 `expectedRevision`，旧草稿首次保存时传 `null`。版本冲突返回 HTTP 409。
- MySQL 迁移 `0004` 增加 `boards`、`draft_revision` 和 `published_boards`。项目卡片和已有 API 调用通过 `scene` 读取首页。复制和导出项目包含所有看板。
- 发布链接默认打开首页。发布多个看板时，查看器可切换看板，并用 `board` 查询参数定位到选中的已发布看板。

## 图层

图层列表从上到下显示二维看板上的叠放顺序。选中图层后可以修改属性，双击名称可以重命名。图层菜单提供置顶、置底、上移、下移、复制和删除，也可以拖动列表中的图层调整顺序。

显示和锁定状态随场景 JSON 保存，分别使用 `hidden` 和 `locked`。锁定的图层可选中以查看属性。WASM 在编辑器和发布页中只绘制可见图层，三维场景按几何深度绘制。

## 编辑器和发布页

| 路径 | 构建产物 | 用途 |
| --- | --- | --- |
| [editor/](editor/README.md) | `editor/dist/` | React、shadcn 工作台和编辑器，入口为 `/` 和 `/editor/<id>` |
| [publish/](publish/README.md) | `publish/dist/index.html` 和 `publish/dist/pkg/` | 独立 HTML、资源加载脚本、Rust WASM 渲染器，入口为 `/publish/?project=<slug>` |
| [api/](api/README.md) | Rust 可执行文件 | 项目 JSON API、只读发布快照 API 和两个静态产物的同源服务 |

编辑器底部可切换看板、调整缩放或适应窗口。「预览」从当前看板开始显示草稿，可在预览窗口切换看板。二维看板背景色随场景保存并发布。

编辑器工具栏「保存」、项目菜单「保存项目」和 `Ctrl/Cmd+S` 提交同一份草稿。上传的媒体和看板背景先写入素材 API，再随看板保存文件地址。刷新后可从后端恢复已保存的项目。

在项目卡片或编辑器中点击「发布」后，可打开或复制发布链接。后续编辑保存在草稿中，点击「更新发布」才会更新链接对应的快照。发布页通过 `GET /api/public/projects/<slug>` 读取 FlatBuffers，由 Bevy Wasm 绘制选中的看板。[保存和发布接口](api/README.md#保存与发布)

开发时保持 Rust API 运行，再执行 `npm --prefix editor run dev`。Vite 在本地将 `/api` 和 `/publish` 转发给 Rust。停止 API 后可运行 `docker --context kiri compose stop` 暂停数据库容器，数据保留在 Compose 卷中。
