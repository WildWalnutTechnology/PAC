import { trackSubmission } from "../submissionAnalytics";
import type { DesktopNotchAction } from "@t3tools/pac-bridge";
import { COMPUTER_LINK, PAC_UPLOADS_DIR, type PacLinkedDevice } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { joinPath } from "../files/files.logic";
import { uploadFile } from "../files/uploadRunner";
import { devicePath, uploadDeviceFile } from "../remote/remoteFiles.logic";
import { pacLinkPath } from "../workspace/computerLink.logic";
import type { Live } from "./NotchPresenter";

type Chunk = Extract<DesktopNotchAction, { type: "file" }>;
type Transfer = NonNullable<Live["transfer"]>;
type Destination = { api: PacApi; bot?: { botId: string }; device?: PacLinkedDevice };

async function deliver(
  file: File,
  { api, device, bot }: Destination,
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
) {
  if (device) {
    const { slug, os } = device;
    const { path } = await api.get<{ path: string }>(
      pacLinkPath(COMPUTER_LINK.downloadsDir, { slug }),
      { signal },
    );
    await uploadDeviceFile({
      api,
      filesPath: pacLinkPath(COMPUTER_LINK.files, { slug }),
      initialPath: devicePath(path, file.name, os),
      file,
      signal,
      onProgress: ({ loaded }) => onProgress(loaded),
    });
    return;
  }
  const { entry } = await uploadFile(api, file, joinPath(PAC_UPLOADS_DIR, file.name), {
    signal,
    onProgress,
    askConflict: () => Promise.resolve("keep-both"),
  });
  if (bot) {
    await api.post(
      "/pac/omb/send",
      { botId: bot.botId, body: "", attachments: [{ path: entry.path }] },
      { signal },
    );
  }
}

// Acknowledge each slice through the panel snapshot. Never accept a filesystem path
// from the sandbox. Keep only the current drop, pinned to its original destination.
export function notchTransfer(report: (value: Transfer | undefined) => void) {
  let current:
    | {
        header: Omit<Chunk, "bytes">;
        parts: Blob[];
        received: number;
        controller: AbortController;
        sending: boolean;
      }
    | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    current?.controller.abort();
    current = undefined;
  };
  function chunk(input: Chunk, destination: Destination | null) {
    const { bytes, ...header } = input;
    const { id, name, size, offset } = header;
    if (current && current.header.id !== id) return;
    const end = (status: "done" | "failed") => {
      clear();
      report({ id, name, status, received: size, progress: status === "done" ? 100 : 0 });
      timer = setTimeout(() => report(undefined), 3200);
    };
    if (
      !destination ||
      !name ||
      /[/\\\0]/.test(name) ||
      name === "." ||
      name === ".." ||
      size < 0 ||
      !Number.isSafeInteger(size) ||
      offset + bytes.length > size ||
      (!bytes.length && size > 0)
    )
      return end("failed");
    current ??= {
      header,
      parts: [],
      received: 0,
      controller: new AbortController(),
      sending: false,
    };
    const state = current;
    if (state.sending) return;
    if (
      offset !== state.received ||
      state.header.target !== header.target ||
      state.header.targetId !== header.targetId ||
      name !== state.header.name ||
      size !== state.header.size
    )
      return end("failed");
    clearTimeout(timer);
    state.parts.push(new Blob([new Uint8Array(bytes)]));
    state.received += bytes.length;
    if (state.received < size) {
      report({ id, name, status: "reading", received: state.received, progress: 0 });
      timer = setTimeout(() => end("failed"), 30000);
      return;
    }
    state.sending = true;
    const progress = (loaded: number) => {
      if (current === state)
        report({
          id,
          name,
          status: "sending",
          received: size,
          progress: Math.min(99, Math.round((loaded * 100) / Math.max(size, 1))),
        });
    };
    progress(0);
    const file = new File(state.parts, name);
    state.parts = [];
    void trackSubmission(destination.api, "notch_transfer", () =>
      deliver(file, destination, state.controller.signal, progress),
    ).then(
      () => {
        if (current === state) end("done");
      },
      () => {
        if (current === state) end("failed");
      },
    );
  }
  return { chunk, clear };
}
