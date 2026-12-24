# Multi-stage production build for DigitalTwin Workbench + Realtime Hub (HTTP/WS + WebTransport QUIC)
# Build from repository root:
#   docker build -f "$(printf 'backend\342\200\214/Dockerfile')" -t digitaltwin-api:prod .

# ---------------------------------------------------------------------------
# Stage 1: WASM Builder (publish renderer + Bevy WebGPU/WebGL2)
# ---------------------------------------------------------------------------
FROM rust:1.100-bookworm AS wasm-builder
WORKDIR /src
RUN rustup target add wasm32-unknown-unknown \
    && cargo install --locked wasm-bindgen-cli --version 0.2.129 \
    && cargo install --locked wasm-bindgen-cli --version 0.2.130 --root engine-rs/target/wasm-tools
COPY . .
RUN BACKEND_DIR="$(printf 'backend\342\200\214')" \
    && cargo fetch --locked --manifest-path "$BACKEND_DIR/publish/Cargo.toml" --target wasm32-unknown-unknown \
    && cargo fetch --locked --manifest-path engine-rs/Cargo.toml --target wasm32-unknown-unknown \
    && CARGO_OFFLINE=0 SKIP_WEB_BUNDLE=1 sh "$BACKEND_DIR/publish/build.sh"

# ---------------------------------------------------------------------------
# Stage 2: Web Builder (editor dist + precompressed publish dist)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS web-builder
WORKDIR /src
COPY . .
COPY --from=wasm-builder /src/backend*/publish/dist/pkg /tmp/publish-pkg
RUN BACKEND_DIR="$(printf 'backend\342\200\214')" \
    && mkdir -p "$BACKEND_DIR/publish/dist" \
    && rm -rf "$BACKEND_DIR/publish/dist/pkg" \
    && mv /tmp/publish-pkg "$BACKEND_DIR/publish/dist/pkg" \
    && npm --prefix "$BACKEND_DIR/editor" ci \
    && npm --prefix "$BACKEND_DIR/editor" run build:charts \
    && npm --prefix "$BACKEND_DIR/editor" run build:realtime \
    && cp "$BACKEND_DIR/publish/site/index.html" "$BACKEND_DIR/publish/site/main.js" "$BACKEND_DIR/publish/site/style.css" "$BACKEND_DIR/publish/site/favicon.ico" "$BACKEND_DIR/publish/dist/" \
    && npm --prefix "$BACKEND_DIR/editor" run build \
    && node -e 'const fs=require("node:fs"),p=require("node:path"),z=require("node:zlib");const exts=new Set([".wasm",".js",".mjs",".css",".otf",".ttf",".svg",".json"]);function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())walk(f);else if(e.isFile()&&exts.has(p.extname(e.name))){const b=fs.readFileSync(f);if(b.length<512)continue;const br=z.brotliCompressSync(b,{params:{[z.constants.BROTLI_PARAM_QUALITY]:11,[z.constants.BROTLI_PARAM_SIZE_HINT]:b.length}});const gz=z.gzipSync(b,{level:9});if(br.length<b.length&&br.length<=gz.length)fs.writeFileSync(f+".br",br);if(gz.length<b.length)fs.writeFileSync(f+".gz",gz);}}}for(const dir of process.argv.slice(1)){if(fs.existsSync(dir))walk(dir);}' "$BACKEND_DIR/publish/dist" "$BACKEND_DIR/editor/dist"

# ---------------------------------------------------------------------------
# Stage 3: Rust API Release Builder (TCP 8080 HTTP/WS + UDP 4433 QUIC)
# ---------------------------------------------------------------------------
FROM rust:1.100-bookworm AS api-builder
WORKDIR /src
COPY . .
RUN BACKEND_DIR="$(printf 'backend\342\200\214')" \
    && cargo build --locked --release --manifest-path "$BACKEND_DIR/api/Cargo.toml" \
    && cp "$BACKEND_DIR/api/target/release/digitaltwin-api" /usr/local/bin/digitaltwin-api

# ---------------------------------------------------------------------------
# Stage 4: Minimal Runtime Image
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home --uid 10001 digitaltwin
WORKDIR /app
COPY --from=api-builder /usr/local/bin/digitaltwin-api /usr/local/bin/digitaltwin-api
COPY --from=web-builder /src/backend*/editor/dist /app/editor/dist
COPY --from=web-builder /src/backend*/publish/dist /app/publish/dist
COPY --from=web-builder /src/backend*/kits /app/kits
RUN mkdir -p /app/data && chown -R digitaltwin:digitaltwin /app
USER digitaltwin

ENV HTTP_ADDR=0.0.0.0:8080 \
    WT_ADDR=0.0.0.0:4433 \
    EDITOR_DIST=/app/editor/dist \
    PUBLISH_DIST=/app/publish/dist \
    KITS_DIR=/app/kits \
    PROJECT_DATA_DIR=/app/data \
    RUST_LOG=info

EXPOSE 8080/tcp
EXPOSE 4433/udp

HEALTHCHECK --interval=10s --timeout=3s --retries=6 \
    CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/digitaltwin-api"]
