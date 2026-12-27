// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- fs.watch and SSE timers outside Effect.
/**
 * 5.3 监听 / 5.4 watch: the in-process change hub, the SSE stream per folder
 * (plus fs.watch for writes that bypass the service), and the ~/Downloads
 * watcher that records remote-browser downloads.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { FileSource, FileWatchEvent } from "@t3tools/pac-contracts";

export type ChangeListener = (dirRel: string, names: string[]) => void;

export class ChangeHub {
  private listeners = new Set<ChangeListener>();

  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `rel` is the changed entry; listeners get its folder and name. */
  changed(rel: string) {
    const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const name = rel.includes("/") ? rel.slice(rel.lastIndexOf("/") + 1) : rel;
    this.emit(dir, name === "" ? [] : [name]);
  }

  emit(dirRel: string, names: string[]) {
    for (const listener of this.listeners) {
      try {
        listener(dirRel, names);
      } catch {
        // a broken subscriber must not break writes
      }
    }
  }

  get size() {
    return this.listeners.size;
  }
}

const encoder = new TextEncoder();

/**
 * SSE stream of FileWatchEvent for one folder (`dirRel`, "" = home; "*" = any
 * change the file service makes). Debounced to one frame per 250 ms.
 */
export function watchResponse(input: {
  hub: ChangeHub;
  dirRel: string;
  dirAbs?: string;
  signal?: AbortSignal;
  heartbeatMs?: number;
}): Response {
  let cleanup: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: FileWatchEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          cleanup?.();
        }
      };
      send({ type: "hello", path: input.dirRel });
      let pending = new Set<string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const flush = () => {
        timer = undefined;
        const names = [...pending];
        pending = new Set();
        send({ type: "changed", path: input.dirRel, ...(names.length > 0 ? { names } : {}) });
      };
      const queue = (names: string[]) => {
        for (const name of names) pending.add(name);
        timer ??= setTimeout(flush, 250);
      };
      const unsubscribe = input.hub.subscribe((dir, names) => {
        if (input.dirRel === "*" || dir === input.dirRel) queue(names);
        else if (dir.startsWith(input.dirRel === "" ? "" : `${input.dirRel}/`)) {
          // A change deeper down changes a child folder's mtime / size.
          const rest = input.dirRel === "" ? dir : dir.slice(input.dirRel.length + 1);
          queue([rest.split("/")[0]!]);
        }
      });
      let watcher: NodeFS.FSWatcher | undefined;
      if (input.dirAbs) {
        try {
          watcher = NodeFS.watch(input.dirAbs, { persistent: false }, (_event, name) => {
            if (typeof name === "string" && name.startsWith(".pac-")) return;
            queue(typeof name === "string" ? [name] : []);
          });
          watcher.on("error", () => watcher?.close());
        } catch {
          watcher = undefined;
        }
      }
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          cleanup?.();
        }
      }, input.heartbeatMs ?? 25_000);
      cleanup = () => {
        unsubscribe();
        watcher?.close();
        clearInterval(heartbeat);
        if (timer) clearTimeout(timer);
        cleanup = undefined;
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      input.signal?.addEventListener("abort", () => cleanup?.(), { once: true });
    },
    cancel() {
      cleanup?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

const PARTIAL_DOWNLOAD = /\.(crdownload|part|partial|download|tmp)$|^\.com\.google\.Chrome\./i;

export interface DownloadsWatcherOptions {
  /** Absolute ~/Downloads. */
  dir: string;
  /** Home-relative path of `dir`. */
  dirRel: string;
  /** Whether a source was recorded for this path in the last few seconds (it came through the file service). */
  recentlyRecorded(rel: string): boolean;
  record(rel: string, source: FileSource): void;
  onUserDownload?(rel: string, key: string): void;
  /** Who controls the remote browser right now, when the Agent 电脑 module can tell. */
  controller?: () => "user" | "agent" | undefined;
  settleMs?: number;
}

/** Watches ~/Downloads: a finished new file gets 来源 = 远程浏览器 (你 / Agent). */
export class DownloadsWatcher {
  private watcher: NodeFS.FSWatcher | undefined;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly options: DownloadsWatcherOptions;

  constructor(options: DownloadsWatcherOptions) {
    this.options = options;
  }

  start() {
    try {
      NodeFS.mkdirSync(this.options.dir, { recursive: true });
      this.watcher = NodeFS.watch(this.options.dir, { persistent: false }, (_event, name) => {
        if (typeof name === "string") this.consider(name);
      });
      this.watcher.on("error", () => this.stop());
    } catch {
      this.watcher = undefined;
    }
  }

  stop() {
    this.watcher?.close();
    this.watcher = undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** Waits until the file stops growing, then records it. */
  consider(name: string) {
    if (PARTIAL_DOWNLOAD.test(name) || name.startsWith(".")) return;
    const existing = this.timers.get(name);
    if (existing) clearTimeout(existing);
    const abs = NodePath.join(this.options.dir, name);
    let lastSize = -1;
    const check = () => {
      let stat: NodeFS.Stats;
      try {
        stat = NodeFS.statSync(abs);
      } catch {
        this.timers.delete(name);
        return;
      }
      if (!stat.isFile()) {
        this.timers.delete(name);
        return;
      }
      if (stat.size !== lastSize) {
        lastSize = stat.size;
        this.timers.set(name, setTimeout(check, this.options.settleMs ?? 1500));
        return;
      }
      this.timers.delete(name);
      const rel = this.options.dirRel === "" ? name : `${this.options.dirRel}/${name}`;
      if (this.options.recentlyRecorded(rel)) return;
      const who = this.options.controller?.();
      this.options.record(rel, {
        kind: "browser",
        label:
          who === "agent"
            ? "远程浏览器 · Agent"
            : who === "user"
              ? "远程浏览器 · 你"
              : "远程浏览器",
        at: new Date().toISOString(),
      });
      if (who === "user")
        this.options.onUserDownload?.(rel, [stat.ino, stat.size, stat.mtimeMs].join(":"));
    };
    this.timers.set(name, setTimeout(check, 200));
  }
}
