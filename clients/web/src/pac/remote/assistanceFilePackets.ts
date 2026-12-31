// The channel is ordered and reliable. Keep each message at or below 16 KiB
// and reserve 64-bit offsets for streamed files, including those above 4 GiB.
export const ASSISTANCE_BUFFER_LIMIT = 64 * 1024 * 1024;
const PACKET = 16 * 1024;
const header = (size: number) => (size > ASSISTANCE_BUFFER_LIMIT ? 12 : 8);
export const ASSISTANCE_BLOCK = (PACKET - 12) * 128;
export const nextFileChunk = (size: number, offset: number) =>
  Math.min(PACKET - header(size), size - offset);

export function encodeFilePacket(id: number, offset: number, size: number, bytes: Uint8Array) {
  const prefix = header(size);
  const packet = new ArrayBuffer(prefix + bytes.length);
  const view = new DataView(packet);
  view.setUint32(0, id);
  if (prefix === 12) view.setBigUint64(4, BigInt(offset));
  else view.setUint32(4, offset);
  new Uint8Array(packet, prefix).set(bytes);
  return packet;
}

/** Match the expected offset exactly. Never seek using a peer-supplied offset. */
export function decodeFilePacket(packet: ArrayBuffer, id: number, offset: number, size: number) {
  const prefix = header(size);
  if (offset >= size || packet.byteLength !== prefix + nextFileChunk(size, offset)) return null;
  const view = new DataView(packet);
  if (view.getUint32(0) !== id) return null;
  if (prefix === 12 ? view.getBigUint64(4) !== BigInt(offset) : view.getUint32(4) !== offset)
    return null;
  return new Uint8Array(packet, prefix);
}
