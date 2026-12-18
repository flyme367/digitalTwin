import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2eDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(e2eDir, "..", "..");
const flatcPath = path.join(repoRoot, "engine-rs", "target", "flatbuffers-tools", "flatc");
const outRoot = path.join(e2eDir, "support", "generated");

if (!fs.existsSync(flatcPath)) {
  throw new Error(`flatc compiler not found at ${flatcPath}`);
}

const version = execFileSync(flatcPath, ["--version"], { encoding: "utf8" }).trim();
console.log(`Using ${version}`);

const schemas = [
  {
    name: "canvas-document",
    schema: path.join(repoRoot, "engine-rs", "crates", "protocol", "schema", "canvas_document.fbs"),
  },
  {
    name: "canvas-event",
    schema: path.join(repoRoot, "engine-rs", "crates", "protocol", "schema", "canvas_event.fbs"),
  },
  {
    name: "data-feed",
    schema: path.join(repoRoot, "engine-rs", "crates", "protocol", "schema", "data_feed.fbs"),
  },
  {
    name: "scene-snapshot",
    schema: path.join(repoRoot, "engine-rs", "crates", "protocol", "schema", "scene_snapshot.fbs"),
  },
  {
    name: "kit",
    schema: path.join(repoRoot, "engine-rs", "crates", "kits", "schema", "kit.fbs"),
  },
  {
    name: "chart",
    schema: path.join(repoRoot, "engine-rs", "crates", "charts", "schema", "chart.fbs"),
  },
  {
    name: "control",
    schema: path.join(repoRoot, "engine-rs", "crates", "controls", "schema", "control.fbs"),
  },
  {
    name: "media",
    schema: path.join(repoRoot, "engine-rs", "crates", "media", "schema", "media.fbs"),
  },
  {
    name: "published-project",
    schema: path.join(repoRoot, "backend\u200c", "publish", "schema", "published_project.fbs"),
  },
  {
    name: "project-catalog",
    schema: path.join(repoRoot, "backend\u200c", "publish", "schema", "project_catalog.fbs"),
  },
  {
    name: "workspace-scene",
    schema: path.join(repoRoot, "backend\u200c", "publish", "schema", "workspace_scene.fbs"),
  },
  {
    name: "e2e-mock",
    schema: path.join(e2eDir, "support", "schema", "e2e_mock.fbs"),
  },
];

fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(outRoot, { recursive: true });

function prependTsNoCheck(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      prependTsNoCheck(full);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      const content = fs.readFileSync(full, "utf8");
      if (!content.startsWith("// @ts-nocheck")) {
        fs.writeFileSync(full, `// @ts-nocheck\n${content}`, "utf8");
      }
    }
  }
}

for (const item of schemas) {
  if (!fs.existsSync(item.schema)) {
    throw new Error(`Missing .fbs schema: ${item.schema}`);
  }
  const targetDir = path.join(outRoot, item.name);
  fs.mkdirSync(targetDir, { recursive: true });
  execFileSync(
    flatcPath,
    ["--ts", "--gen-object-api", "-o", targetDir, item.schema],
    { cwd: e2eDir, stdio: "inherit" },
  );
  prependTsNoCheck(targetDir);
}

console.log(`Generated FlatBuffers TypeScript bindings in ${outRoot}`);
