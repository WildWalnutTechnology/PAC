// 表格、打印和预览共用。工作簿保存内嵌位图或外部图片 URL；不把任意单元格内容作为下载链接。
export const MAX_WEB_IMAGE = 2 * 1024 * 1024;

export function bitmapType(head) {
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF89a") || head.startsWith("GIF87a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  if (head.startsWith("BM")) return "image/bmp";
  return null;
}

export function embeddedFormat(src) {
  if (typeof src !== "string" || !src.startsWith("data:")) return null;
  const match = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/]/i.exec(src.slice(0, 48));
  return match ? match[1].toLowerCase().replace("jpeg", "jpg") : null;
}

export function imageSource(src) {
  if (embeddedFormat(src)) return src;
  if (typeof src !== "string" || src.length > 8192 || !/^https?:\/\//i.test(src)) return null;
  try {
    const url = new URL(src);
    return url.username || url.password ? null : src;
  } catch {
    return null;
  }
}

export function validImageSize(box) {
  return [box?.w, box?.h].every((n) => Number.isFinite(n) && n > 0 && n <= 32768);
}

// 导出及旧工作簿转换只需图片头中的比例。限制 JPEG 段扫描，避免解码整幅位图。
export function embeddedSize(src) {
  const format = embeddedFormat(src);
  if (!format) return null;
  const start = src.indexOf(",") + 1;
  let head;
  try {
    head = atob(src.slice(start, start + (format === "jpg" ? 87380 : 80)));
  } catch { return null; }
  const byte = (i) => head.charCodeAt(i);
  const short = (i) => byte(i) * 256 + byte(i + 1);
  const long = (i) => short(i) * 65536 + short(i + 2);
  const size = (w, h) => validImageSize({ w, h }) ? { w, h } : null;
  if (format === "png" && head.startsWith("\x89PNG\r\n\x1a\n") && head.slice(12, 16) === "IHDR") {
    return size(long(16), long(20));
  }
  if (format === "gif" && /^GIF8[79]a/.test(head)) return size(byte(6) + byte(7) * 256, byte(8) + byte(9) * 256);
  const le16 = (i) => byte(i) + byte(i + 1) * 256;
  const le24 = (i) => le16(i) + byte(i + 2) * 65536;
  const le32 = (i) => le24(i) + byte(i + 3) * 16777216;
  if (format === "bmp" && head.startsWith("BM")) {
    if (le32(14) === 12) return size(le16(18), le16(20));
    if (le32(14) >= 40 && head.length >= 26) return size(le32(18), Math.abs(le32(22) | 0));
  }
  if (format === "webp" && head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") {
    const kind = head.slice(12, 16);
    if (kind === "VP8X") return size(le24(24) + 1, le24(27) + 1);
    if (kind === "VP8L" && byte(20) === 0x2f && head.length >= 25) {
      const packed = le32(21);
      return size(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff));
    }
    if (kind === "VP8 " && head.slice(23, 26) === "\x9d\x01\x2a") return size(le16(26) & 0x3fff, le16(28) & 0x3fff);
  }
  if (format === "jpg" && short(0) === 0xffd8) {
    for (let i = 2; i + 3 < head.length && byte(i) === 0xff;) {
      while (byte(i) === 0xff) i++;
      const tag = byte(i++);
      if (tag === 0xd9 || tag === 0xda) break;
      const length = short(i);
      if (!(length >= 2)) break;
      if (tag >= 0xc0 && tag <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tag) && length >= 7) {
        return size(short(i + 5), short(i + 3));
      }
      i += length;
    }
  }
  return null;
}

export function pictureSize(width, height) {
  const ratio = Math.min(1, 360 / width, 280 / height);
  return { w: Math.max(1, Math.round(width * ratio)), h: Math.max(1, Math.round(height * ratio)) };
}

// 内嵌图片按比例缩到便于浏览的大小。手动调整过的行列由调用方保留。
export function fitImage(size, width = 240) {
  const { w, h } = validImageSize(size) ? size : { w: 96, h: 72 };
  const ratio = Math.min(1, Math.max(1, width - 8) / w, 144 / h);
  return { w: Math.ceil(w * ratio) + 8, h: Math.ceil(h * ratio) + 8 };
}
