// Shared by the Selkies dashboard and the two stream transports. The launch
// language belongs to this tab. Never persist it in a shared desktop profile.
import messages from "./pac-stream.json";

function key(tag) {
  const [base, ...parts] = tag.toLowerCase().split(/[-_]/);
  if (base !== "zh") return base;
  return parts.some((s) => ["hant", "tw", "hk", "mo"].includes(s)) ? "zh_tw" : "zh_cn";
}

function language() {
  const supported = (tag) =>
    typeof tag === "string" &&
    /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(tag) &&
    Object.hasOwn(messages, key(tag));
  const requested = new URLSearchParams(globalThis.location?.search).get("pac_lang");
  if (requested && supported(requested)) return requested;
  const browser = globalThis.navigator?.language;
  return supported(browser) ? browser : "en";
}

export const launchLanguage = language();
const dict = messages[key(launchLanguage)];

export function streamText(id, fields = {}) {
  const text = dict[id] ?? messages.en[id];
  return text.replace(/\{(\w+)\}/g, (slot, name) =>
    Object.hasOwn(fields, name) ? String(fields[name]) : slot,
  );
}

// Transport state changes are still compared and sent using the upstream values.
export function statusText(value) {
  return Object.hasOwn(dict, value) ? dict[value] : value;
}

// Match reasons emitted by the pinned transports only. Keep arbitrary server
// detail in the fallback so diagnostics are still available to the viewer.
const reasons = new Map([
  ["Invalid authentication token", "invalid"],
  ["Session takeover loop detected; another page holds this session.", "takeover"],
  ["Player slot takeover loop detected; another page holds this slot.", "playerTaken"],
  ["Invalid player id provided, check URL.", "playerId"],
  ["Strict shared clients are not enabled.", "noShare"],
  [
    "No controller detected. A secondary display's viewer requires that display's controller.",
    "noController",
  ],
  ["Second screens are disabled on this server.", "noScreens"],
  ["The host compositor's outputs are not known yet.", "noOutputs"],
  [
    "The host compositor has a single output, so a second display has nothing to capture.",
    "oneOutput",
  ],
  ["The input system is not up yet.", "inputPending"],
  ["The X server cannot extend the desktop to fit this display.", "extend"],
  ["The compositor cannot move the primary output for this arrangement.", "arrange"],
  ["This display's name collides with another display's output.", "duplicateName"],
  ["The session compositor cannot add a screen for this display.", "addScreen"],
  ["The compositor cannot create an output for this display.", "createOutput"],
  [
    "The capture pipeline could not start for this display (encoder session or GPU resources exhausted).",
    "capture",
  ],
]);

export function disconnectText(reason, fallback) {
  if (!reason) return streamText("disconnected");
  if (
    /^(?:Session superseded by a new connection\. Reload to take over\.|Superseded by a new (?:controller )?connection(?: for this player slot)?\.|a new \S+ client connected connection killed)$/.test(
      reason,
    )
  ) {
    return streamText("superseded");
  }
  const slot = reason.match(/^Player slot (\d+) is not enabled\.$/);
  if (slot) return streamText("playerOff", { slot: slot[1] });
  const key = reasons.get(reason);
  return key ? streamText(key) : streamText(fallback, { reason });
}
