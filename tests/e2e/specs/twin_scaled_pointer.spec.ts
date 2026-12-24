import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { attachErrorGate, getRuntimeEnv } from "../support/oracles";

// The presentation iframe is 1920 × 1080, CSS-scaled to fit the window. A
// high-DPI browser can choose a backing size other than clientWidth × DPR.
test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });

for (const webgl of [false, true]) {
  test(`scaled twin picks the visible marker once (${webgl ? "WebGL2" : "default"})`, async ({ page }) => {
    const gate = attachErrorGate(page);
    await page.addInitScript((forceGL) => {
      if (forceGL) Object.defineProperty(navigator, "gpu", { value: undefined });
      const hits: string[] = [];
      Object.defineProperty(window, "twinHits", { value: hits });
      for (const type of ["dt:marker-clicked", "dt:object-clicked"]) {
        window.addEventListener(type, (event) => {
          const { nodeId, markerKey } = (event as CustomEvent).detail;
          hits.push(markerKey || nodeId);
        });
      }
    }, webgl);
    const base = process.env.E2E_BASE_URL || getRuntimeEnv().baseUrl;
    await page.goto(new URL("/kits/gas-station-demo/hd.html?version=2", base).href);
    const frame = page.frameLocator("iframe");
    const canvas = frame.locator("canvas.scene");
    await expect(canvas).toHaveAttribute("data-engine", webgl ? "webgl2" : /^(webgpu|webgl2)$/, {
      timeout: 35_000,
    });
    await expect(frame.locator('.status-wrap[data-state="loading"]')).toBeHidden();
    const hits = () => canvas.evaluate(() => (window as Window & { twinHits?: string[] }).twinHits);
    const click = async (x: number, y: number) => {
      const rect = await canvas.boundingBox();
      if (!rect) throw new Error("No visible presentation canvas");
      await page.mouse.click(rect.x + (x * rect.width) / 1920, rect.y + (y * rect.height) / 1080);
    };
    // Wait through the entrance and the 1.55 s camera flights before picking.
    await page.waitForTimeout(2100);
    await click(1819, 673); // 地下管网
    await page.waitForTimeout(2100);
    await click(606, 616);
    await expect.poll(hits).toEqual(["UG-01"]);
    // Resize in place while a marker panel is open. Both the camera and the
    // active view must survive the resize. Verify the actual PNG dimensions.
    await page.locator("#quality").click();
    await expect(canvas).toHaveAttribute("width", "3840");
    await expect(canvas).toHaveAttribute("height", "2160");
    const [file] = await Promise.all([page.waitForEvent("download"), page.locator("#save").click()]);
    const png = await readFile(await file.path());
    expect(png.toString("ascii", 1, 4)).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([3840, 2160]);
    // A cleared 4K WebGL drawing buffer compresses to ~165 KB.
    expect(png.byteLength).toBeGreaterThan(500_000);
    await file.delete();
    await click(1059, 550);
    await expect.poll(hits).toEqual(["UG-01", "UG-02"]);
    await page.locator("#quality").click();
    await expect(canvas).toHaveAttribute("width", "1920");
    await click(1819, 618); // 场景全览
    await page.waitForTimeout(2100);
    await click(1085, 375);
    await expect.poll(hits).toEqual(["UG-01", "UG-02", "cam01"]);
    await click(1819, 618);
    await page.waitForTimeout(2100);
    // The inlet sits inside the west plant's bounding box. Its own click must
    // win even after the projection was resized and the media panel closed.
    await click(487, 468);
    await expect.poll(hits).toEqual(["UG-01", "UG-02", "cam01", "branch"]);
    await page.waitForTimeout(2100);
    await click(1819, 561);
    await page.waitForTimeout(450);
    await click(1552, 341); // 西区近景
    await page.mouse.move(46, 64);
    await page.waitForTimeout(2100);
    expect(await hits()).toEqual(["UG-01", "UG-02", "cam01", "branch"]);
    gate.assertClean();
  });
}
