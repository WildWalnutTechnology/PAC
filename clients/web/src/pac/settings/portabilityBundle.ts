import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { PacPortabilityJob } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { hashBlob } from "../files/uploadRunner";
import { m } from "../messages";

const payload = "backup.aco";
const manifest = "manifest.json";
const unpacker = "archive.mjs";
const instructions = "README.txt";
const badPackage = () => new Error(m(msg("Choose a complete PAC backup ZIP or an .aco file.")));

// The .aco is already encrypted and compressed. Store it verbatim, so even a
// multi-gigabyte backup can be uploaded from a slice of the ZIP on disk.
export async function writeBackupZip(
  sink: FileSystemWritableFileStream,
  job: PacPortabilityJob,
  tool: Blob,
  read: (offset: number) => Promise<Blob>,
  signal: AbortSignal,
  progress: (bytes: number, total: number) => void,
) {
  const { ZipWriter, BlobReader, TextReader } = await import("@zip.js/zip.js/index-native.cjs");
  const zip = new ZipWriter(sink, {
    level: 0,
    useWebWorkers: false,
    extendedTimestamp: false,
    preventClose: true,
  });
  const hash = sha256.create();
  let bytes = 0;
  const source = {
    size: job.bytes,
    readable: new ReadableStream<Uint8Array>({
      async pull(controller) {
        signal.throwIfAborted();
        const part = await read(bytes);
        const data = new Uint8Array(await part.arrayBuffer());
        signal.throwIfAborted();
        if (!data.length || bytes + data.length > job.bytes) throw badPackage();
        hash.update(data);
        bytes += data.length;
        controller.enqueue(data);
        progress(bytes, job.bytes);
        if (bytes === job.bytes) controller.close();
      },
    }),
  };
  await zip.add(payload, source, { signal });
  if (bytes !== job.bytes) throw badPackage();
  await zip.add(unpacker, new BlobReader(tool), { signal });
  // No computer name, user filenames, session details or password in the clear.
  const summary = {
    format: "aco-backup-zip-v1",
    createdAt: job.updatedAt,
    // Older workers combine readable-copy warnings and skipped files.
    reviewCount: job.skipped ?? 0,
    bytes,
    sha256: bytesToHex(hash.digest()),
    unpackerSha256: await hashBlob(tool, signal),
  };
  await zip.add(manifest, new TextReader(JSON.stringify(summary, null, 2) + "\n"), { signal });
  const guide = [
    "PAC / ACO",
    m(
      msg(
        "In PAC, choose this ZIP or backup.aco to restore your data. Keep your password separately.",
      ),
    ),
    m(
      msg(
        "For offline access, extract the ZIP and run this command with Node.js 26. Enter your password when prompted.",
      ),
    ),
    "",
    "node archive.mjs unpack backup.aco ./ACO",
    "",
    m(msg("Use a new destination. Check the export report and protect the decrypted files.")),
    "ACO/导出清单.json   ACO/home/   ACO/readable/   ACO/volumes/",
    "",
  ];
  await zip.add(instructions, new TextReader(guide.join("\n")), { signal });
  signal.throwIfAborted();
  await zip.close();
}

// Read only the four known stored entries. Never extract paths or run the tool
// from an uploaded ZIP. The ACO service authenticates the inner archive itself.
export async function backupFromZip(file: File, signal: AbortSignal): Promise<File> {
  const { BlobReader, ZipReader } = await import("@zip.js/zip.js/index-native.cjs");
  class MetadataReader extends BlobReader {
    override readUint8Array(offset: number, length: number) {
      if (length > 1024 * 1024) throw badPackage();
      return super.readUint8Array(offset, length);
    }
  }
  const reader = new ZipReader(new MetadataReader(file), { useWebWorkers: false });
  const limits = new Map([
    [payload, file.size],
    [manifest, 8192],
    [unpacker, 4 * 1024 * 1024],
    [instructions, 65536],
  ]);
  const parts = new Map<string, Blob>();
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted();
      const max = limits.get(entry.filename);
      const size = entry.uncompressedSize;
      if (
        !max ||
        entry.directory ||
        entry.encrypted ||
        entry.compressionMethod !== 0 ||
        parts.has(entry.filename) ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > max ||
        size !== entry.compressedSize
      )
        throw badPackage();
      await entry.getData(new WritableStream(), { checkOverlappingEntryOnly: true, signal });
      const header = entry.localDirectory;
      if (
        !header ||
        header.encrypted ||
        header.compressionMethod !== 0 ||
        !Number.isSafeInteger(header.dataOffset) ||
        header.dataOffset < 30 ||
        header.dataOffset + size > file.size
      )
        throw badPackage();
      parts.set(entry.filename, file.slice(header.dataOffset, header.dataOffset + size));
    }
    const backup = parts.get(payload);
    const info = parts.get(manifest);
    const tool = parts.get(unpacker);
    if (parts.size !== limits.size || !backup || !info || !tool || backup.size < 24)
      throw badPackage();
    const summary = JSON.parse(await info.text());
    if (
      summary?.format !== "aco-backup-zip-v1" ||
      summary.bytes !== backup.size ||
      summary.unpackerSha256 !== (await hashBlob(tool, signal)) ||
      summary.sha256 !== (await hashBlob(backup, signal))
    )
      throw badPackage();
    signal.throwIfAborted();
    return new File([backup], payload);
  } catch {
    signal.throwIfAborted();
    throw badPackage();
  } finally {
    await reader.close();
  }
}
