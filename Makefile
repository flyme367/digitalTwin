SHELL := /bin/sh
.DEFAULT_GOAL := help

# ------------------------------------------------------------------------------
# 路径与可配置变量（支持通过命令行覆盖，如: make dev HTTP_ADDR=127.0.0.1:8081）
# 注：后端目录名为 "backend" 后接 U+200C（零宽非连接符），使用 POSIX 八进制转义避免不可见字符丢失
# ------------------------------------------------------------------------------
BACKEND_DIR     := $(shell printf 'backend\342\200\214')
API_DIR         := $(BACKEND_DIR)/api
EDITOR_DIR      := $(BACKEND_DIR)/editor
PUBLISH_DIR     := $(BACKEND_DIR)/publish
COMPOSE_FILE    := $(BACKEND_DIR)/compose.yaml
ENGINE_DIR      := engine-rs
FRONTEND_DIR    := frontend
E2E_DIR         := tests/e2e

DOCKER_CONTEXT  ?= kiri
HTTP_ADDR       ?= 127.0.0.1:8080
RUST_LOG        ?= info
ENGINE_WEB_PORT ?= 8000
BROTLI_QUALITY  ?= 11

ENGINE_WASM_TOOLS   := $(ENGINE_DIR)/target/wasm-tools
ENGINE_WASM_BINDGEN := $(ENGINE_WASM_TOOLS)/bin/wasm-bindgen
WASM_OPT_FLAGS      := -Oz --enable-bulk-memory --enable-bulk-memory-opt --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals --enable-reference-types --enable-multivalue --enable-simd --enable-tail-call --enable-extended-const --strip-debug --strip-producers

.PHONY: help \
	setup install-tools install-watch install-deps \
	infra-up infra-stop infra-down infra-ps infra-logs \
	build build-all build-api build-api-release build-editor build-model-wasm build-map2d-gis-wasm build-publish build-publish-fast build-engine build-engine-webgl2 build-engine-no-map2d build-frontend \
	dev dev-api dev-editor dev-frontend dev-engine run run-api run-release health \
	codegen check check-api check-engine lint fmt \
	test test-api test-engine test-editor test-e2e test-e2e-smoke \
	clean clean-all

# ==============================================================================
# 帮助
# ==============================================================================
help: ## 显示命令帮助
	@printf "\n\033[1m数字孪生项目 Makefile 命令一览\033[0m\n"
	@printf "可覆盖参数: DOCKER_CONTEXT=%s  HTTP_ADDR=%s  RUST_LOG=%s  ENGINE_WEB_PORT=%s\n\n" \
		"$(DOCKER_CONTEXT)" "$(HTTP_ADDR)" "$(RUST_LOG)" "$(ENGINE_WEB_PORT)"
	@awk 'BEGIN { FS = ":.*## " } \
		/^# [一二三四五六七八九十]+、/ { printf "\n\033[1;36m%s\033[0m\n", substr($$0, 3) } \
		/^[a-zA-Z0-9_-]+:.*## / { printf "  \033[32m%-22s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@printf "\n"

# 一、环境初始化与依赖安装
setup: install-tools install-deps ## 一键初始化工具链与 npm 依赖

install-tools: ## 安装 Rust wasm32 目标与对应版本 wasm-bindgen-cli (0.2.129 / 0.2.130)
	rustup target add wasm32-unknown-unknown
	cargo install --locked wasm-bindgen-cli --version 0.2.129
	cargo install --locked wasm-bindgen-cli --version 0.2.130 --root "$(ENGINE_WASM_TOOLS)"

install-watch: ## 安装 cargo-watch（用于 Rust API 热重载）
	cargo install --locked cargo-watch

install-deps: ## 安装 editor、frontend 与 tests/e2e 的 npm 依赖
	npm --prefix "$(EDITOR_DIR)" ci
	npm --prefix "$(FRONTEND_DIR)" ci
	npm --prefix "$(E2E_DIR)" ci

# 二、基础服务（MySQL 5.6 / Redis 7.4 / RustFS）
infra-up: ## 启动 Docker Compose 基础服务并等待健康检查
	docker --context "$(DOCKER_CONTEXT)" compose -f "$(COMPOSE_FILE)" up -d --wait

infra-stop: ## 暂停基础服务容器（保留数据卷）
	docker --context "$(DOCKER_CONTEXT)" compose -f "$(COMPOSE_FILE)" stop

infra-down: ## 停止并移除基础服务容器（保留数据卷）
	docker --context "$(DOCKER_CONTEXT)" compose -f "$(COMPOSE_FILE)" down

infra-ps: ## 查看基础服务容器状态
	docker --context "$(DOCKER_CONTEXT)" compose -f "$(COMPOSE_FILE)" ps

infra-logs: ## 跟踪基础服务容器日志
	docker --context "$(DOCKER_CONTEXT)" compose -f "$(COMPOSE_FILE)" logs -f

# 三、编译构建
build: build-editor build-publish build-api ## 构建完整工作台（编辑器 + 发布页/WASM + API）

build-all: build build-engine build-frontend ## 全量构建（工作台 + 引擎 Web 示例 + 前端演示）

build-api: ## 编译后端 Axum API（debug）
	cargo build --locked --manifest-path "$(API_DIR)/Cargo.toml"

build-api-release: ## 编译后端 Axum API（release）
	cargo build --locked --release --manifest-path "$(API_DIR)/Cargo.toml"

build-editor: ## 构建正式工作台与编辑器（editor/dist）
	npm --prefix "$(EDITOR_DIR)" run build

build-model-wasm: ## 构建前端独立模型导入与优化 WASM（editor/src/vendor/wasm-model）
	cargo build --locked --manifest-path "$(ENGINE_DIR)/Cargo.toml" \
		-p digitaltwin-model-import-wasm --target wasm32-unknown-unknown --profile chart-wasm
	"$(ENGINE_WASM_BINDGEN)" --target web --out-dir "$(EDITOR_DIR)/src/vendor/wasm-model" \
		--out-name model_import_wasm --remove-name-section \
		"$(ENGINE_DIR)/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_model_import_wasm.wasm"
	@if command -v wasm-opt >/dev/null 2>&1; then \
		wasm-opt $(WASM_OPT_FLAGS) \
			-o "$(EDITOR_DIR)/src/vendor/wasm-model/model_import_wasm_bg.wasm" \
			"$(EDITOR_DIR)/src/vendor/wasm-model/model_import_wasm_bg.wasm"; \
	fi

build-map2d-gis-wasm: ## 构建前端独立无 Bevy 的 2D GIS 纯计算 Worker WASM（editor/src/vendor/wasm-map2d-gis）
	cargo build --locked --manifest-path "$(ENGINE_DIR)/Cargo.toml" \
		-p digitaltwin-map2d-gis-worker --features wasm-exports --target wasm32-unknown-unknown --profile chart-wasm
	"$(ENGINE_WASM_BINDGEN)" --target web --out-dir "$(EDITOR_DIR)/src/vendor/wasm-map2d-gis" \
		--out-name map2d_gis_worker --remove-name-section \
		"$(ENGINE_DIR)/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_map2d_gis_worker.wasm"
	@if command -v wasm-opt >/dev/null 2>&1; then \
		wasm-opt $(WASM_OPT_FLAGS) \
			-o "$(EDITOR_DIR)/src/vendor/wasm-map2d-gis/map2d_gis_worker_bg.wasm" \
			"$(EDITOR_DIR)/src/vendor/wasm-map2d-gis/map2d_gis_worker_bg.wasm"; \
	fi

build-publish: ## 构建发布页与 4 个 WASM 模块（publish/dist）
	BROTLI_QUALITY="$(BROTLI_QUALITY)" sh "$(PUBLISH_DIR)/build.sh"

build-publish-fast: ## 快速构建发布页与 WASM（适度降低 Brotli 压缩级别以提速）
	BROTLI_QUALITY=6 sh "$(PUBLISH_DIR)/build.sh"

build-engine: ## 构建 Bevy Web 示例（WebGPU WASM -> engine-rs/web/pkg）
	cargo build --locked --manifest-path "$(ENGINE_DIR)/Cargo.toml" \
		-p digitaltwin-web --target wasm32-unknown-unknown --profile chart-wasm
	"$(ENGINE_WASM_BINDGEN)" --target web --out-dir "$(ENGINE_DIR)/web/pkg" --remove-name-section \
		"$(ENGINE_DIR)/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_web.wasm"
	@if command -v wasm-opt >/dev/null 2>&1; then \
		wasm-opt $(WASM_OPT_FLAGS) \
			-o "$(ENGINE_DIR)/web/pkg/digitaltwin_web_bg.wasm" \
			"$(ENGINE_DIR)/web/pkg/digitaltwin_web_bg.wasm"; \
	fi

build-engine-webgl2: ## 构建 Bevy Web 示例（WebGL2 兼容版 -> engine-rs/web/pkg）
	cargo build --locked --manifest-path "$(ENGINE_DIR)/Cargo.toml" \
		-p digitaltwin-web --target wasm32-unknown-unknown --profile chart-wasm \
		--no-default-features --features webgl2,demo,map2d
	"$(ENGINE_WASM_BINDGEN)" --target web --out-dir "$(ENGINE_DIR)/web/pkg" --remove-name-section \
		"$(ENGINE_DIR)/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_web.wasm"
	@if command -v wasm-opt >/dev/null 2>&1; then \
		wasm-opt $(WASM_OPT_FLAGS) \
			-o "$(ENGINE_DIR)/web/pkg/digitaltwin_web_bg.wasm" \
			"$(ENGINE_DIR)/web/pkg/digitaltwin_web_bg.wasm"; \
	fi

build-engine-no-map2d: ## 构建不含 2D 地图模块的精简 Bevy WebGPU WASM（--no-default-features --features webgpu）
	cargo build --locked --manifest-path "$(ENGINE_DIR)/Cargo.toml" \
		-p digitaltwin-web --target wasm32-unknown-unknown --profile chart-wasm \
		--no-default-features --features webgpu
	"$(ENGINE_WASM_BINDGEN)" --target web --out-dir "$(ENGINE_DIR)/web/pkg" --remove-name-section \
		"$(ENGINE_DIR)/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_web.wasm"
	@if command -v wasm-opt >/dev/null 2>&1; then \
		wasm-opt $(WASM_OPT_FLAGS) \
			-o "$(ENGINE_DIR)/web/pkg/digitaltwin_web_bg.wasm" \
			"$(ENGINE_DIR)/web/pkg/digitaltwin_web_bg.wasm"; \
	fi

build-frontend: ## 构建独立前端演示（frontend/dist）
	npm --prefix "$(FRONTEND_DIR)" run build

# 四、运行与热运行
dev: infra-up ## 全栈热运行（基础服务 + API 热重载 + 编辑器 Vite HMR）
	@printf "\033[1;36m==> 启动工作台全栈开发模式（API: http://%s | 编辑器: Vite HMR）\033[0m\n" "$(HTTP_ADDR)"
	@sh -c '\
		set -e; \
		api_pid=""; \
		editor_pid=""; \
		cleanup() { \
			for p in "$$editor_pid" "$$api_pid"; do \
				if [ -n "$$p" ]; then \
					pkill -P "$$p" 2>/dev/null || true; \
					kill "$$p" 2>/dev/null || true; \
				fi; \
			done; \
			wait 2>/dev/null || true; \
		}; \
		trap cleanup INT TERM EXIT; \
		$(MAKE) --no-print-directory dev-api & \
		api_pid=$$!; \
		$(MAKE) --no-print-directory dev-editor & \
		editor_pid=$$!; \
		wait $$api_pid $$editor_pid \
	'

dev-api: ## 热运行后端 Axum API（自动使用 cargo-watch / watchexec，未安装则普通启动）
	@if command -v cargo-watch >/dev/null 2>&1; then \
		printf "\033[32m==> 使用 cargo-watch 热运行 Axum API (http://%s)\033[0m\n" "$(HTTP_ADDR)"; \
		HTTP_ADDR="$(HTTP_ADDR)" RUST_LOG="$(RUST_LOG)" \
			cargo watch --workdir "$(API_DIR)" \
			-w src -w migrations -w Cargo.toml \
			-w "../../$(ENGINE_DIR)/crates/protocol/src" \
			-w "../../$(ENGINE_DIR)/crates/scene/src" \
			-x 'run --locked'; \
	elif command -v watchexec >/dev/null 2>&1; then \
		printf "\033[32m==> 使用 watchexec 热运行 Axum API (http://%s)\033[0m\n" "$(HTTP_ADDR)"; \
		HTTP_ADDR="$(HTTP_ADDR)" RUST_LOG="$(RUST_LOG)" \
			watchexec -r -e rs,toml,sql,json \
			-w "$(API_DIR)/src" -w "$(API_DIR)/migrations" -w "$(API_DIR)/Cargo.toml" \
			-w "$(ENGINE_DIR)/crates/protocol/src" -w "$(ENGINE_DIR)/crates/scene/src" \
			-- cargo run --locked --manifest-path "$(API_DIR)/Cargo.toml"; \
	else \
		printf "\033[33m==> 提示: 未检测到 cargo-watch 或 watchexec，当前以普通模式启动 API（运行 make install-watch 可开启 Rust 热重载）\033[0m\n"; \
		HTTP_ADDR="$(HTTP_ADDR)" RUST_LOG="$(RUST_LOG)" \
			cargo run --locked --manifest-path "$(API_DIR)/Cargo.toml"; \
	fi

dev-editor: ## 热运行正式编辑器（Vite HMR，代理 /api 与 /publish 到 8080）
	npm --prefix "$(EDITOR_DIR)" run dev

dev-frontend: ## 热运行独立前端界面演示（Vite HMR）
	npm --prefix "$(FRONTEND_DIR)" run dev

dev-engine: build-engine ## 构建并启动 Bevy Web 示例静态服务（http://127.0.0.1:8000/）
	@printf "\033[32m==> Bevy Web 示例已启动: http://127.0.0.1:%s/\033[0m\n" "$(ENGINE_WEB_PORT)"
	python3 -m http.server --bind 127.0.0.1 --directory "$(ENGINE_DIR)/web" "$(ENGINE_WEB_PORT)"

run: infra-up run-api ## 启动基础服务并运行完整工作台（http://127.0.0.1:8080/）

run-api: ## 仅运行后端 Axum API（debug，不重复启动 Docker Compose）
	HTTP_ADDR="$(HTTP_ADDR)" RUST_LOG="$(RUST_LOG)" \
		cargo run --locked --manifest-path "$(API_DIR)/Cargo.toml"

run-release: infra-up ## 启动基础服务并以 release 模式运行 Axum API
	HTTP_ADDR="$(HTTP_ADDR)" RUST_LOG="$(RUST_LOG)" \
		cargo run --locked --release --manifest-path "$(API_DIR)/Cargo.toml"

health: ## 检查工作台 API / MySQL / Redis 健康状态
	@curl -fsS "http://$(HTTP_ADDR)/api/health" && printf "\n"

# 五、代码生成、检查与测试
codegen: ## 重新生成全部 11 份 FlatBuffers 协议绑定
	sh scripts/codegen-fb.sh

check: check-api check-engine lint ## 综合检查（API cargo check + 引擎风格检查 + 前端 Lint）

check-api: ## 对后端 API 执行 cargo check
	cargo check --locked --manifest-path "$(API_DIR)/Cargo.toml"

check-engine: ## 运行 Bevy 引擎风格与 Clippy 检查
	cd "$(ENGINE_DIR)" && ./scripts/check-style.sh

lint: ## 运行编辑器与前端演示的 oxlint 检查
	npm --prefix "$(EDITOR_DIR)" run lint
	npm --prefix "$(FRONTEND_DIR)" run lint

fmt: ## 格式化后端 API 与引擎 Rust 代码
	cargo fmt --manifest-path "$(API_DIR)/Cargo.toml"
	cargo fmt --manifest-path "$(ENGINE_DIR)/Cargo.toml" --all

test: test-api test-engine test-editor ## 运行全部单元测试（API + 引擎 + 编辑器）

test-api: ## 运行后端 API 测试
	cargo test --locked --manifest-path "$(API_DIR)/Cargo.toml"

test-engine: ## 运行引擎 Workspace 测试
	cargo test --locked --manifest-path "$(ENGINE_DIR)/Cargo.toml" --workspace

test-editor: ## 运行编辑器测试脚本
	npm --prefix "$(EDITOR_DIR)" test

test-e2e: ## 运行 Playwright 完整 E2E 测试
	npm --prefix "$(E2E_DIR)" run test

test-e2e-smoke: ## 运行 Playwright 冒烟测试
	npm --prefix "$(E2E_DIR)" run test:smoke

# 六、清理
clean: ## 清理前端与发布页构建产物（dist/ 与 engine-rs/web/pkg）
	rm -rf "$(EDITOR_DIR)/dist" "$(PUBLISH_DIR)/dist" "$(FRONTEND_DIR)/dist" "$(ENGINE_DIR)/web/pkg"

clean-all: clean ## 深度清理编译缓存（保留 engine-rs/target 中的 wasm-tools 与 flatbuffers-tools）
	cargo clean --manifest-path "$(API_DIR)/Cargo.toml"
	cargo clean --manifest-path "$(PUBLISH_DIR)/Cargo.toml"
	rm -rf "$(ENGINE_DIR)/target/debug" \
		"$(ENGINE_DIR)/target/release" \
		"$(ENGINE_DIR)/target/chart-wasm" \
		"$(ENGINE_DIR)/target/wasm32-unknown-unknown" \
		"$(ENGINE_DIR)/target/flycheck0"
