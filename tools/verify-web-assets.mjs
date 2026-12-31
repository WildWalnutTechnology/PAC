import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Check emitted files. Native desktop builds use a different transport profile.
export function verifyWebAssets(directory) {
  const transport =
    /\b(?:RTCPeerConnection|RTCSessionDescription|RTCIceCandidate|pac-assistance-input-v1|noVNC|novnc\/novnc)\b/;
  const scripts = readdirSync(directory, { recursive: true }).filter((file) => /\.m?js$/.test(file));
  if (!scripts.length) throw new Error("Missing web scripts");
  for (const file of scripts) {
    if (transport.test(readFileSync(join(directory, file), "utf8"))) {
      throw new Error("Unexpected remote transport in " + file);
    }
  }
}
