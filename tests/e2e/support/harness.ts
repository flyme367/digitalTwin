import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { startMockServer, type MockServerHandle } from "./mockServer";

export interface RuntimeEnv {
  runId: string;
  baseUrl: string;
  mockUrl: string;
  wsMockUrl: string;
  wsJsonPushUrl?: string;
  wsJsonPullUrl?: string;
  dbName: string;
  fixtureDbName: string;
  dataDir: string;
  fixturesDir: string;
  runDir: string;
  apiPid: number | null;
  external: boolean;
}

const E2E_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(E2E_ROOT, "..", "..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const RUNTIME_DIR = path.join(E2E_ROOT, ".runtime");
const ENV_FILE = path.join(RUNTIME_DIR, "env.json");

const MYSQL_CONTAINER = "digitaltwin-mysql-1";
const REDIS_CONTAINER = "digitaltwin-redis-1";
const MYSQL_ROOT_PASS = "digitaltwin-root-local";
const REDIS_E2E_DB = "15";
const APP_DB_NAME_RE = /^digitaltwin_e2e_[a-zA-Z0-9_]+$/;
const FIXTURE_DB_NAME_RE = /^digitaltwin_e2e_fixture_[a-zA-Z0-9_]+$/;

interface GlobalHarnessState {
  apiProcess: ChildProcess | null;
  mockServer: MockServerHandle | null;
  env: RuntimeEnv | null;
}

const GLOBAL_KEY = "__digitaltwin_e2e_harness__";

function getGlobalState(): GlobalHarnessState {
  const host = globalThis as Record<string, unknown>;
  if (!host[GLOBAL_KEY]) {
    host[GLOBAL_KEY] = {
      apiProcess: null,
      mockServer: null,
      env: null,
    } satisfies GlobalHarnessState;
  }
  return host[GLOBAL_KEY] as GlobalHarnessState;
}

function execDocker(args: string[], errorHint: string): string {
  try {
    return execFileSync("docker", ["--context", "kiri", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const detail =
      err && typeof err === "object" && "stderr" in err
        ? String((err as { stderr?: unknown }).stderr || "")
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(
      `${errorHint}\nCommand: docker --context kiri ${args.join(" ")}\nDetail: ${detail.trim()}`,
    );
  }
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to allocate ephemeral port")));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function allocateFreeUdpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    socket.unref();
    socket.once("error", (err) => {
      socket.close();
      reject(err);
    });
    socket.bind(0, "127.0.0.1", () => {
      const { port } = socket.address();
      socket.close(() => {
        resolve(port);
      });
    });
  });
}

function ensureBuildArtifacts(): void {
  const forceBuild = process.env.E2E_BUILD === "1";
  const skipBuild = process.env.E2E_SKIP_BUILD === "1";

  const apiBin = path.join(BACKEND_DIR, "api", "target", "debug", "digitaltwin-api");
  const editorDir = path.join(BACKEND_DIR, "editor");
  const editorDist = path.join(editorDir, "dist", "index.html");
  const publishDist = path.join(BACKEND_DIR, "publish", "dist", "index.html");
  const publishCharts = path.join(BACKEND_DIR, "publish", "dist", "charts.js");

  const missingEditor = !fs.existsSync(editorDist);
  const missingApi = !fs.existsSync(apiBin);
  const missingPublish = !fs.existsSync(publishDist) || !fs.existsSync(publishCharts);

  if (skipBuild && !forceBuild) {
    if (missingApi || missingEditor || missingPublish) {
      throw new Error(
        `E2E_SKIP_BUILD=1 set, but build artifacts are missing:\n` +
          `- digitaltwin-api (${apiBin}): ${!missingApi}\n` +
          `- editor/dist/index.html (${editorDist}): ${!missingEditor}\n` +
          `- publish/dist (${publishDist}): ${!missingPublish}`,
      );
    }
    return;
  }

  if (forceBuild || missingEditor) {
    execFileSync("npm", ["--prefix", editorDir, "run", "build"], {
      stdio: "inherit",
      env: process.env,
    });
  }

  if (forceBuild || missingPublish) {
    const publishBuildScript = path.join(BACKEND_DIR, "publish", "build.sh");
    if (fs.existsSync(publishBuildScript)) {
      execFileSync("bash", [publishBuildScript], {
        stdio: "inherit",
        env: process.env,
      });
    } else {
      execFileSync("npm", ["--prefix", editorDir, "run", "build:charts"], {
        stdio: "inherit",
        env: process.env,
      });
    }
  }

  if (forceBuild || missingApi) {
    const manifestPath = path.join(BACKEND_DIR, "api", "Cargo.toml");
    execFileSync("cargo", ["build", "--manifest-path", manifestPath], {
      stdio: "inherit",
      env: process.env,
    });
  }
}

async function pollHealth(baseUrl: string, apiProcess?: ChildProcess, logFile?: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError = "not attempted";

  while (Date.now() < deadline) {
    if (apiProcess && apiProcess.exitCode !== null) {
      const logTail =
        logFile && fs.existsSync(logFile)
          ? fs.readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n")
          : "(no api log)";
      throw new Error(
        `digitaltwin-api exited early with code ${apiProcess.exitCode} before becoming healthy.\n${logTail}`,
      );
    }

    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) {
        const healthText = await res.text();
        if (/"mysql"\s*:\s*true/.test(healthText) && /"redis"\s*:\s*true/.test(healthText)) {
          return;
        }
        lastError = `health returned 200 with unexpected body: ${healthText.slice(0, 200)}`;
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  const logTail =
    logFile && fs.existsSync(logFile)
      ? fs.readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n")
      : "";
  throw new Error(
    `Timed out waiting for ${baseUrl}/api/health == 200 ({mysql:true, redis:true}). Last error: ${lastError}\n${logTail}`,
  );
}

function sanitizeRunId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_]/g, "_");
}

function writeRuntimeEnv(env: RuntimeEnv): void {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(ENV_FILE, JSON.stringify(env, null, 2), "utf8");
  process.env.E2E_BASE_URL = env.baseUrl;
  process.env.E2E_MOCK_URL = env.mockUrl;
  process.env.E2E_WS_MOCK_URL = env.wsMockUrl;
  process.env.E2E_WS_JSON_PUSH_URL = env.wsJsonPushUrl ?? "";
  process.env.E2E_WS_JSON_PULL_URL = env.wsJsonPullUrl ?? "";
  process.env.E2E_DB_NAME = env.dbName;
  process.env.E2E_FIXTURE_DB_NAME = env.fixtureDbName;
  process.env.E2E_FIXTURES_DIR = env.fixturesDir;
}

export function readRuntimeEnv(): RuntimeEnv {
  if (fs.existsSync(ENV_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(ENV_FILE, "utf8")) as RuntimeEnv;
    return parsed;
  }
  if (process.env.E2E_BASE_URL) {
    return {
      runId: "external",
      baseUrl: process.env.E2E_BASE_URL,
      mockUrl: process.env.E2E_MOCK_URL ?? "",
      wsMockUrl: process.env.E2E_WS_MOCK_URL ?? "",
      wsJsonPushUrl: process.env.E2E_WS_JSON_PUSH_URL ?? "",
      wsJsonPullUrl: process.env.E2E_WS_JSON_PULL_URL ?? "",
      dbName: process.env.E2E_DB_NAME ?? "",
      fixtureDbName: process.env.E2E_FIXTURE_DB_NAME ?? "",
      dataDir: "",
      fixturesDir: process.env.E2E_FIXTURES_DIR ?? "",
      runDir: "",
      apiPid: null,
      external: true,
    };
  }
  throw new Error(
    `E2E runtime environment not found at ${ENV_FILE} and E2E_BASE_URL is not set.`,
  );
}

function createAndSeedFixtureMysqlDb(fixtureDbName: string): void {
  if (!FIXTURE_DB_NAME_RE.test(fixtureDbName)) {
    throw new Error(`Invalid fixture database name: ${fixtureDbName}`);
  }
  const sql = [
    `CREATE DATABASE \`${fixtureDbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    `GRANT ALL PRIVILEGES ON \`${fixtureDbName}\`.* TO 'digitaltwin'@'%' IDENTIFIED BY 'digitaltwin-local';`,
    `GRANT ALL PRIVILEGES ON \`${fixtureDbName}\`.* TO 'digitaltwin'@'localhost' IDENTIFIED BY 'digitaltwin-local';`,
    `GRANT ALL PRIVILEGES ON \`${fixtureDbName}\`.* TO 'root'@'%';`,
    `GRANT ALL PRIVILEGES ON \`${fixtureDbName}\`.* TO 'root'@'localhost';`,
    "FLUSH PRIVILEGES;",
    `USE \`${fixtureDbName}\`;`,
    "CREATE TABLE sales_records (",
    "  id INT AUTO_INCREMENT PRIMARY KEY,",
    "  region VARCHAR(64) NOT NULL,",
    "  category VARCHAR(64) NOT NULL,",
    "  amount DECIMAL(12, 2) NOT NULL,",
    "  orders INT NOT NULL,",
    "  recorded_date DATE NOT NULL",
    ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
    "INSERT INTO sales_records (region, category, amount, orders, recorded_date) VALUES",
    "  ('华东', '服务器', 420.50, 18, '2026-11-01'),",
    "  ('华东', '存储设备', 310.00, 12, '2026-11-02'),",
    "  ('华南', '服务器', 290.75, 14, '2026-11-03'),",
    "  ('华北', '网络设备', 360.00, 21, '2026-11-04'),",
    "  ('西南', '安全网关', 185.25, 9, '2026-11-05'),",
    "  ('华中', '边缘节点', 245.00, 11, '2026-11-06');",
    "CREATE TABLE device_metrics (",
    "  id INT AUTO_INCREMENT PRIMARY KEY,",
    "  device_code VARCHAR(64) NOT NULL,",
    "  zone VARCHAR(64) NOT NULL,",
    "  temperature DOUBLE NOT NULL,",
    "  status VARCHAR(32) NOT NULL,",
    "  online TINYINT(1) NOT NULL",
    ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
    "INSERT INTO device_metrics (device_code, zone, temperature, status, online) VALUES",
    "  ('DEV-001', 'A区机房', 23.4, 'normal', 1),",
    "  ('DEV-002', 'A区机房', 27.8, 'warning', 1),",
    "  ('DEV-003', 'B区配电', 31.2, 'alarm', 1),",
    "  ('DEV-004', 'C区冷却', 19.6, 'normal', 0);",
    "CREATE TABLE empty_log (",
    "  id INT AUTO_INCREMENT PRIMARY KEY,",
    "  level VARCHAR(32) NOT NULL,",
    "  message VARCHAR(255) NOT NULL,",
    "  created_at DATETIME NULL",
    ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
    "CREATE OR REPLACE VIEW v_sales_summary AS",
    "  SELECT",
    "    region,",
    "    COUNT(*) AS record_count,",
    "    SUM(amount) AS total_amount,",
    "    SUM(orders) AS total_orders",
    "  FROM sales_records",
    "  GROUP BY region;",
  ].join("\n");

  execDocker(
    [
      "exec",
      MYSQL_CONTAINER,
      "mysql",
      "--default-character-set=utf8mb4",
      "-uroot",
      `-p${MYSQL_ROOT_PASS}`,
      "-e",
      sql,
    ],
    `Unable to create and seed isolated E2E MySQL fixture database '${fixtureDbName}'. Ensure Docker context 'kiri' and container '${MYSQL_CONTAINER}' are running.`,
  );
}

export async function startHarness(): Promise<RuntimeEnv> {
  const state = getGlobalState();
  const mockServer = await startMockServer();
  state.mockServer = mockServer;

  const preProvidedBaseUrl = process.env.E2E_BASE_URL?.trim();
  if (preProvidedBaseUrl) {
    const baseUrl = preProvidedBaseUrl.replace(/\/+$/, "");
    await pollHealth(baseUrl);
    const env: RuntimeEnv = {
      runId: "external",
      baseUrl,
      mockUrl: mockServer.mockUrl,
      wsMockUrl: mockServer.wsMockUrl,
      wsJsonPushUrl: mockServer.wsJsonPushUrl,
      wsJsonPullUrl: mockServer.wsJsonPullUrl,
      dbName: "",
      fixtureDbName: "",
      dataDir: "",
      fixturesDir: "",
      runDir: "",
      apiPid: null,
      external: true,
    };
    state.env = env;
    writeRuntimeEnv(env);
    return env;
  }

  ensureBuildArtifacts();

  const runId = sanitizeRunId(`${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const dbName = `digitaltwin_e2e_${runId}`;
  const fixtureDbName = `digitaltwin_e2e_fixture_${runId}`;
  const runDir = path.join(RUNTIME_DIR, runId);
  const dataDir = path.join(runDir, "data");
  const fixturesDir = path.join(runDir, "fixtures");
  const apiLogPath = path.join(runDir, "api.log");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });

  execDocker(
    [
      "exec",
      MYSQL_CONTAINER,
      "mysql",
      "-uroot",
      `-p${MYSQL_ROOT_PASS}`,
      "-e",
      `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    ],
    `Unable to create isolated E2E MySQL database '${dbName}'. Ensure Docker context 'kiri' and container '${MYSQL_CONTAINER}' are running.`,
  );

  createAndSeedFixtureMysqlDb(fixtureDbName);

  execDocker(
    ["exec", REDIS_CONTAINER, "redis-cli", "-n", REDIS_E2E_DB, "FLUSHDB"],
    `Unable to flush isolated Redis DB ${REDIS_E2E_DB} on container '${REDIS_CONTAINER}'.`,
  );

  const port = await allocateFreePort();
  const wtDisabled =
    process.env.WT_DISABLED === "1" || process.env.WT_DISABLED?.toLowerCase() === "true";
  const wtAddr =
    process.env.WT_ADDR?.trim() ||
    (wtDisabled ? undefined : `127.0.0.1:${await allocateFreeUdpPort()}`);
  const baseUrl = `http://127.0.0.1:${port}`;
  const apiBin = path.join(BACKEND_DIR, "api", "target", "debug", "digitaltwin-api");
  const editorDist = path.join(BACKEND_DIR, "editor", "dist");
  const publishDist = path.join(BACKEND_DIR, "publish", "dist");

  const logFd = fs.openSync(apiLogPath, "a");
  const apiProcess = spawn(apiBin, [], {
    cwd: path.join(BACKEND_DIR, "api"),
    stdio: ["ignore", logFd, logFd],
    env: {
      ...process.env,
      HTTP_ADDR: `127.0.0.1:${port}`,
      ...(wtAddr ? { WT_ADDR: wtAddr } : {}),
      DATABASE_URL: `mysql://root:${MYSQL_ROOT_PASS}@127.0.0.1:3307/${dbName}?ssl-mode=DISABLED`,
      REDIS_URL: `redis://127.0.0.1:6380/${REDIS_E2E_DB}`,
      EDITOR_DIST: editorDist,
      PUBLISH_DIST: publishDist,
      PROJECT_DATA_DIR: dataDir,
      DATA_PROXY_ALLOWLIST: "127.0.0.1,localhost",
      RUST_LOG: process.env.RUST_LOG ?? "info",
    },
  });
  fs.closeSync(logFd);

  state.apiProcess = apiProcess;

  try {
    await pollHealth(baseUrl, apiProcess, apiLogPath);
  } catch (err) {
    await stopHarness();
    throw err;
  }

  const env: RuntimeEnv = {
    runId,
    baseUrl,
    mockUrl: mockServer.mockUrl,
    wsMockUrl: mockServer.wsMockUrl,
    wsJsonPushUrl: mockServer.wsJsonPushUrl,
    wsJsonPullUrl: mockServer.wsJsonPullUrl,
    dbName,
    fixtureDbName,
    dataDir,
    fixturesDir,
    runDir,
    apiPid: apiProcess.pid ?? null,
    external: false,
  };
  state.env = env;
  writeRuntimeEnv(env);
  return env;
}

async function terminateProcess(proc: ChildProcess | null, pid: number | null): Promise<void> {
  const targetPid = proc?.pid ?? pid;
  if (!targetPid) {
    return;
  }

  const isExited = () => proc && proc.exitCode !== null;
  if (isExited()) {
    return;
  }

  try {
    process.kill(targetPid, "SIGTERM");
  } catch {
    return;
  }

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (isExited()) {
      return;
    }
    try {
      process.kill(targetPid, 0);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  try {
    process.kill(targetPid, "SIGKILL");
  } catch {
    // ignore already exited
  }
}

export async function stopHarness(): Promise<void> {
  const state = getGlobalState();
  let env = state.env;
  if (!env && fs.existsSync(ENV_FILE)) {
    try {
      env = JSON.parse(fs.readFileSync(ENV_FILE, "utf8")) as RuntimeEnv;
    } catch {
      env = null;
    }
  }

  if (state.mockServer) {
    try {
      await state.mockServer.stop();
    } finally {
      state.mockServer = null;
    }
  }

  if (!env?.external) {
    await terminateProcess(state.apiProcess, env?.apiPid ?? null);
    state.apiProcess = null;

    if (env?.dbName && APP_DB_NAME_RE.test(env.dbName)) {
      try {
        execDocker(
          [
            "exec",
            MYSQL_CONTAINER,
            "mysql",
            "-uroot",
            `-p${MYSQL_ROOT_PASS}`,
            "-e",
            `DROP DATABASE IF EXISTS \`${env.dbName}\`;`,
          ],
          `Failed to drop E2E database ${env.dbName}`,
        );
      } catch (err) {
        console.warn("[e2e teardown]", err instanceof Error ? err.message : String(err));
      }
    }

    if (env?.fixtureDbName && FIXTURE_DB_NAME_RE.test(env.fixtureDbName)) {
      try {
        execDocker(
          [
            "exec",
            MYSQL_CONTAINER,
            "mysql",
            "-uroot",
            `-p${MYSQL_ROOT_PASS}`,
            "-e",
            `DROP DATABASE IF EXISTS \`${env.fixtureDbName}\`;`,
          ],
          `Failed to drop E2E fixture database ${env.fixtureDbName}`,
        );
      } catch (err) {
        console.warn("[e2e teardown]", err instanceof Error ? err.message : String(err));
      }
    }

    try {
      execDocker(
        ["exec", REDIS_CONTAINER, "redis-cli", "-n", REDIS_E2E_DB, "FLUSHDB"],
        `Failed to flush Redis DB ${REDIS_E2E_DB}`,
      );
    } catch (err) {
      console.warn("[e2e teardown]", err instanceof Error ? err.message : String(err));
    }

    if (env?.runDir && fs.existsSync(env.runDir)) {
      fs.rmSync(env.runDir, { recursive: true, force: true });
    }
  }

  if (fs.existsSync(ENV_FILE)) {
    fs.rmSync(ENV_FILE, { force: true });
  }
  state.env = null;
}
