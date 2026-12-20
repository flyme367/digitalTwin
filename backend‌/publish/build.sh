#!/bin/sh
set -eu

publish_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
engine_dir=$(CDPATH='' cd -- "$publish_dir/../../engine-rs" && pwd)
chart_bindgen="$engine_dir/target/wasm-tools/bin/wasm-bindgen"
wasm_opt=$(command -v wasm-opt 2>/dev/null || true)
if [ -z "$wasm_opt" ] && [ -x /opt/homebrew/bin/wasm-opt ]; then
  wasm_opt=/opt/homebrew/bin/wasm-opt
elif [ -z "$wasm_opt" ] && [ -x /usr/local/bin/wasm-opt ]; then
  wasm_opt=/usr/local/bin/wasm-opt
fi
cd "$publish_dir"

if [ "$(wasm-bindgen --version 2>/dev/null)" != 'wasm-bindgen 0.2.129' ]; then
  printf '%s\n' 'Install the matching CLI with cargo install --locked wasm-bindgen-cli --version 0.2.129' >&2
  exit 1
fi
if [ "$("$chart_bindgen" --version 2>/dev/null)" != 'wasm-bindgen 0.2.130' ]; then
  printf '%s\n' "Install the chart CLI with cargo install --locked wasm-bindgen-cli --version 0.2.130 --root $engine_dir/target/wasm-tools" >&2
  exit 1
fi

cargo build --locked --release --target wasm32-unknown-unknown --target-dir target
mkdir -p dist/pkg
rm -f dist/pkg/*.br dist/pkg/*.gz
wasm-bindgen --target web --out-dir dist/pkg --out-name twin_renderer --remove-name-section \
  target/wasm32-unknown-unknown/release/digitaltwin_publish_renderer.wasm

cargo build --offline --manifest-path "$engine_dir/Cargo.toml" --package digitaltwin-charts \
  --target wasm32-unknown-unknown --profile chart-wasm --target-dir "$engine_dir/target"
"$chart_bindgen" --target web --out-dir dist/pkg --out-name digitaltwin_charts --remove-name-section \
  "$engine_dir/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_charts.wasm"

cargo build --offline --manifest-path "$engine_dir/Cargo.toml" --package digitaltwin-web \
  --no-default-features --features webgpu,map2d \
  --target wasm32-unknown-unknown --profile chart-wasm --target-dir "$engine_dir/target"
"$chart_bindgen" --target web --out-dir dist/pkg --out-name digitaltwin_web --remove-name-section \
  "$engine_dir/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_web.wasm"

cargo build --offline --manifest-path "$engine_dir/Cargo.toml" --package digitaltwin-web \
  --no-default-features --features webgl2,map2d \
  --target wasm32-unknown-unknown --profile chart-wasm --target-dir "$engine_dir/target"
"$chart_bindgen" --target web --out-dir dist/pkg --out-name digitaltwin_web_webgl2 --remove-name-section \
  "$engine_dir/target/wasm32-unknown-unknown/chart-wasm/digitaltwin_web.wasm"

if [ -n "$wasm_opt" ]; then
  for wasm_file in dist/pkg/*_bg.wasm; do
    "$wasm_opt" -Oz --enable-bulk-memory --enable-bulk-memory-opt --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals --enable-reference-types --enable-multivalue --enable-simd --enable-tail-call --enable-extended-const --strip-debug --strip-producers -o "$wasm_file" "$wasm_file" &
  done
  wait
else
  printf '%s\n' 'Warning: wasm-opt not found; skipping Binaryen post-link size optimization' >&2
fi

rm -rf dist/assets dist/chart-assets dist/*.br dist/*.gz
npm --prefix "$publish_dir/../editor" run build:charts
cp site/index.html site/main.js site/style.css site/favicon.ico dist/

UV_THREADPOOL_SIZE=8 BROTLI_QUALITY="${BROTLI_QUALITY:-11}" node - <<'JS'
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const zlib = require("node:zlib");

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const quality = Number(process.env.BROTLI_QUALITY ?? 11);
const exts = new Set([".wasm", ".js", ".css", ".otf", ".ttf", ".svg", ".json"]);

async function collectFiles(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile() && exts.has(path.extname(entry.name))) {
      files.push(full);
    }
  }
  return files;
}

(async () => {
  const targets = await collectFiles("dist");
  await Promise.all(
    targets.map(async (file) => {
      const buf = await fs.readFile(file);
      if (buf.length < 512) return;
      const [br, gz] = await Promise.all([
        brotli(buf, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
          },
        }),
        gzip(buf, { level: 9 }),
      ]);
      const tasks = [];
      if (br.length < buf.length && br.length <= gz.length) tasks.push(fs.writeFile(`${file}.br`, br));
      if (gz.length < buf.length) tasks.push(fs.writeFile(`${file}.gz`, gz));
      await Promise.all(tasks);
    }),
  );
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
JS
