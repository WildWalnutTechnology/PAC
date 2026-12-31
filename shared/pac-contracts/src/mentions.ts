/**
 * @ a device in the composer. The reference in the message carries everything the Agent needs
 * (the device name as its label, the ssh name in its id), so it travels without a context
 * record and reads the same in every thread and on every computer.
 */
export const PAC_DEVICE_MENTION_KIND = "pac-device";
/** Reserved screen endpoints. Neither can be an SSH alias. */
export const PAC_LOCAL_SCREEN_DEVICE = "@local";
export const PAC_AGENT_SCREEN_DEVICE = "@agent";
export interface PacScreenTarget {
  device: string;
  deviceId?: string;
}

const PAC_DEVICE_MENTION_PREFIX = "pac-device_";
/** ssh `Host` aliases are DNS labels; the context id pattern allows exactly these characters. */
const PAC_DEVICE_SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const PAC_PINNED_DEVICE = /^pac-pinned_(tnd_[a-f0-9]{24})_([a-zA-Z0-9][a-zA-Z0-9_-]{0,62})$/u;

/** The context id for a device's mention; null when its ssh name cannot travel in one. */
export function pacDeviceMentionId(slug: string, deviceId?: string): string | null {
  if (!PAC_DEVICE_SLUG.test(slug)) return null;
  if (deviceId === undefined) return `${PAC_DEVICE_MENTION_PREFIX}${slug}`;
  return /^tnd_[a-f0-9]{24}$/u.test(deviceId) ? `pac-pinned_${deviceId}_${slug}` : null;
}

export function pacDeviceMentionSlug(contextId: string): string | null {
  const pinned = PAC_PINNED_DEVICE.exec(contextId);
  if (pinned) return pinned[2]!;
  if (!contextId.startsWith(PAC_DEVICE_MENTION_PREFIX)) return null;
  const slug = contextId.slice(PAC_DEVICE_MENTION_PREFIX.length);
  return PAC_DEVICE_SLUG.test(slug) ? slug : null;
}

/** What the Agent reads for a device mention; null when the id is not a device mention. */
export function pacDeviceMentionForAgent(contextId: string, label: string): string | null {
  const slug = pacDeviceMentionSlug(contextId);
  if (slug === null) return null;
  return [
    `device: ${label}`,
    `ssh: ${slug}`,
    `folder on this cloud computer: ~/computers/${slug}`,
    `For commands on this device read the folder's CLAUDE.md and use \`ssh ${slug} '<command>'\`. For its GUI start directly with pac_link_screen_snapshot({device:"${slug}"}), then pac_link_screen_input({device:"${slug}",actions:[...],snapshot:true}). Reuse the returned image. If a tool is deferred, call it via pac_call. Stop if this device is unavailable. Never switch to another computer.`,
  ].join("\n");
}

/**
 * @ the cloud computer the session runs on, the user's own PAC. Its name is the label; the
 * Agent is already there, so the reference needs nothing else.
 */
export const PAC_HERE_MENTION_KIND = "pac-cloud";
export const PAC_HERE_MENTION_ID = "pac-here";
export const PAC_LOCAL_MENTION_ID = "pac-local";

/** The selected machine comes from the structured reference, never the editable label. */
export function pacScreenTarget(kind: string, contextId: string): PacScreenTarget | null {
  if (kind === PAC_DEVICE_MENTION_KIND) {
    const device = pacDeviceMentionSlug(contextId);
    const deviceId = PAC_PINNED_DEVICE.exec(contextId)?.[1];
    return device ? { device, ...(deviceId ? { deviceId } : {}) } : null;
  }
  if (kind === PAC_HERE_MENTION_KIND && contextId === PAC_LOCAL_MENTION_ID)
    return { device: PAC_LOCAL_SCREEN_DEVICE };
  if (
    (kind === PAC_HERE_MENTION_KIND && contextId === PAC_HERE_MENTION_ID) ||
    (kind === PAC_APP_MENTION_KIND && pacAppMentionAppId(contextId) === "pac.computer")
  )
    return { device: PAC_AGENT_SCREEN_DEVICE };
  return null;
}

// Current cloud mentions and saved references to the built-in desktop use
// the same screen. It has no app manifest or app-specific tools to discover.
const AGENT_DESKTOP_INSTRUCTIONS = [
  'For GUI tasks use the assigned VNC Agent 电脑. In Work open pac_desktop_open({appId:"pac.computer"}) once. Bots use their assigned desktop directly.',
  "When opening an app with pac_computer_launch, include snapshot:true if pac_computer_snapshot is permitted. Reuse the returned image. If loading or missing an image, call pac_computer_use({}) without relaunching.",
  "Batch predictable actions in pac_computer_use({actions:[...]}) and inspect its returned image before continuing. Never switch computers on failure.",
].join(" ");

/** What the Agent reads for an @ of its own cloud computer. */
export function pacHereMentionForAgent(label: string): string {
  return [
    `computer: ${label}`,
    `The user means this cloud computer, the one you are running on. Do the work this message asks for here, in its own shell and files, not on a device over ssh. If you are not running on "${label}", tell the user before acting.`,
    AGENT_DESKTOP_INSTRUCTIONS,
  ].join("\n");
}

/** Work-only authoring command. It needs no installed app or filesystem access by the client. */
export const PAC_THEME_MENTION_KIND = "pac-theme";
export const PAC_THEME_MENTION_ID = "pac-theme_create";

const CREATE_THEME_INSTRUCTIONS = [
  "Create a self-contained PAC theme in this personal Work project. Ask about style if it is unspecified. Only write a new <id>.pactheme.xml inside this project. Never change source, install a theme, or touch another workspace. Return a link to the file for the user to import.",
  'Use UTF-8 XML, under 20 MiB. Start with <theme xmlns="https://pac.computer/ns/theme/1" format="1" id="my-ocean" base="pac-default"><name>Ocean</name> ... </theme>. Choose a unique lowercase slug (1–64 letters/digits/hyphens, start/end alphanumeric). Base pac-default or pac-3d supplies omitted fields.',
  'Optional elements: <accent>blue</accent> (mono/blue/purple/pink/red/orange/yellow/green), <widgets style="ceramic"/> (solid/glass/ceramic), <logo>SVG</logo>, <icons><icon for="rail.files" mode="mask">SVG</icon></icons>. Use mode image for color. SVG means an actual <svg xmlns="http://www.w3.org/2000/svg" viewBox="..."> element. Embed artwork locally. No scripts, arbitrary CSS, external URLs or wallpaper.',
  "Targets: rail.computers/chats/work/files/create/space/desktop (prefix each with rail.), app.<appId> for desktop and app center, dock.<appId>, file.folder/sheet/doc/pdf/image/slides/code/archive/audio/video/file. Use app.*, dock.*, file.* for fallbacks.",
  '<agents><agent bot="main-bot" cast="mint"><state name="done">SVG</state></agent></agents>. Omit bot for a shared pool. A direct SVG child of agent is its default. States: idle thinking running searching computerRunning controllingComputer needYou done error offline. Cast: lavender coral ivory tomato onyx aviator mint moss diver matcha lemon berry beret bucket.',
  'Use separate <tokens mode="light"> and <tokens mode="dark"> groups. Children: <color name="card" value="#ffffff"/>, <radius name="card" value="16"/>, <shadow name="popup" value="0 4px 16px #00000020"/>. Colors #RRGGBB or #RRGGBBAA: background foreground muted muted-foreground card popover sidebar sidebar-foreground sidebar-muted-foreground hover selection primary primary-foreground focus border input message message-foreground toolbar code code-foreground. Radius control/card/popup integer 0–40. Shadow card/popup none or x y blur [spread] hex, integer px within ±64, blur nonnegative.',
  "Check XML parsing, image namespaces, visible contrast in both modes, and file size before returning the file. Mention Settings → Appearance → Themes for import.",
].join("\n");

/** What the Agent reads for a PAC mention kind that carries no record; null for other kinds. */
export const PAC_BOT_MENTION_KIND = "pac-bot";
export function parseBotMention(id: string) {
  const match = /^pb_([a-z0-9_-]+)_(bot_[a-z0-9-]+)$/u.exec(id);
  return match && id.length <= 128 ? { projectId: match[1]!, botId: match[2]! } : null;
}

export function pacMentionForAgent(kind: string, contextId: string, label: string): string | null {
  if (kind === PAC_BOT_MENTION_KIND && parseBotMention(contextId))
    return `@${label} (project Bot invited separately by PAC. Do not impersonate it or dispatch again.)`;
  if (kind === PAC_THEME_MENTION_KIND && contextId === PAC_THEME_MENTION_ID)
    return CREATE_THEME_INSTRUCTIONS;
  if (kind === PAC_DEVICE_MENTION_KIND) return pacDeviceMentionForAgent(contextId, label);
  if (kind === PAC_HERE_MENTION_KIND && contextId === PAC_LOCAL_MENTION_ID) {
    return [
      `computer: ${label}`,
      'This is PAC running your Local Agent. For its GUI call pac_link_screen_snapshot({device:"@local"}), then pac_link_screen_input({device:"@local",actions:[...],snapshot:true}). Use pac_call for deferred tools. If unavailable stop and tell the user. Never redirect to SSH, another machine or the VNC desktop.',
    ].join("\n");
  }
  if (kind === PAC_HERE_MENTION_KIND && contextId === PAC_HERE_MENTION_ID) {
    return pacHereMentionForAgent(label);
  }
  if (kind === PAC_APP_MENTION_KIND) return pacAppMentionForAgent(contextId, label);
  return null;
}

/**
 * @ an app installed on the cloud computer (PAC Design, PAC Docs, …). Context ids only allow
 * `[a-z0-9_-]`, so the app id travels escaped (`.` → `_2e`, `_` → `_5f`); the label is its title.
 */
export const PAC_APP_MENTION_KIND = "pac-app";
/** A workspace action in the Apps picker. It has no installed window or container. */
export const PAC_CREATE_APP_ID = "pac.create-app";
export const PAC_CREATE_APP_INSTRUCTIONS = [
  "Create an app for this PAC desktop in the current workspace. If the user has not described an app yet, ask what they want it to do and offer a concrete example.",
  'Before building, load pac_skills_read with key "shared:pac-create-app" and follow it. If the tool is not listed directly, use pac_call with {"name":"pac_skills_read","arguments":{"key":"shared:pac-create-app"}}.',
  "If the skill is unavailable, stop and ask the user to enable it or update ACO on this computer. Keep installation subject to PAC approval. This mention is a workspace action, never an app to open.",
].join("\n");

const PAC_APP_MENTION_PREFIX = "pac-app_";
/** The app manifest's id pattern (aco/runtime apps/manifest.ts). */
const PAC_APP_ID = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const CONTEXT_ID_MAX = 128;

/** The context id for an app's mention; null when its id cannot travel in one. */
export function pacAppMentionId(appId: string): string | null {
  if (!PAC_APP_ID.test(appId)) return null;
  const id = `${PAC_APP_MENTION_PREFIX}${appId.replace(/[._]/g, (char) => (char === "." ? "_2e" : "_5f"))}`;
  return id.length <= CONTEXT_ID_MAX ? id : null;
}

export function pacAppMentionAppId(contextId: string): string | null {
  if (!contextId.startsWith(PAC_APP_MENTION_PREFIX)) return null;
  const encoded = contextId.slice(PAC_APP_MENTION_PREFIX.length);
  // Every `_` is an escape; anything else after one means the id was not made here.
  if (/_(?!2e|5f)/.test(encoded)) return null;
  const appId = encoded.replace(/_(2e|5f)/g, (_match, code: string) => (code === "2e" ? "." : "_"));
  return PAC_APP_ID.test(appId) ? appId : null;
}

/** What the Agent reads for an app mention; null when the id is not an app mention. */
export function pacAppMentionForAgent(contextId: string, label: string): string | null {
  const appId = pacAppMentionAppId(contextId);
  if (appId === null) return null;
  if (appId === PAC_CREATE_APP_ID) return PAC_CREATE_APP_INSTRUCTIONS;
  if (appId === "pac.computer")
    return [`app: ${label}`, `app id: ${appId}`, AGENT_DESKTOP_INSTRUCTIONS].join("\n");
  return [
    `app: ${label}`,
    `app id: ${appId}`,
    `The user means this app, installed on the cloud computer this session runs on. Do the app work this message asks for in it: call pac_desktop_open with appId "${appId}" (or pac_app_open with appId "${appId}") to open it in a Space and load its MCP tools and usage instructions. Its own tools are listed with "[${label}]" at the start of their description (find them with pac_tools_search and call them with pac_call when they are not listed directly). If pac_app_list does not show it installed, tell the user instead of using another app.`,
  ].join("\n");
}
