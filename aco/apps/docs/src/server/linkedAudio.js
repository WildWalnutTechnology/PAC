import { createHash } from "node:crypto";
import { join } from "node:path";

const hash = (s) => createHash("sha256").update(s).digest("hex");

export function linkedAudioDir(assetsDir, docId) {
  return join(assetsDir, "..", "linked-audio", hash(docId));
}

// Legacy PAC links are resolved only from copies explicitly attached to this document.
// Neither a client URL nor the text in a document grants access to a host path.
export function linkedAudioPath(assetsDir, docId, target) {
  return join(linkedAudioDir(assetsDir, docId), hash(target));
}

export function matchesAudio(data, extension) {
  const tag = data.toString("latin1", 0, 12);
  switch (extension.toLowerCase()) {
    case ".wav": return /^(RIFF|RF64|RIFX)/.test(tag) && tag.slice(8) === "WAVE";
    case ".mp3": return tag.startsWith("ID3") || (data[0] === 0xff && (data[1] & 0xe6) === 0xe2);
    case ".m4a": return tag.slice(4, 8) === "ftyp";
    case ".aac": return tag.startsWith("ADIF") || tag.startsWith("ID3") || (data[0] === 0xff && (data[1] & 0xf6) === 0xf0);
    case ".ogg":
    case ".oga": return tag.startsWith("OggS");
    case ".flac": return tag.startsWith("fLaC") || tag.startsWith("ID3");
    default: return false;
  }
}
