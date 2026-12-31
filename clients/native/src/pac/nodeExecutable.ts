/**
 * Replaces the device node copy in place without elevation: on macOS by atomic rename (new inode),
 * and on Windows by renaming the running executable aside to `<name>.old.<ts>` before moving the
 * replacement into the fixed `bin/pac-node.exe` path so `pac-node up` detects the change and exits.
 */
export interface ReplaceExecutableFs {
  readonly platform: NodeJS.Platform;
  readonly readFile: (path: string) => Promise<Uint8Array>;
  readonly writeFile: (
    path: string,
    data: Uint8Array,
    options: { readonly mode: number },
  ) => Promise<void>;
  readonly mkdir: (
    path: string,
    options: { readonly recursive: boolean; readonly mode: number },
  ) => Promise<void>;
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly readdir: (path: string) => Promise<ReadonlyArray<string>>;
  readonly remove: (path: string) => Promise<void>;
  readonly dirname: (path: string) => string;
  readonly basename: (path: string) => string;
  readonly join: (...parts: ReadonlyArray<string>) => string;
  readonly now: () => number;
  readonly pid: number;
}

export interface ReplaceExecutableOptions {
  /** Replace even when the bytes match, so a running node detects the new file and restarts. */
  readonly force?: boolean;
}

// Copy dependencies first. A newly installed helper must never start before its DLLs arrive.
export const WINDOWS_RTC_FILES = [
  "VolcEngineRTC.dll",
  "RTCFFmpeg.dll",
  "openh264-4.dll",
  "pac-screen-volc.exe",
] as const;

let replaceSeq = 0;

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  return Buffer.compare(a, b) === 0;
};

const isEnoent = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { readonly code?: unknown }).code === "ENOENT";

/**
 * Keeps `target` matching `source` (0700) and removes leftover Windows `.old.*` copies from
 * previous updates; resolves whether `target` was replaced.
 */
export async function replaceNodeExecutable(
  fs: ReplaceExecutableFs,
  source: string,
  target: string,
  options: ReplaceExecutableOptions = {},
): Promise<boolean> {
  const dir = fs.dirname(target);
  if (fs.platform === "win32") {
    const stalePrefix = `${fs.basename(target)}.old.`;
    const entries = await fs.readdir(dir).catch(() => []);
    for (const name of entries) {
      if (name.startsWith(stalePrefix)) {
        await fs.remove(fs.join(dir, name)).catch(() => undefined);
      }
    }
  }

  const [from, to] = await Promise.all([
    fs.readFile(source),
    fs.readFile(target).catch(() => null),
  ]);
  if (options.force !== true && to !== null && bytesEqual(from, to)) return false;

  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  replaceSeq += 1;
  const seq = replaceSeq;
  const temporary = `${target}.${fs.pid}.${seq}.tmp`;
  let tempWritten = false;
  try {
    await fs.writeFile(temporary, from, { mode: 0o700 });
    tempWritten = true;
    if (fs.platform === "win32") {
      const backup = `${target}.old.${fs.now()}.${seq}`;
      let movedTo: string | null = null;
      try {
        await fs.rename(target, backup);
        movedTo = backup;
      } catch (error) {
        if (!isEnoent(error)) throw error;
      }
      try {
        await fs.rename(temporary, target);
      } catch (error) {
        if (movedTo !== null) await fs.rename(movedTo, target).catch(() => undefined);
        throw error;
      }
    } else {
      await fs.rename(temporary, target);
    }
    tempWritten = false;
    return true;
  } finally {
    if (tempWritten) await fs.remove(temporary).catch(() => undefined);
  }
}
