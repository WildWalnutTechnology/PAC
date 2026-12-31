import { beginSubmission } from "../analytics";
import { create } from "zustand";

type State = "choosing" | "receiving" | "saving";
interface Download {
  id: number;
  name: string;
  state: State;
  loaded: number;
  bytesPerSecond?: number;
  total: number | null;
  cancel?: (() => void) | undefined;
}

export const useDownloads = create<Download[]>(() => []);
let nextId = 0;

type PickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    startIn: "downloads";
  }) => Promise<FileSystemFileHandle>;
};

async function chooseFile(name: string) {
  const browser = window as PickerWindow;
  if (window.__pacExportFile || !browser.showSaveFilePicker || !navigator.userActivation.isActive)
    return null;
  try {
    return await browser.showSaveFilePicker({ suggestedName: name, startIn: "downloads" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "SecurityError") return null;
    throw error;
  }
}

function offerBlob(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  link.click();
}

export async function saveDownload(
  filename: string,
  load: (signal: AbortSignal, onBytes: (count: number) => void) => Promise<Response | Blob>,
  environmentId: string | null = null,
) {
  const name = filename.split(/[\\/]/).at(-1) || "download";
  const id = ++nextId;
  const controller = new AbortController();
  const { signal } = controller;
  const update = (patch: Partial<Download>) =>
    useDownloads.setState(
      (items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
      true,
    );
  useDownloads.setState(
    (items) => [{ id, name, state: "choosing", loaded: 0, total: null }, ...items],
    true,
  );

  let sink: FileSystemWritableFileStream | undefined;
  let choosing = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  const finish = beginSubmission(environmentId, "file_download");
  try {
    const handle = await chooseFile(name);
    choosing = false;
    update({ state: "receiving", cancel: () => controller.abort() });
    if (handle) sink = await handle.createWritable();
    signal.throwIfAborted();
    let loaded = 0;
    let reportsBytes = false;
    const source = await load(signal, (count) => {
      reportsBytes = true;
      loaded += count;
    });
    signal.throwIfAborted();
    const response = source instanceof Blob ? new Response(source) : source;
    if (!response.ok) throw new Error(response.statusText || String(response.status));
    const length =
      source instanceof Blob ? source.size : Number(response.headers.get("content-length"));
    const total =
      !response.headers.has("content-encoding") && Number.isSafeInteger(length) && length > 0
        ? length
        : null;
    update({ total });
    // Sample independently of chunk arrival so a stalled download decays to zero.
    const samples = [{ time: performance.now(), bytes: 0 }];
    timer = setInterval(() => {
      const time = performance.now();
      const first = samples[0]!;
      const bytesPerSecond = ((loaded - first.bytes) * 1000) / Math.max(1, time - first.time);
      update({ loaded, total, bytesPerSecond });
      samples.push({ time, bytes: loaded });
      if (samples.length > 8) samples.shift();
    }, 500);
    const stream = response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, output) {
          if (!reportsBytes) {
            loaded += chunk.byteLength;
            if (loaded === chunk.byteLength) update({ loaded, total });
          }
          output.enqueue(chunk);
        },
      }),
      { signal },
    );
    let blob: Blob | undefined;
    if (sink) {
      await stream?.pipeTo(sink, { signal, preventClose: true });
    } else {
      blob = await new Response(stream, { headers: response.headers }).blob();
    }
    signal.throwIfAborted();
    clearInterval(timer);
    update({ state: "saving", loaded, total, cancel: undefined });
    if (sink) await sink.close();
    else if (blob && window.__pacExportFile) await window.__pacExportFile(blob, name);
    else if (blob) offerBlob(blob, name);
    finish("success");
  } catch (error) {
    await sink?.abort().catch(() => undefined);
    const cancelled =
      signal.aborted || (choosing && error instanceof DOMException && error.name === "AbortError");
    finish(cancelled ? "cancelled" : "failure");
    if (!cancelled) throw error;
  } finally {
    clearInterval(timer);
    useDownloads.setState((items) => items.filter((item) => item.id !== id), true);
  }
}
