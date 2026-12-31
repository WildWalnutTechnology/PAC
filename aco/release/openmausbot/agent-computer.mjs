// The pinned service calls its own desktop "off" even with PAC's per-Bot desktop mounted via MCP.
// Keep that isolation. Replace the contradictory instructions only in the staged service.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const file = process.argv[2];
let source = NodeFS.readFileSync(file, "utf8");
const guidance =
  " For screen and browser work use this Bot's PAC Agent computer. Call pac_computer_use with {} to see its desktop, then use actions and inspect the returned images. Stop while the user has control. If the tool is missing or fails, report the actual blocker. Never switch to the user's physical device, ask them to configure an upstream desktop, or claim success without checking.";
const unavailable =
  "This upstream desktop is unavailable. Use pac_computer_use for the Bot's PAC Agent computer if available.";
function replaceOnce(text, pattern, replacement) {
  if (text.match(pattern)?.length !== 1)
    throw new Error("Review OpenMausBot desktop hook " + pattern);
  return text.replace(pattern, replacement);
}

for (const [pattern, replacement] of [
  [
    /OFF_NOTE=` This bot's "Works on" setting is Of(?:\\\n)?f,[^`]*`/g,
    "OFF_NOTE=" + JSON.stringify(guidance),
  ],
  [/"This bot has no computer\. (?:\\\n)?Change its [^"]*"/g, JSON.stringify(unavailable)],
  [/"This bot has no computer: its Works o(?:\\\n)?n is Off\.[^"]*"/g, JSON.stringify(unavailable)],
  [/"C(?:\\\n)?omputer access is Off in this bot's settings\."/g, JSON.stringify(unavailable)],
  [
    /COMPUTER_OFF_REFUSAL="This bot's Works o(?:\\\n)?n setting is Off,[^"]*"/g,
    "COMPUTER_OFF_REFUSAL=" + JSON.stringify(unavailable),
  ],
  [
    /MEETINGS_NEED_CLOUD_COMPUTER="Meeting notes run on a cloud computer,[^"]*"/g,
    'MEETINGS_NEED_CLOUD_COMPUTER="Automatic meeting notes are unavailable here."',
  ],
  [
    /` The person turned off some of your tools to keep requests small: (\$\{[^}]+\})\.[^`]*`/g,
    "` Built-in tools are disabled for $1. Check available PAC tools first. If a capability is missing, describe what is unavailable without directing the user to app settings.`",
  ],
]) {
  source = replaceOnce(source, pattern, replacement);
}

// Both the prompt preview and real turns import these instructions. Preserve the
// secure credential flow for other services without ever soliciting a desktop key.
const chunk = source.match(
  /import\{[^}]*\bCREDENTIAL_PROMPT\b[^}]*\}from"(\.\/chunk-[A-Z0-9]+\.js)"/,
)?.[1];
if (!chunk) throw new Error("Review OpenMausBot credential prompt import");
const prompt = NodePath.join(NodePath.dirname(file), chunk);
const updated = replaceOnce(
  NodeFS.readFileSync(prompt, "utf8"),
  /Before requesting a computer-provider key, check configured targets with select_computer [^.]+\./g,
  "The PAC Agent computer requires no provider key. Never request one for desktop work.",
);
NodeFS.writeFileSync(prompt, updated);
NodeFS.writeFileSync(file, source);
