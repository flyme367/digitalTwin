import { expect, test } from "@playwright/test";
import { decodeDataFeedFb } from "../support/flatbuffersWire";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createAndOpenProject,
  getRuntimeEnv,
  openChartCatalog,
  selectChartCategory,
} from "../support/oracles";

test.describe("E2E Harness Smoke", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("isolated API health and mock server endpoints respond", async ({ request }) => {
    const env = getRuntimeEnv();

    const healthRes = await request.get(`${env.baseUrl}/api/health`);
    expect(healthRes.status()).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).toMatch(/"mysql"\s*:\s*true/);
    expect(healthText).toMatch(/"redis"\s*:\s*true/);

    const salesRes = await request.get(`${env.mockUrl}/api/mock/sales?region=华东`);
    expect(salesRes.status()).toBe(200);
    const salesEnv = decodeDataFeedFb(await salesRes.body());
    expect(salesEnv.kind).toBe("proxyResponse");
    const salesProxy = salesEnv.proxyResponse;
    expect(salesProxy).toBeDefined();
    expect(salesProxy!.parsedTable?.rows.length).toBeGreaterThan(0);
    const salesBody = salesProxy!.bodyValue as {
      code: number;
      meta: { region: string };
      records: unknown[];
      summary: unknown[];
    };
    expect(salesBody.code).toBe(0);
    expect(salesBody.meta.region).toBe("华东");
    expect(salesBody.records.length).toBeGreaterThan(0);
    expect(salesBody.summary.length).toBeGreaterThan(0);

    const tickRes1 = await request.get(`${env.mockUrl}/api/mock/tick`);
    expect(tickRes1.status()).toBe(200);
    const tickEnv1 = decodeDataFeedFb(await tickRes1.body());
    expect(tickEnv1.kind).toBe("proxyResponse");
    const tick1 = (tickEnv1.proxyResponse?.bodyValue as { tick?: number } | null)?.tick ?? 0;

    const tickRes2 = await request.get(`${env.mockUrl}/api/mock/tick`);
    expect(tickRes2.status()).toBe(200);
    const tickEnv2 = decodeDataFeedFb(await tickRes2.body());
    expect(tickEnv2.kind).toBe("proxyResponse");
    const tick2 = (tickEnv2.proxyResponse?.bodyValue as { tick?: number } | null)?.tick ?? 0;
    expect(tick2).toBe(tick1 + 1);
  });

  test("workspace loads, creates project via UI, boots Bevy canvas, and adds a chart", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await createAndOpenProject(page, request, "e2e-smoke", {
        trackIds: createdIds,
      });
      expect(project.id).toBeTruthy();

      const canvasMetrics = await assertCanvasNonBlank(page);
      expect(canvasMetrics.width).toBeGreaterThan(200);
      expect(canvasMetrics.height).toBeGreaterThan(200);

      const beforePng = await captureCanvasPng(page);
      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
