// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Streams a directory from disk as a tar archive.
/**
 * Streaming tar (ustar + PAX for long names / big files) of a directory.
 * Nothing is staged on disk: entries are read and emitted one by one as the
 * client pulls. Symlinks are stored as links (their targets are not read).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const BLOCK = 512;
const encoder = new TextEncoder();

function writeString(buffer: Uint8Array, offset: number, length: number, value: string) {
  const bytes = encoder.encode(value);
  buffer.set(bytes.subarray(0, length), offset);
}

function writeOctal(buffer: Uint8Array, offset: number, length: number, value: number) {
  const text = Math.floor(value)
    .toString(8)
    .padStart(length - 1, "0");
  writeString(buffer, offset, length - 1, text.slice(-(length - 1)));
  buffer[offset + length - 1] = 0;
}

interface HeaderInput {
  name: string;
  size: number;
  mode: number;
  mtime: number; // seconds
  type: "0" | "2" | "5" | "x";
  linkname?: string;
}

function header(input: HeaderInput): Uint8Array {
  const buffer = new Uint8Array(BLOCK);
  writeString(buffer, 0, 100, input.name);
  writeOctal(buffer, 100, 8, input.mode & 0o7777);
  writeOctal(buffer, 108, 8, 0);
  writeOctal(buffer, 116, 8, 0);
  writeOctal(buffer, 124, 12, input.size);
  writeOctal(buffer, 136, 12, input.mtime);
  buffer.fill(0x20, 148, 156);
  writeString(buffer, 156, 1, input.type);
  if (input.linkname) writeString(buffer, 157, 100, input.linkname);
  writeString(buffer, 257, 6, "ustar\0");
  writeString(buffer, 263, 2, "00");
  writeString(buffer, 265, 32, "pac");
  writeString(buffer, 297, 32, "pac");
  let sum = 0;
  for (const byte of buffer) sum += byte;
  const checksum = sum.toString(8).padStart(6, "0");
  writeString(buffer, 148, 6, checksum);
  buffer[154] = 0;
  buffer[155] = 0x20;
  return buffer;
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  const bodyLength = encoder.encode(body).length;
  let length = bodyLength + 1;
  while (length !== bodyLength + String(length).length) length = bodyLength + String(length).length;
  return `${length}${body}`;
}

const MAX_USTAR_SIZE = 0o77777777777;

/** Header blocks (with a PAX header first when needed) for one entry. */
export function entryHeaders(input: HeaderInput): Uint8Array[] {
  const nameBytes = encoder.encode(input.name).length;
  const linkBytes = input.linkname ? encoder.encode(input.linkname).length : 0;
  const records: string[] = [];
  if (nameBytes > 99) records.push(paxRecord("path", input.name));
  if (linkBytes > 99) records.push(paxRecord("linkpath", input.linkname!));
  if (input.size > MAX_USTAR_SIZE) records.push(paxRecord("size", String(input.size)));
  const blocks: Uint8Array[] = [];
  if (records.length > 0) {
    const pax = encoder.encode(records.join(""));
    blocks.push(
      header({ name: "PaxHeader", size: pax.length, mode: 0o644, mtime: input.mtime, type: "x" }),
      pad(pax),
    );
  }
  blocks.push(
    header({
      ...input,
      name: nameBytes > 99 ? truncateUtf8(input.name, 99) : input.name,
      size: input.size > MAX_USTAR_SIZE ? 0 : input.size,
      ...(input.linkname
        ? { linkname: linkBytes > 99 ? truncateUtf8(input.linkname, 99) : input.linkname }
        : {}),
    }),
  );
  return blocks;
}

function truncateUtf8(value: string, maxBytes: number): string {
  let out = "";
  for (const char of value) {
    if (encoder.encode(out + char).length > maxBytes) break;
    out += char;
  }
  return out;
}

function pad(bytes: Uint8Array): Uint8Array {
  const remainder = bytes.length % BLOCK;
  if (remainder === 0) return bytes;
  const out = new Uint8Array(bytes.length + BLOCK - remainder);
  out.set(bytes);
  return out;
}

async function* walk(
  root: string,
  prefix: string,
): AsyncGenerator<{ abs: string; name: string; stat: NodeFS.Stats }> {
  let entries: NodeFS.Dirent[];
  try {
    entries = await NodeFS.promises.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  for (const entry of entries) {
    const abs = NodePath.join(root, entry.name);
    const name = `${prefix}/${entry.name}`;
    let stat: NodeFS.Stats;
    try {
      stat = await NodeFS.promises.lstat(abs);
    } catch {
      continue;
    }
    yield { abs, name, stat };
    if (stat.isDirectory()) yield* walk(abs, name);
  }
}

/** Extra in-memory files to put right after the root folder (e.g. an export manifest). */
export interface TarExtra {
  name: string;
  data: Uint8Array;
}

async function* tarChunks(
  rootAbs: string,
  rootName: string,
  extras: TarExtra[] = [],
): AsyncGenerator<Uint8Array> {
  const rootStat = await NodeFS.promises.stat(rootAbs);
  yield* entryHeaders({
    name: `${rootName}/`,
    size: 0,
    mode: rootStat.mode,
    mtime: rootStat.mtimeMs / 1000,
    type: "5",
  });
  for (const extra of extras) {
    yield* entryHeaders({
      name: `${rootName}/${extra.name}`,
      size: extra.data.length,
      mode: 0o644,
      mtime: Date.now() / 1000,
      type: "0",
    });
    yield pad(extra.data);
  }
  for await (const { abs, name, stat } of walk(rootAbs, rootName)) {
    const mtime = stat.mtimeMs / 1000;
    if (stat.isDirectory()) {
      yield* entryHeaders({ name: `${name}/`, size: 0, mode: stat.mode, mtime, type: "5" });
    } else if (stat.isSymbolicLink()) {
      let linkname = "";
      try {
        linkname = await NodeFS.promises.readlink(abs);
      } catch {
        continue;
      }
      yield* entryHeaders({ name, size: 0, mode: stat.mode, mtime, type: "2", linkname });
    } else if (stat.isFile()) {
      let handle: NodeFS.promises.FileHandle;
      try {
        handle = await NodeFS.promises.open(abs, "r");
      } catch {
        continue;
      }
      try {
        // The size in the header is fixed, so emit exactly that many bytes even if the file changes.
        const size = stat.size;
        yield* entryHeaders({ name, size, mode: stat.mode, mtime, type: "0" });
        let remaining = size;
        const chunk = new Uint8Array(256 * 1024);
        while (remaining > 0) {
          const want = Math.min(chunk.length, remaining);
          const { bytesRead } = await handle.read(chunk, 0, want, size - remaining);
          if (bytesRead === 0) {
            const filler = Math.min(remaining, chunk.length);
            yield new Uint8Array(filler);
            remaining -= filler;
            continue;
          }
          yield chunk.slice(0, bytesRead);
          remaining -= bytesRead;
        }
        const tail = size % BLOCK;
        if (tail !== 0) yield new Uint8Array(BLOCK - tail);
      } finally {
        await handle.close();
      }
    }
  }
  yield new Uint8Array(BLOCK * 2);
}

export function tarDirectory(
  rootAbs: string,
  rootName: string,
  extras: TarExtra[] = [],
): ReadableStream<Uint8Array> {
  const iterator = tarChunks(rootAbs, rootName, extras);
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await iterator.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel() {
        await iterator.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}
