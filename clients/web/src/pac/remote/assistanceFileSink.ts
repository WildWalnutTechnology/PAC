import { validAssistanceFileName } from "./remoteAssistanceFiles";

export interface AssistanceFileSink {
  readonly write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
  readonly finish: () => Promise<void>;
  readonly abort: () => Promise<void>;
}

type SaveWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    startIn: "downloads";
  }) => Promise<FileSystemFileHandle>;
};

export function canStreamAssistanceFile() {
  return typeof (window as SaveWindow).showSaveFilePicker === "function";
}

/** The peer can suggest a base name, never a path or a file handle. Refuse
 * renamed extensions and nonempty existing files, including changes between
 * selection and commit. Chromium keeps writes private until close(). */
export async function chooseAssistanceFile(
  name: string,
  size: number,
  current: () => boolean,
): Promise<AssistanceFileSink | null> {
  const browser = window as SaveWindow;
  if (!browser.showSaveFilePicker || !current()) return null;
  const handle = await browser.showSaveFilePicker({ suggestedName: name, startIn: "downloads" });
  const suffix = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (
    !current() ||
    !validAssistanceFileName(handle.name) ||
    !handle.name.toLowerCase().endsWith(suffix)
  )
    return null;
  const options = { keepExistingData: false, mode: "exclusive" as const };
  const stream = await handle.createWritable(options);
  let stopped = false;
  let bytes = 0;
  const abort = async () => {
    if (stopped) return;
    stopped = true;
    await stream.abort().catch(() => undefined);
  };
  try {
    const initial = await handle.getFile();
    if (initial.size !== 0 || !current()) {
      await abort();
      return null;
    }
    return {
      abort,
      async write(data) {
        if (stopped || data.length === 0 || data.length > size - bytes)
          throw new Error("Invalid block");
        await stream.write(data);
        bytes += data.length;
      },
      async finish() {
        const latest = await handle.getFile();
        if (
          stopped ||
          bytes !== size ||
          latest.size !== 0 ||
          initial.lastModified !== latest.lastModified
        ) {
          throw new Error("Destination changed");
        }
        await stream.close();
        stopped = true;
      },
    };
  } catch (error) {
    await abort();
    throw error;
  }
}
