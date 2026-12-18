import type { FullConfig } from "@playwright/test";
import { stopHarness } from "./harness";

export default async function globalTeardown(_config: FullConfig): Promise<void> {
  await stopHarness();
}
