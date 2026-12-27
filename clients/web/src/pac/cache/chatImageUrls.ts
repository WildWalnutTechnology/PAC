// A thumbnail, its memory-cache entry and an open gallery can outlive one another.
type ImageUrl = { src: string; users: number; blob: Blob };
const byBlob = new WeakMap<Blob, ImageUrl>();
const byUrl = new Map<string, ImageUrl>();

export function cachedBlobUrl(blob: Blob) {
  return byBlob.get(blob)?.src;
}

export function claimChatImage(blob: Blob) {
  let value = byBlob.get(blob);
  if (!value) {
    value = { src: URL.createObjectURL(blob), users: 0, blob };
    byBlob.set(blob, value);
    byUrl.set(value.src, value);
  }
  const entry = value;
  entry.users++;
  return {
    src: entry.src,
    release() {
      if (--entry.users !== 0) return;
      byUrl.delete(entry.src);
      byBlob.delete(entry.blob);
      URL.revokeObjectURL(entry.src);
    },
  };
}

export function retainGalleryImages(items: ReadonlyArray<{ src: string | null }>) {
  const leases = items.flatMap(({ src }) => {
    const entry = src?.startsWith("blob:") && byUrl.get(src.split("#", 1)[0]!);
    return entry ? [claimChatImage(entry.blob)] : [];
  });
  return () => leases.forEach((lease) => lease.release());
}
