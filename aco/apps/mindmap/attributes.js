// These fields travel with a Plait node. Never copy arbitrary board properties from an import.
/**
 * @typedef {{id: string, label: string, kind: "doc" | "person"}} Reference
 * @typedef {{src: string, width: number, height: number}} Picture
 * @typedef {{
 *   description?: string, done?: boolean, link?: string, icon?: string, picture?: Picture, references?: Reference[],
 *   bold?: boolean, italic?: boolean, underline?: boolean, color?: string, highlight?: string, size?: number
 * }} Note
 */
export const limits = {
  depth: 80, nodes: 10000, title: 4096, description: 8192, file: 5 * 1024 * 1024,
  picture: 1024 * 1024, pictures: 3 * 1024 * 1024,
};

export const icons = ["⭐", "💡", "🔥", "🎯", "📌", "⚠️", "❓", "✅", "🚀", "❤️", "⏳", "⛔", "1️⃣", "2️⃣", "3️⃣", "4️⃣"];

export function safeLink(raw) {
  if (typeof raw !== "string" || raw.length > 2048 || !/^https?:\/\//i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password && url.href.length <= 2048) return url.href;
  } catch { /* invalid link */ }
}

// A data URL from FreeMind, the clipboard or a tool has not been decoded by
// the file picker. Check both the MIME type and the raster signature.
export function validPicture(value) {
  if (!value || typeof value.src !== "string" || value.src.length > limits.picture ||
      !Number.isInteger(value.width) || value.width < 24 || value.width > 640 ||
      !Number.isInteger(value.height) || value.height < 1 || value.height > 1024) return false;
  const match = /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(value.src);
  if (!match || match[2].length < 16 || match[2].length % 4 !== 0) return false;
  const bytes = atob(match[2].slice(0, 16));
  switch (match[1].toLowerCase()) {
    case "png": return bytes.startsWith("\x89PNG\r\n\x1a\n");
    case "gif": return bytes.startsWith("GIF87a") || bytes.startsWith("GIF89a");
    case "webp": return bytes.startsWith("RIFF") && bytes.slice(8) === "WEBP";
    default: return bytes.startsWith("\xff\xd8\xff");
  }
}

export function validReference(value) {
  return !!value && typeof value === "object" && Object.keys(value).length === 3 &&
    typeof value.id === "string" && /^[\w.-]{1,128}$/.test(value.id) &&
    (value.kind === "doc" || value.kind === "person") &&
    typeof value.label === "string" && !!value.label.trim() && value.label.length <= 160 && !/[\n\r]/.test(value.label);
}

/** @returns {Note | undefined} */
export function cleanNote(value) {
  if (!value || typeof value !== "object") return;
  /** @type {Note} */
  const note = {};
  if (typeof value.description === "string" && value.description.trim() && value.description.length <= limits.description) {
    note.description = value.description;
  }
  if (value.done === true) note.done = true;
  if (value.bold === true) note.bold = true;
  if (value.italic === true) note.italic = true;
  if (value.underline === true) note.underline = true;
  if (Array.isArray(value.references) && value.references.length && value.references.length <= 24 && value.references.every(validReference)) {
    note.references = value.references;
  }
  if (icons.includes(value.icon)) note.icon = value.icon;
  if (Number.isInteger(value.size) && value.size >= 10 && value.size <= 48) note.size = value.size;
  for (const key of ["color", "highlight"]) {
    if (typeof value[key] === "string" && /^#[a-f0-9]{6}$/i.test(value[key])) note[key] = value[key];
  }
  const link = safeLink(value.link);
  if (link) note.link = link;
  if (validPicture(value.picture)) {
    const { src, width, height } = value.picture;
    note.picture = { src, width, height };
  }
  if (Object.keys(note).length) return note;
}

/** A legacy or future annotation may contain fields this editor cannot round-trip. */
export function validNote(value) {
  if (value === undefined) return true;
  const note = cleanNote(value);
  if (!note) return false;
  return Object.keys(value).every((key) => key === "picture"
    ? !!note.picture && Object.keys(value.picture).length === 3
    : key === "link" ? !!note.link : Object.hasOwn(note, key) && value[key] === note[key]);
}
