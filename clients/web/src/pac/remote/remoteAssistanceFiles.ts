import { deviceFileName } from "./remoteFiles.logic";
import type { AssistanceFileSink } from "./assistanceFileSink";
import {
  ASSISTANCE_BLOCK,
  ASSISTANCE_BUFFER_LIMIT,
  decodeFilePacket,
  encodeFilePacket,
  nextFileChunk,
} from "./assistanceFilePackets";

export const ASSISTANCE_FILE_MAX_BYTES = Number.MAX_SAFE_INTEGER;
const extensions = new Set([
  "txt",
  "log",
  "md",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tif",
  "tiff",
  "avif",
  "heic",
  "heif",
  "mp3",
  "wav",
  "flac",
  "ogg",
  "m4a",
  "aac",
  "opus",
  "mp4",
  "webm",
  "mkv",
  "mov",
  "m4v",
  "avi",
]);
export const ASSISTANCE_FILE_ACCEPT = [...extensions].map((ext) => "." + ext).join(",");

export interface AssistanceFileState {
  readonly phase:
    | "idle"
    | "offering"
    | "pending"
    | "sending"
    | "waiting"
    | "receiving"
    | "received"
    | "sent"
    | "declined"
    | "cancelled"
    | "failed"
    | "closed";
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly bytes: number;
  readonly batch?: { readonly index: number; readonly total: number };
}

export interface AssistanceFiles {
  readonly snapshot: () => AssistanceFileState;
  readonly subscribe: (listener: () => void) => () => void;
  send(
    file: File | readonly File[],
  ): "invalid-name" | "too-large" | "empty" | "busy" | "closed" | null;
  accept(id: string, sink?: AssistanceFileSink): void;
  decline(id: string): void;
  cancel(id: string): void;
  dismiss(id: string): void;
  save(id: string): File | null;
}

const empty: AssistanceFileState = { phase: "idle", id: "", name: "", size: 0, bytes: 0 };
const BUFFER = 64 * 1024;
const office = new Map([
  ["docx", "word/document.xml"],
  ["xlsx", "xl/workbook.xml"],
  ["pptx", "ppt/presentation.xml"],
]);
const extension = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const unsafe = /[<>:"|?*\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⁄∕]|%(?:2f|5c|00)/iu;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)\s*\./iu;
const disguised =
  /\.(?:exe|msi|cmd|com|bat|sh|js|hta|vbs|ps1|scr|lnk|url|html?|xhtml|svg|desktop|app|command|xlsm|docm|pptm)\s*\./iu;
export function validAssistanceFileName(name: unknown): name is string {
  if (typeof name !== "string" || !name || name.length > 240 || name !== name.trim()) return false;
  const normalized = name.normalize("NFKC");
  return (
    name.includes(".") &&
    !name.startsWith(".") &&
    !name.includes("..") &&
    deviceFileName(name) === name &&
    name.normalize("NFC") === normalized &&
    !unsafe.test(name) &&
    !reserved.test(name) &&
    !disguised.test(name) &&
    new TextEncoder().encode(name).length <= 240 &&
    extensions.has(extension(name))
  );
}

// Inspect only the uncompressed ZIP directory, never expand untrusted documents. Limit the
// directory to 1 MiB and reject encrypted, split and ZIP64 archives or embedded programs.
function officeDirectory(tail: Uint8Array, size: number, documentPart: string) {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const end = tail.length - 22;
  if (
    end < 0 ||
    view.getUint32(end) !== 0x504b0506 ||
    view.getUint32(end + 4) !== 0 ||
    view.getUint16(end + 20) !== 0
  )
    return false;
  const count = view.getUint16(end + 10, true);
  const start = view.getUint32(end + 16, true);
  let cursor = end - view.getUint32(end + 12, true);
  if (
    cursor < 0 ||
    start !== size - tail.length + cursor ||
    view.getUint16(end + 8, true) !== count
  )
    return false;
  let manifest = false;
  let document = false;
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor) !== 0x504b0102) return false;
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const next =
      cursor +
      46 +
      nameLength +
      view.getUint16(cursor + 30, true) +
      view.getUint16(cursor + 32, true);
    if (
      flags & 0x2041 ||
      (method !== 0 && method !== 8) ||
      view.getUint16(cursor + 34, true) !== 0 ||
      view.getUint32(cursor + 42, true) >= start ||
      !nameLength ||
      nameLength > 1024 ||
      next > end
    )
      return false;
    const path = decoder.decode(tail.subarray(cursor + 46, cursor + 46 + nameLength)).toLowerCase();
    if (
      path.startsWith("/") ||
      path.includes("..") ||
      path.includes("\\") ||
      unsafe.test(path) ||
      /vbaproject|vbadata|(?:^|\/)(?:activex|embeddings|macrosheets|customui)\//u.test(path) ||
      (!path.endsWith("/") &&
        !/\.(?:xml|rels|vml|odttf|fntdata)$|\/printersettings\/printersettings\d+\.bin$/u.test(
          path,
        ) &&
        !extensions.has(extension(path)))
    )
      return false;
    if (path === "[content_types].xml") manifest = true;
    if (path === documentPart) document = true;
    cursor = next;
  }
  return cursor === end && manifest && document;
}

// Block common disguised executables, active web documents and Office macro packages.
function contentFilter(name: string, size: number) {
  const documentPart = office.get(extension(name));
  const tail = documentPart ? new Uint8Array(Math.min(size, 1024 * 1024)) : null;
  function checkDirectory(bytes: Uint8Array, offset: number) {
    if (!documentPart || !tail) return true;
    const start = size - tail.length;
    const skip = Math.max(0, start - offset);
    if (skip < bytes.length) tail.set(bytes.subarray(skip), offset + skip - start);
    return offset + bytes.length !== size || officeDirectory(tail, size, documentPart);
  }
  return (bytes: Uint8Array, offset: number) => {
    if (offset === 0) {
      const magic = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (bytes.length >= 2 && magic.getUint16(0) === 0x4d5a) return false;
      if (
        bytes.length >= 4 &&
        [0x7f454c46, 0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe].includes(
          magic.getUint32(0),
        )
      )
        return false;
      const zip = bytes.length >= 4 && magic.getUint32(0) === 0x504b0304;
      if (Boolean(documentPart) !== zip) return false;
      if (zip) return checkDirectory(bytes, offset);
      const bom = bytes.length >= 2 ? magic.getUint16(0) : 0;
      const prefix = new TextDecoder(
        bom === 0xfffe ? "utf-16le" : bom === 0xfeff ? "utf-16be" : "utf-8",
      )
        .decode(bytes.subarray(0, 2048))
        .replaceAll("\0", "")
        .trimStart();
      if (
        /^(?:#!|@echo\s+off|<\?php|\[(?:InternetShortcut|Desktop Entry)\])|<!doctype\s+html|<(?:html|script|svg|iframe)\b/iu.test(
          prefix,
        )
      )
        return false;
    }
    return checkDirectory(bytes, offset);
  };
}

type Action = "accept" | "decline" | "cancel" | "failed" | "complete" | "next";
type Message =
  | { type: "advance"; id: number; offset: number }
  | {
      type: "offer";
      id: number;
      name: string;
      size: number;
      batch?: NonNullable<AssistanceFileState["batch"]>;
    }
  | { type: Action; id: number };
function parse(data: string): Message | null {
  if (!data.length || data.length > 1024) return null;
  const value: unknown = JSON.parse(data);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { type, id, name, size, batch, offset } = value as Record<string, unknown>;
  const fields = Object.keys(value);
  if (
    !fields.includes("type") ||
    !fields.includes("id") ||
    typeof id !== "number" ||
    !Number.isInteger(id) ||
    id < 1 ||
    id > 0xffffffff
  )
    return null;
  if (
    type === "offer" &&
    fields.length === (batch === undefined ? 4 : 5) &&
    fields.includes("name") &&
    fields.includes("size") &&
    validAssistanceFileName(name) &&
    typeof size === "number" &&
    Number.isInteger(size) &&
    size > 0 &&
    size <= ASSISTANCE_FILE_MAX_BYTES
  ) {
    if (batch !== undefined) {
      if (!batch || typeof batch !== "object" || Object.keys(batch).length !== 2) return null;
      const { index, total } = batch as Record<string, unknown>;
      if (
        typeof index !== "number" ||
        !Number.isInteger(index) ||
        index < 1 ||
        typeof total !== "number" ||
        !Number.isInteger(total) ||
        total < 2 ||
        total > 0x7fffffff ||
        index > total
      )
        return null;
      return { type, id, name, size, batch: { index, total } };
    }
    return { type, id, name, size };
  }
  if (
    type === "advance" &&
    fields.length === 3 &&
    fields.includes("offset") &&
    typeof offset === "number" &&
    Number.isSafeInteger(offset) &&
    offset > 0
  )
    return { type, id, offset };
  if (
    fields.length === 2 &&
    (type === "accept" ||
      type === "decline" ||
      type === "cancel" ||
      type === "failed" ||
      type === "next" ||
      type === "complete")
  ) {
    return { type, id };
  }
  return null;
}

/** One ordered, reliable channel per mutual grant. Odd/even offer IDs distinguish crossed requests. */
export function createAssistanceFiles(
  channel: RTCDataChannel,
  role: "host" | "guest",
): AssistanceFiles & { close(): void } {
  const listeners = new Set<() => void>();
  let state = empty;
  let nextLocal = role === "host" ? 1 : 2;
  let nextRemote = role === "host" ? 2 : 1;
  let file: File | null = null;
  // Only local picker handles wait in this queue. Each file gets a new offer ID
  // and its bytes stay unread until the recipient explicitly accepts that ID.
  let outgoing: readonly File[] = [];
  let chunks: Blob[] = [];
  let filter: ReturnType<typeof contentFilter> | null = null;
  let offset = 0;
  let pumping = 0;
  let discard: { id: number; offset: number; size: number; until: number } | null = null;
  let sink: AssistanceFileSink | null = null;
  let block: Uint8Array<ArrayBuffer> | null = null;
  let until = 0;
  let writing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastMessage = performance.now();
  let lastProgress = lastMessage;
  let allowance = 32;

  const active = () =>
    state.phase === "pending" ||
    state.phase === "waiting" ||
    state.phase === "offering" ||
    state.phase === "sending" ||
    state.phase === "receiving";
  const busy = () => active() || state.phase === "received";
  const publish = (next: AssistanceFileState) => {
    state = next;
    lastProgress = performance.now();
    clearTimeout(timer);
    if (active()) {
      const pending =
        state.phase === "offering" || state.phase === "pending" || state.phase === "waiting";
      timer = setTimeout(() => cancel(next.id), pending ? 120_000 : 60_000);
    }
    for (const listener of listeners) listener();
  };
  const release = () => {
    if (sink) void sink.abort().catch(() => undefined);
    sink = null;
    block = null;
    writing = false;
    until = 0;
    file = null;
    outgoing = [];
    chunks = [];
    filter = null;
    offset = 0;
  };
  const finish = (phase: "sent" | "declined" | "cancelled" | "failed") => {
    const next = { ...state, phase, bytes: offset };
    release();
    publish(next);
  };
  const close = () => {
    if (state.phase === "closed") return;
    channel.onmessage = channel.onbufferedamountlow = channel.onerror = channel.onclose = null;
    channel.close();
    release();
    publish({ ...empty, phase: "closed" });
    listeners.clear();
  };
  const write = (message: Message) => {
    if (channel.readyState === "open" && channel.bufferedAmount < BUFFER * 2) {
      try {
        channel.send(JSON.stringify(message));
        return true;
      } catch {
        // The transport can close between checking its state and queueing the frame.
      }
    }
    close();
    return false;
  };
  const stop = (type: "failed" | "cancel") => {
    if (state.phase === "receiving" && offset < state.size) {
      discard = { id: Number(state.id), offset, size: state.size, until };
    }
    if (write({ type, id: Number(state.id) })) finish(type === "cancel" ? "cancelled" : "failed");
  };
  const cancel = (id: string) => {
    if (state.id === id && active()) stop("cancel");
  };
  const offer = (index: number) => {
    const source = outgoing[index - 1];
    if (!source || nextLocal > 0xffffffff) {
      close();
      return "closed";
    }
    const id = nextLocal;
    nextLocal += 2;
    const info = {
      name: source.name,
      size: source.size,
      ...(outgoing.length > 1 ? { batch: { index, total: outgoing.length } } : {}),
    };
    if (!write({ type: "offer", id, ...info })) return "closed";
    offset = 0;
    file = source;
    publish({ phase: "offering", id: String(id), ...info, bytes: 0 });
    return null;
  };
  const progress = () => {
    if (
      offset === state.size ||
      offset - state.bytes >=
        (state.size > ASSISTANCE_BUFFER_LIMIT ? ASSISTANCE_BLOCK : 128 * 1024) ||
      performance.now() - lastProgress >= 250
    )
      publish({ ...state, bytes: offset });
  };

  const pump = async () => {
    const id = Number(state.id);
    if (state.phase !== "sending" || !file || pumping === id) return;
    pumping = id;
    const source = file;
    try {
      while (offset < until && channel.bufferedAmount < BUFFER) {
        const size = nextFileChunk(source.size, offset);
        if (!block) {
          const end = source.size > ASSISTANCE_BUFFER_LIMIT ? until : offset + size;
          const bytes = await source.slice(offset, end).arrayBuffer();
          if (state.phase !== "sending" || Number(state.id) !== id) return;
          if (bytes.byteLength !== end - offset) return stop("failed");
          block = new Uint8Array(bytes);
        }
        channel.send(encodeFilePacket(id, offset, source.size, block.subarray(0, size)));
        block = block.length === size ? null : block.subarray(size);
        offset += size;
        progress();
        if (state.phase !== "sending" || Number(state.id) !== id) return;
      }
    } catch {
      if (state.phase === "sending" && Number(state.id) === id) stop("failed");
    } finally {
      if (pumping === id) pumping = 0;
    }
  };

  // Only one block may be outstanding. A slow disk must stall the sender, not
  // build a queue of array buffers in the renderer. A late write belongs only
  // to the sink that started it, even if another file has already been accepted.
  const flush = async (target: AssistanceFileSink, data: Uint8Array<ArrayBuffer>, id: number) => {
    writing = true;
    try {
      await target.write(data);
      if (target !== sink) return;
      if (offset === state.size) {
        await target.finish();
        if (target !== sink) return;
        sink = null;
        if (write({ type: "complete", id })) {
          release();
          publish({ ...state, phase: "received", bytes: state.size });
        }
      } else {
        writing = false;
        until = Math.min(offset + ASSISTANCE_BLOCK, state.size);
        write({ type: "advance", id, offset });
      }
    } catch {
      if (target === sink) stop("failed");
    }
  };

  const receive = (packet: ArrayBuffer) => {
    if (packet.byteLength < 4) return close();
    const id = new DataView(packet).getUint32(0);
    // Bytes already queued before a recipient cancelled must never enter the next transfer.
    if (discard && id === discard.id) {
      const bytes = decodeFilePacket(packet, id, discard.offset, discard.size);
      if (!bytes || discard.offset >= discard.until) return close();
      discard.offset += bytes.length;
      if (discard.offset === discard.until) discard = null;
      return;
    }
    if (state.phase !== "receiving" || !filter || writing || offset >= until) return close();
    const bytes = decodeFilePacket(packet, Number(state.id), offset, state.size);
    if (!bytes) return close();
    const last = offset + bytes.length === state.size;
    const allowed = filter(bytes, offset);
    offset += bytes.length;
    if (!allowed) return stop("failed");
    if (sink) {
      const start = offset - bytes.length;
      block ??= new Uint8Array(until - start);
      block.set(bytes, start % ASSISTANCE_BLOCK);
      if (offset === until) {
        const data = block;
        block = null;
        void flush(sink, data, id);
      }
      return progress();
    }
    chunks.push(new Blob([bytes]));
    if (!last) return progress();
    const received = new File(chunks, state.name, { type: "application/octet-stream" });
    if (write({ type: "complete", id })) {
      release();
      file = received;
      publish({ ...state, phase: "received", bytes: state.size });
    }
  };
  const respond = (message: Message) => {
    const { id, type } = message;
    if (type === "offer") {
      if (id !== nextRemote) return close();
      nextRemote += 2;
      if (busy()) {
        write({ type: "decline", id });
        return;
      }
      discard = null;
      publish({
        phase: "pending",
        id: String(id),
        name: message.name,
        size: message.size,
        ...(message.batch ? { batch: message.batch } : {}),
        bytes: 0,
      });
      return;
    }
    if (id !== Number(state.id) || !active()) {
      // A cancellation may cross an acceptance or receipt on the opposite stream.
      if (id >= (id % 2 === nextLocal % 2 ? nextLocal : nextRemote)) close();
      return;
    }
    if (type === "cancel") return finish("cancelled");
    if (type === "failed") return finish("failed");
    if (type === "advance") {
      if (
        state.phase !== "sending" ||
        state.size <= ASSISTANCE_BUFFER_LIMIT ||
        offset !== until ||
        offset >= state.size ||
        message.offset !== offset
      )
        return close();
      until = Math.min(offset + ASSISTANCE_BLOCK, state.size);
      void pump();
      return;
    }
    if (type === "complete" && state.phase === "sending" && offset === state.size) {
      if (!state.batch || state.batch.index === outgoing.length) return finish("sent");
      file = null;
      publish({ ...state, phase: "waiting", bytes: offset });
      return;
    }
    if (type === "next" && state.phase === "waiting" && state.batch) {
      offer(state.batch.index + 1);
      return;
    }
    if (type === "decline" && state.phase === "offering") return finish("declined");
    if (type === "accept" && state.phase === "offering") {
      until = state.size > ASSISTANCE_BUFFER_LIMIT ? ASSISTANCE_BLOCK : state.size;
      publish({ ...state, phase: "sending" });
      void pump();
      return;
    }
    close();
  };
  channel.binaryType = "arraybuffer";
  channel.bufferedAmountLowThreshold = BUFFER / 4;
  channel.onbufferedamountlow = () => void pump();
  channel.onclose = channel.onerror = close;
  channel.onmessage = (event) => {
    try {
      if (event.data instanceof ArrayBuffer) return receive(event.data);
      const now = performance.now();
      allowance = Math.min(32, allowance + (now - lastMessage) / 100);
      lastMessage = now;
      if (typeof event.data !== "string") return close();
      const message = parse(event.data);
      if (!message) return close();
      // One validated advance per full block is already rate limited by the
      // sender's actual data. Keep stale messages under the metadata quota.
      if (
        message.type !== "advance" ||
        state.phase !== "sending" ||
        message.id !== Number(state.id)
      ) {
        if (allowance < 1) return close();
        allowance -= 1;
      }
      respond(message);
    } catch {
      close();
    }
  };
  return {
    close,
    snapshot: () => state,
    subscribe(listener) {
      if (state.phase !== "closed") listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send(selection) {
      if (state.phase === "closed" || channel.readyState !== "open") return "closed";
      if (busy()) return "busy";
      const selected = selection instanceof File ? [selection] : [...selection];
      if (!selected.length) return "empty";
      for (const source of selected) {
        if (!validAssistanceFileName(source.name)) return "invalid-name";
        if (!source.size) return "empty";
        if (
          !Number.isSafeInteger(source.size) ||
          source.size < 1 ||
          source.size > ASSISTANCE_FILE_MAX_BYTES
        )
          return "too-large";
      }
      outgoing = selected;
      return offer(1);
    },
    accept(id, destination) {
      const streamed = state.size > ASSISTANCE_BUFFER_LIMIT;
      if (state.phase !== "pending" || state.id !== id || streamed !== Boolean(destination)) {
        if (destination) void destination.abort().catch(() => undefined);
        return;
      }
      sink = destination ?? null;
      until = sink ? ASSISTANCE_BLOCK : state.size;
      if (!write({ type: "accept", id: Number(id) })) return;
      filter = contentFilter(state.name, state.size);
      publish({ ...state, phase: "receiving" });
    },
    decline(id) {
      if (
        state.phase === "pending" &&
        state.id === id &&
        write({ type: "decline", id: Number(id) })
      )
        finish("declined");
    },
    cancel,
    dismiss(id) {
      if (id !== state.id || active() || state.phase === "closed") return;
      if (
        state.phase === "received" &&
        state.batch &&
        state.batch.index < state.batch.total &&
        !write({ type: "next", id: Number(id) })
      )
        return;
      release();
      publish(empty);
    },
    save: (id) => (state.phase === "received" && state.id === id ? file : null),
  };
}
