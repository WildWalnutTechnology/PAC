// node clients/native/scripts/remote-screen-startup.mjs [desktop.trace.ndjson ...]
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import { PAC_SCREEN_STARTUP_STAGES } from "@t3tools/pac-contracts";

const name = "desktop.ipc.pac.remoteScreenStartup";
const milliseconds = (value) => Number.isSafeInteger(value) && value >= 0;

// The first builds that measured clicks stored elapsedMs but no stable open id.
// Only estimate a grouping key. All reported durations still come from the renderer event.
function legacyOpenTime(span, elapsedMs) {
  const ns = span.startTimeUnixNano;
  if (typeof ns !== "string" || !/^\d{18,19}$/u.test(ns)) return;
  return Math.round(Number(ns) / 1_000_000) - elapsedMs;
}

function distribution(samples, key) {
  const values = samples
    .map((entry) => entry.stagesMs[key])
    .filter(milliseconds)
    .sort((a, b) => a - b);
  const count = values.length;
  if (count === 0) return { count };
  const median = (values[Math.floor((count - 1) / 2)] + values[Math.floor(count / 2)]) / 2;
  return {
    count,
    median,
    max: values.at(-1),
    ...(count >= 20 ? { p95: values[Math.ceil(count * 0.95) - 1] } : {}),
  };
}

function totals(group) {
  return {
    attempts: group.length,
    failed: group.filter((entry) => entry.outcome === "failed").length,
    incomplete: group.filter((entry) => entry.outcome === "incomplete").length,
    firstFrame: distribution(group, "first-frame"),
    inputReady: distribution(group, "input-ready"),
  };
}

function screenPath(reloadCount, stages) {
  if (reloadCount > 0) return "reloaded";
  if ("fallback" in stages) return "fallback";
  if ("relay-ticket" in stages) return "relay";
  if ("ice-turn" in stages) return "turn";
  if ("ice-p2p" in stages) return "p2p";
  // Older viewers only confirmed a device channel. It could have used TURN.
  return "direct-open" in stages ? "direct" : "unknown";
}

/** Adjacent observations only. An unreported intermediate step stays inside the gap. */
function longestGap(clickToOpenMs, timeline) {
  let from = "window";
  let start = clickToOpenMs ?? 0;
  let longest = clickToOpenMs === undefined ? null : { from: "click", to: "window", ms: start };
  for (const [to, end] of timeline) {
    const ms = end - start;
    if (!longest || ms > longest.ms) longest = { from, to, ms };
    from = to;
    start = end;
  }
  return longest;
}

/** Times are cumulative. Never interpolate missing stages or mix two origins in a distribution. */
export async function summarizeStartup(lines) {
  const opens = new Map();
  const early = [];
  for await (const line of lines) {
    if (!line.includes(name)) continue;
    let span;
    try {
      span = JSON.parse(line);
    } catch {
      continue; // A rotating file may end in an incomplete line.
    }
    if (span?.name !== name) continue;
    const {
      stage,
      windowId,
      elapsedMs,
      sinceClickMs,
      clickToOpenMs,
      reloadCount = 0,
    } = span.attributes ?? {};
    if (
      !PAC_SCREEN_STARTUP_STAGES.includes(stage) ||
      !milliseconds(reloadCount) ||
      !milliseconds(windowId) ||
      !milliseconds(elapsedMs)
    )
      continue;
    const clicked = sinceClickMs !== undefined || clickToOpenMs !== undefined;
    if (
      clicked &&
      (!milliseconds(clickToOpenMs) ||
        !milliseconds(sinceClickMs) ||
        clickToOpenMs > 60_000 ||
        elapsedMs + clickToOpenMs !== sinceClickMs)
    )
      continue;
    const at = sinceClickMs ?? elapsedMs;
    if (span.attributes.openedAtMs === undefined) {
      const time = legacyOpenTime(span, elapsedMs);
      if (milliseconds(time)) early.push({ time, windowId, clickToOpenMs, stage, at });
      continue;
    }
    if (!milliseconds(span.attributes.openedAtMs)) continue;
    add(span.attributes.openedAtMs, windowId, clickToOpenMs, stage, at, false, reloadCount);
  }

  // Two separately rounded clocks may put adjacent markers a millisecond apart.
  // Sort before grouping so the order of the rotated files cannot change a session.
  const anchors = new Map();
  for (const { time, windowId, clickToOpenMs, stage, at } of early.sort(
    (a, b) => a.time - b.time,
  )) {
    const id = [windowId, clickToOpenMs].join("/");
    const last = anchors.get(id);
    const anchor = last !== undefined && time - last <= 2 ? last : time;
    anchors.set(id, anchor);
    add(anchor, windowId, clickToOpenMs, stage, at, true);
  }
  function add(openedAtMs, windowId, clickToOpenMs, stage, at, estimated, reloadCount = 0) {
    const key = [estimated, openedAtMs, windowId, clickToOpenMs].join("/");
    let entry = opens.get(key);
    if (!entry) {
      entry = {
        openedAtMs,
        ...(estimated ? { estimatedOpenTime: true } : {}),
        origin: clickToOpenMs === undefined ? "window" : "click",
        clickToOpenMs,
        loads: new Map(),
      };
      opens.set(key, entry);
    }
    const stages = entry.loads.get(reloadCount) ?? {};
    stages[stage] = Math.min(stages[stage] ?? at, at);
    entry.loads.set(reloadCount, stages);
  }

  const samples = [...opens.values()]
    .sort((a, b) => a.openedAtMs - b.openedAtMs)
    .map(({ loads, ...entry }) => {
      const documents = [...loads]
        .sort(([a], [b]) => a - b)
        .map(([reloadCount, stages]) => ({
          reloadCount,
          stagesMs: Object.fromEntries(Object.entries(stages).sort((a, b) => a[1] - b[1])),
        }));
      const timeline = documents.flatMap((page) => Object.entries(page.stagesMs));
      const { reloadCount, stagesMs } = documents.pop();
      const path = screenPath(reloadCount, stagesMs);
      const outcome =
        "failed" in stagesMs
          ? "failed"
          : "input-ready" in stagesMs
            ? "input-ready"
            : "first-frame" in stagesMs
              ? "frame"
              : "incomplete";
      return {
        ...entry,
        ...(reloadCount > 0 ? { reloadCount, interruptedLoads: documents } : {}),
        path,
        outcome,
        stagesMs,
        longestGap: longestGap(entry.clickToOpenMs, timeline),
      };
    });
  const summarize = (origin) => {
    const group = samples.filter((entry) => entry.origin === origin);
    const paths = Object.groupBy(group, (entry) => entry.path);
    const byPath = Object.fromEntries(
      Object.entries(paths).map(([path, rows]) => [path, totals(rows)]),
    );
    return { ...totals(group), byPath };
  };
  return { click: summarize("click"), window: summarize("window"), samples };
}

async function* readTraces(paths) {
  for (const path of paths) {
    const stream = NodeFS.createReadStream(path, { encoding: "utf8" });
    const lines = NodeReadline.createInterface({ input: stream, crlfDelay: Infinity });
    try {
      yield* lines;
    } finally {
      lines.close();
      stream.destroy();
    }
  }
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const directory = NodePath.join(NodeOS.homedir(), ".pac", "userdata", "logs");
    const files = await NodeFSP.readdir(directory, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const file of files) {
      if (file.isFile() && /^desktop\.trace\.ndjson(?:\.\d+)?$/u.test(file.name))
        paths.push(NodePath.join(directory, file.name));
    }
  }
  const report = await summarizeStartup(readTraces(paths));
  if (report.samples.length === 0) console.error("未找到带开窗时间的远控记录，无法计算实际等待。");
  console.log(JSON.stringify(report, null, 2));
}
