import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";

function resolveBaseUrl(): string | undefined {
  if (process.env.E2E_BASE_URL) {
    return process.env.E2E_BASE_URL;
  }
  const envFile = path.resolve(__dirname, ".runtime", "env.json");
  if (fs.existsSync(envFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(envFile, "utf8")) as { baseUrl?: string };
      if (parsed.baseUrl) {
        return parsed.baseUrl;
      }
    } catch {
      // Ignore stale or partially written runtime env file during config load.
    }
  }
  return undefined;
}

const baseArgs = [
  "--no-first-run",
  "--no-default-browser-check",
  "--use-mock-keychain",
];

const swiftShaderArgs =
  process.env.E2E_SWIFTSHADER === "1"
    ? [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-webgl",
        "--enable-unsafe-swiftshader",
      ]
    : [];

export default defineConfig({
  testDir: "./specs",
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [
    ["list"],
    ["html", { open: "never" }],
  ],
  globalSetup: "./support/globalSetup.ts",
  globalTeardown: "./support/globalTeardown.ts",
  use: {
    channel: "chrome",
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    baseURL: resolveBaseUrl(),
    launchOptions: {
      args: [...baseArgs, ...swiftShaderArgs],
    },
  },
});
