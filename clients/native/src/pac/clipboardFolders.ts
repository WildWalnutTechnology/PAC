// oxlint-disable effecttsgo/node-builtin-import -- Only the trusted main process can run the packaged clipboard helper.
import * as NodeChildProcess from "node:child_process";

type ClipboardSelection =
  | { readonly kind: "empty" | "files" | "too-many" }
  | { readonly kind: "folders"; readonly count: number };

export interface ClipboardFolders {
  readonly inspect: (signal: AbortSignal) => Promise<ClipboardSelection | null>;
  readonly pack: (count: number, archive: string, signal: AbortSignal) => Promise<boolean>;
  readonly unpack: (
    archive: string,
    dest: string,
    signal: AbortSignal,
  ) => Promise<readonly string[] | null>;
  readonly copy: (paths: readonly string[]) => Promise<boolean>;
}

/** Commands, paths and clipboard generations are supplied by the broker, never by web content. */
export function makeClipboardFolders(
  program: string,
  hasFiles: () => Promise<boolean>,
): ClipboardFolders {
  function call(request: object, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const child = NodeChildProcess.execFile(
        program,
        ["clipboard-transfer"],
        { signal, timeout: 10 * 60_000, maxBuffer: 1 << 20, windowsHide: true, encoding: "utf8" },
        (error, result) => {
          if (error || signal?.aborted) return resolve(null);
          try {
            resolve(JSON.parse(result));
          } catch {
            resolve(null);
          }
        },
      );
      // The child may exit before it has consumed the input (e.g. macOS denied access).
      child.stdin?.on("error", () => {}).end(JSON.stringify(request));
    });
  }
  return {
    async inspect(signal) {
      if (!(await hasFiles())) return { kind: "empty" };
      const result = await call({ action: "inspect" }, signal);
      if (!result || typeof result !== "object" || !("kind" in result)) return null;
      const { kind } = result;
      if (kind === "empty" || kind === "too-many" || kind === "files") return { kind };
      if (
        kind !== "folders" ||
        !("count" in result) ||
        typeof result.count !== "number" ||
        !Number.isSafeInteger(result.count)
      )
        return null;
      return { kind, count: result.count };
    },
    pack: async (count, archive, signal) =>
      (await call({ action: "pack", count, archive }, signal)) === true,
    async unpack(archive, dest, signal) {
      const result = await call({ action: "unpack", archive, dest }, signal);
      return Array.isArray(result) && result.every((value) => typeof value === "string")
        ? result
        : null;
    },
    copy: async (paths) => (await call({ action: "copy", paths })) === true,
  };
}
