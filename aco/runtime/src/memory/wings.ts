// oxlint-disable effecttsgo/node-builtin-import -- Stable PAC memory partition identifiers.
import * as NodeCrypto from "node:crypto";

// Never collapse distinct ids (for example "a/b" and "a-b") into the same
// partition. Keep ordinary ids readable and escape all other ids reversibly.
export const peerSegment = (id: string) =>
  /^[a-zA-Z0-9_-]+$/u.test(id) ? id : "~" + Buffer.from(id, "utf8").toString("base64url");

export const groupPeerId = (channelId: string) =>
  "group-" + NodeCrypto.createHash("sha256").update(channelId).digest("hex");

export const botPeerId = (botId: string) => "bot-" + peerSegment(botId);
