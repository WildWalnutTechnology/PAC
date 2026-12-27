import { PAC_SCREEN_IMAGE, PAC_SCREEN_LIMITS } from "@t3tools/pac-contracts";

import type { PacLinkedDevice } from "@t3tools/pac-contracts";

/** The paste shortcut of the controlled system: ⌘V on a Mac, Ctrl+V elsewhere. */
export function isPasteShortcut(
  event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey">,
  os: PacLinkedDevice["os"],
): boolean {
  if (event.code !== "KeyV" || event.altKey) return false;
  return os === "darwin" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export type ClipboardProblem = "read" | "write" | "too-large" | "image-too-large" | "timeout";

export interface ClipboardIo {
  readonly read: () => Promise<string>;
  readonly write: (text: string) => Promise<void>;
  /** Sends the text to the device; false when the session cannot take it now. */
  readonly send: (text: string) => boolean;
  /** The PNG on this computer's clipboard, or null. Only asked for when there is no text. */
  readonly readImage?: () => Promise<Uint8Array | null>;
  readonly writeImage?: (png: Uint8Array<ArrayBuffer>) => Promise<void>;
  /** Resolves once the device has the image on its clipboard; false when it could not take it. */
  readonly sendImage?: (png: Uint8Array) => Promise<boolean>;
  /** Each permanent problem is reported once per session; `timeout` is reported whenever a read expires. */
  readonly problem: (problem: ClipboardProblem) => void;
}

export interface ClipboardPushOptions {
  /** Aborting invalidates an in-flight read so a late resolution never sends stale clipboard text. */
  readonly signal?: AbortSignal;
  /** Maximum wait before invalidating the read and reporting a timeout. */
  readonly timeoutMs?: number;
}

export type ClipboardFingerprint = Pick<File, "name" | "size" | "lastModified">;
const filesKey = (files: readonly ClipboardFingerprint[]) =>
  files.map((file) => `${file.name}\0${file.size}\0${file.lastModified}`).join("\0\0");

/** How long a `paste` event may take to follow its key press or the desktop App's answer. */
const PASTE_EVENT_MS = 150;

export interface PastedFiles {
  readonly files: readonly File[];
  readonly folders: number;
  readonly entries: readonly FileSystemEntry[];
}

/**
 * The files on this computer's clipboard, right after its paste shortcut. Only a `paste` event
 * hands them to a page: the desktop App triggers one, a browser sends it with the shortcut.
 */
export async function readPastedFiles(
  request?: () => Promise<boolean>,
): Promise<PastedFiles | null> {
  const listeners = new AbortController();
  const event = new Promise<PastedFiles | null>((resolve) => {
    window.addEventListener(
      "paste",
      (paste) => {
        paste.preventDefault();
        paste.stopImmediatePropagation();
        const items = Array.from(paste.clipboardData?.items ?? []).filter(
          (item) => item.kind === "file",
        );
        // Capture entries synchronously while the browser still grants access to the paste.
        const entries = items.map((item) => item.webkitGetAsEntry?.() ?? null);
        const files = items.flatMap((item, i) =>
          entries[i]?.isDirectory ? [] : (item.getAsFile() ?? []),
        );
        // A copied picture arrives as a file made up just now; the image clipboard handles it.
        const picture =
          files.length === 1 &&
          files[0]!.name === "image.png" &&
          Math.abs(Date.now() - files[0]!.lastModified) < 5_000;
        // macOS leaves folders out, so a paste the desktop App asked for can come with nothing.
        const folders = items.length - files.length;
        if ((picture && !folders) || (items.length === 0 && !request)) resolve(null);
        else
          resolve({
            files,
            entries: entries.every((item) => item !== null) ? entries : [],
            folders: files.length === 0 ? Math.max(1, folders) : folders,
          });
      },
      { capture: true, signal: listeners.signal },
    );
  });
  const timeout = (ms: number) =>
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));
  try {
    if (request && !(await request().catch(() => false))) return null;
    return await Promise.race([event, timeout(PASTE_EVENT_MS)]);
  } finally {
    listeners.abort();
  }
}

/**
 * Text clipboard sync of one session (proposal 4.5). The text last sent or received is not sent
 * again, so a copy on the device does not bounce back to it.
 */
export function createClipboardSync(io: ClipboardIo) {
  let last: string | null = null;
  let lastImage: string | null = null;
  let lastFiles: string | null = null;
  let epoch = 0;
  const reported = new Set<ClipboardProblem>();
  const report = (problem: ClipboardProblem) => {
    if (problem !== "timeout") {
      if (reported.has(problem)) return;
      reported.add(problem);
    }
    io.problem(problem);
  };
  const fingerprint = async (png: Uint8Array) => {
    const hash = await crypto.subtle.digest("SHA-256", Uint8Array.from(png));
    return Array.from(new Uint8Array(hash).subarray(0, 16)).join();
  };
  const pushImage = async (current: () => boolean): Promise<boolean> => {
    if (!io.readImage || !io.sendImage) return true;
    let png: Uint8Array | null;
    try {
      png = await io.readImage();
    } catch {
      return true; // Text was readable, so this is no permission problem worth a notice.
    }
    if (!png || !current()) return current();
    if (png.byteLength > PAC_SCREEN_IMAGE.total) {
      report("image-too-large");
      return true;
    }
    const id = await fingerprint(png);
    if (id === lastImage || !current()) return current();
    if (await io.sendImage(png)) {
      last = null;
      lastImage = id;
      lastFiles = null;
    }
    return true;
  };
  return {
    /** Invalidates any in-flight clipboard read so a late reply cannot send a stale frame. */
    cancel() {
      epoch += 1;
    },
    /** Sends this computer's clipboard text to the device when it changed; false if aborted/timed out. */
    async push(options?: ClipboardPushOptions): Promise<boolean> {
      const signal = options?.signal;
      if (signal?.aborted) return false;
      const myEpoch = ++epoch;
      let stale = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const readPromise = io.read();
      const outcome = await new Promise<
        | { readonly kind: "ok"; readonly text: string }
        | { readonly kind: "error" }
        | { readonly kind: "aborted" }
        | { readonly kind: "timeout" }
      >((resolve) => {
        let done = false;
        const finish = (
          result:
            | { readonly kind: "ok"; readonly text: string }
            | { readonly kind: "error" }
            | { readonly kind: "aborted" }
            | { readonly kind: "timeout" },
        ) => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(result);
        };
        const onAbort = () => {
          stale = true;
          finish({ kind: "aborted" });
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        if (options?.timeoutMs !== undefined && options.timeoutMs >= 0) {
          timer = setTimeout(() => {
            stale = true;
            finish({ kind: "timeout" });
          }, options.timeoutMs);
        }
        void readPromise.then(
          (text) => finish({ kind: "ok", text }),
          () => finish({ kind: "error" }),
        );
      });

      if (outcome.kind === "timeout") {
        report("timeout");
        return false;
      }
      if (outcome.kind === "aborted" || stale || myEpoch !== epoch || signal?.aborted) {
        return false;
      }
      if (outcome.kind === "error") {
        report("read");
        return false;
      }
      const { text } = outcome;
      if (text === "") return pushImage(() => myEpoch === epoch && !signal?.aborted);
      if (text === last) return true;
      if (new TextEncoder().encode(text).byteLength > PAC_SCREEN_LIMITS.clipboard) {
        report("too-large");
        return true;
      }
      if (io.send(text)) {
        last = text;
        lastImage = null;
        lastFiles = null;
      }
      return true;
    },
    /** Whether the device's clipboard already holds these files. */
    holds: (files: readonly ClipboardFingerprint[]) => lastFiles === filesKey(files),
    /**
     * Files are on the clipboard of the device now, or files from it on this one. Copied files
     * also offer their names as text, which must not replace them on the device.
     */
    async holdFiles(files: readonly ClipboardFingerprint[] | null) {
      lastImage = null;
      lastFiles = files && filesKey(files);
      last = await io.read().catch(() => null);
    },
    /** Something else was copied on the device. */
    forgetFiles() {
      lastFiles = null;
    },
    /** Writes the device's clipboard text here. */
    async receive(text: string): Promise<void> {
      last = text;
      lastImage = null;
      lastFiles = null;
      try {
        await io.write(text);
      } catch {
        report("write");
      }
    },
    /** Writes the device's clipboard image here. */
    async receiveImage(png: Uint8Array<ArrayBuffer>): Promise<void> {
      if (!io.writeImage) return;
      last = null;
      lastFiles = null;
      try {
        await io.writeImage(png);
        // The browser encodes the picture again: remember what it will hand back.
        const stored = await io.readImage?.().catch(() => null);
        lastImage = await fingerprint(stored ?? png);
      } catch {
        report("write");
      }
    },
  };
}

/** The PNG on this computer's clipboard, or null when it holds none. */
export async function readClipboardImage(): Promise<Uint8Array | null> {
  for (const item of await navigator.clipboard.read()) {
    if (!item.types.includes("image/png")) continue;
    return new Uint8Array(await (await item.getType("image/png")).arrayBuffer());
  }
  return null;
}

export const writeClipboardImage = (png: Uint8Array<ArrayBuffer>): Promise<void> =>
  navigator.clipboard.write([
    new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) }),
  ]);

/** Resolves when `work` settles or after `ms`, whichever is first; never rejects. */
export function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    void work.then(done, done);
  });
}
