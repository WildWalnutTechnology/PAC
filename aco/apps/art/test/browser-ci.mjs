// All cases register exactly once with node:test. Each opens its own browser,
// loopback port and temporary profile. Idle slots immediately take another case.
import { suite } from "node:test";
import { availableParallelism } from "node:os";

const limit = Number(process.env.PAC_ART_BROWSER_WORKERS || 3);
if (!Number.isInteger(limit) || limit < 1 || limit > 3) throw new Error("Expected 1–3 browser workers");
const concurrency = Math.min(limit, availableParallelism());
suite("PAC Art in Chromium", { concurrency }, async () => {
  await import("./browser.mjs");
});
