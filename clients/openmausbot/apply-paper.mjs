import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const here = import.meta.dirname;
const work = NodeFS.realpathSync(process.argv[2]);
if (work === NodePath.join(here, "upstream")) throw new Error("Use an exported work tree");
// Git otherwise skips paths when the export is inside another checkout.
const applied = NodeChildProcess.execFileSync(
  "git",
  ["apply", "--numstat", "--apply", NodePath.join(here, "ui-backports.patch")],
  {
    cwd: work,
    env: { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: NodePath.dirname(work) },
    encoding: "utf8",
  },
);
if (applied.trim().split("\n").length !== 5) throw new Error("Incomplete OpenMausBot UI backports");
const edit = (file, pattern, replacement) => {
  const path = NodePath.join(work, file);
  const input = NodeFS.readFileSync(path, "utf8");
  const output = input.replace(pattern, replacement);
  if (output === input) throw new Error("Upstream changed, review " + file);
  NodeFS.writeFileSync(path, output);
};

// Drop the upstream event sender (including its dynamic SDK import) before bundling.
// The same module owns the welcome flow's email gate, which must survive.
edit(
  "src/lib/analytics.ts",
  /^[\s\S]*?import type \{ CaptureResult, PostHog \} from "posthog-js";[\s\S]*?(?=const GATE_KEY = "omb-email-gate";)/,
  `export { setLocalUsageChoice as setAnalyticsEnabled } from "./usage-data";
export const analyticsEnabled = () => false;
export const initAnalytics = () => Promise.resolve();
export function track(_event: string, _props?: Record<string, unknown>) {}
export const analyticsSurface = (): "local" | "server" => "server";

`,
);
// Don't run timing listeners or fetch connected apps, sessions and device counts for a snapshot.
edit("src/App.tsx", 'import { useUsageSnapshot } from "@/hooks/use-usage-snapshot";\n', "");
edit("src/App.tsx", "  useUsageSnapshot();\n", "");
edit("src/App.tsx", 'import { useAppLoadSignal } from "@/lib/app-load";\n', "");
edit("src/App.tsx", "function AppLoadSignal() {\n  useAppLoadSignal();\n  return null;\n}\n", "");
edit("src/App.tsx", "        <AppLoadSignal />\n", "");
edit("src/App.tsx", 'import { initAnalytics } from "@/lib/analytics";\n', "");
edit("src/App.tsx", "  useEffect(() => {\n    initAnalytics();\n  }, []);\n", "");

NodeFS.cpSync(
  NodePath.join(here, "../packages/pac-mascot/src/cast"),
  NodePath.join(work, "src/pac-mascot/cast"),
  {
    recursive: true,
  },
);
NodeFS.cpSync(
  NodePath.join(here, "../packages/pac-mascot/src/portrait"),
  NodePath.join(work, "src/pac-mascot/portrait"),
  {
    recursive: true,
  },
);
for (const file of ["portraits.ts", "casts.ts", "avatarLooks.ts", "homeLook.ts", "playback.ts"]) {
  NodeFS.copyFileSync(
    NodePath.join(here, "../packages/pac-mascot/src", file),
    NodePath.join(work, "src/pac-mascot", file),
  );
}
NodeFS.copyFileSync(
  NodePath.join(here, "../../shared/pac-contracts/src/botAppearance.ts"),
  NodePath.join(work, "src/pac-mascot/appearance.ts"),
);
NodeFS.copyFileSync(
  NodePath.join(here, "PacAvatar.tsx"),
  NodePath.join(work, "src/components/PacAvatar.tsx"),
);
NodeFS.copyFileSync(
  NodePath.join(here, "PacPortraitPicker.tsx"),
  NodePath.join(work, "src/components/PacPortraitPicker.tsx"),
);
NodeFS.copyFileSync(
  NodePath.join(here, "PacChrome.tsx"),
  NodePath.join(work, "src/components/PacChrome.tsx"),
);
// PAC terminology and Chinese for strings upstream has not translated yet.
const zhPath = NodePath.join(work, "src/locales/zh.json");
const english = JSON.parse(NodeFS.readFileSync(NodePath.join(work, "src/locales/en.json"), "utf8"));
const added = JSON.parse(NodeFS.readFileSync(NodePath.join(here, "zh.json"), "utf8"));
for (const key of Object.keys(added))
  if (!(key in english)) throw new Error("Upstream dropped the string " + key);
NodeFS.writeFileSync(
  zhPath,
  JSON.stringify({ ...JSON.parse(NodeFS.readFileSync(zhPath, "utf8")), ...added }, null, 2),
);

// Load PAC additions into a disposable export. Existing upstream translations take
// priority unless the source was untranslated or lost a required placeholder.
edit(
  "src/locales/index.ts",
  '  ja: () => import("./ja.json"),',
  '$&\n  sv: () => import("./sv.json"),',
);
edit("src/locales/index.ts", '  ja: "ja",', '$&\n  sv: "sv",');
edit("src/lib/i18n.ts", /^/, 'import { normalizedBotTag } from "../components/PacLabels";\n');
edit(
  "src/lib/i18n.ts",
  "let candidate = tag.toLowerCase();",
  "let candidate = normalizedBotTag(tag);",
);
edit(
  "src/locales/index.ts",
  '  { code: "ja", label: "日本語" },',
  '$&\n  { code: "sv", label: "Svenska" },',
);
// The exported source and ACO's prebuilt server must recognize the same Swedish
// labels before allowing a saved step. Neither should depend on the active locale.
const screenWords = JSON.parse(
  NodeFS.readFileSync(
    NodePath.join(here, "../../shared/pac-contracts/src/botScreenWords.sv.json"),
    "utf8",
  ),
);
for (const table of ["FINAL_ACTIONS", "SECRET_FIELDS"]) {
  edit(
    "server/saved-steps/screen-words.ts",
    "export const " + table + ": Readonly<Record<string, LanguageWords>> = {",
    "$&\n  sv: { words: " + JSON.stringify(screenWords[table]) + " },",
  );
}
const tokens = (text) => (text.match(/\{\w+\}/g) ?? []).sort().join(",");
for (const file of NodeFS.readdirSync(NodePath.join(here, "locales"))) {
  if (!file.endsWith(".json")) continue;
  const path = NodePath.join(work, "src/locales", file);
  const pack = file === "sv.json" ? {} : JSON.parse(NodeFS.readFileSync(path, "utf8"));
  const extra = JSON.parse(NodeFS.readFileSync(NodePath.join(here, "locales", file), "utf8"));
  for (const [id, value] of Object.entries(extra)) {
    if (!Object.hasOwn(english, id) || !value || tokens(value) !== tokens(english[id])) {
      throw new Error("Review Bot translation " + file + " " + id);
    }
    if (!pack[id] || pack[id] === english[id] || tokens(pack[id]) !== tokens(english[id]))
      pack[id] = value;
  }
  NodeFS.writeFileSync(path, JSON.stringify(pack, null, 2));
}

// Correct only the reviewed upstream wording. An upstream edit takes precedence.
const corrections = JSON.parse(
  NodeFS.readFileSync(NodePath.join(here, "locale-corrections.json"), "utf8"),
);
for (const [language, entries] of Object.entries(corrections)) {
  const path = NodePath.join(work, "src/locales", language + ".json");
  const pack = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  for (const [id, { from, to }] of Object.entries(entries)) {
    if (!Object.hasOwn(english, id) || !to.trim() || tokens(to) !== tokens(english[id])) {
      throw new Error("Review Bot correction " + language + " " + id);
    }
    if (pack[id] === from) pack[id] = to;
  }
  NodeFS.writeFileSync(path, JSON.stringify(pack, null, 2));
}

// Older ACO instances only report the namespace error as a nested CLI failure.
edit("src/lib/plain-error.ts", /^/, 'import { pacLabel } from "../components/PacLabels";\n');
edit(
  "src/lib/plain-error.ts",
  "  const tooLargeFor = requestTooLargeModel(raw);",
  `  if (/bwrap: setting up [ug]id map: (Permission denied|Operation not permitted)/i.test(raw))
    return pacLabel("The Bot sandbox could not start. Ask the cloud computer administrator to check bubblewrap and AppArmor permissions before retrying.");
  const tooLargeFor = requestTooLargeModel(raw);`,
);

// The local vault belongs to ACO. External password managers retain their own grants.
const vault = "src/components/VaultSettings.tsx";
const secretForms = "src/components/VaultSecretForms.tsx";
edit(vault, ", and anything added starts kept to it", "");
edit(vault, /^  const (?:scopedBots|newItemBots): .*\n/gm, "");
edit(vault, /^  const \[(?:addBots|editBots|more), .*\n/gm, "");
edit(vault, "setEditBots(login.bots); ", "");
edit(vault, "bots: editBots, ", "");
edit(vault, "scopedBots ?? addBots", '"all"');
edit(vault, "                  setAddBots(newItemBots);\n", "");
edit(vault, /^ +<LoginBotPicker value=\{editBots\} .*\n/m, "");
edit(vault, /^ +\{!scopedBots && <LoginBotPicker .*\n/m, "");
edit(vault, /fixedBots=\{scopedBots\}/g, 'fixedBots="all"');
edit(secretForms, "secret ? undefined : fixedBots", "secret?.bots ?? fixedBots");
edit(secretForms, "value, bots: who", "value");
edit(vault, "Card, LearnMore, SETTINGS_INPUT", "Card, SETTINGS_INPUT");
edit(
  vault,
  /footnote=\{member \? undefined : <>\{t\("settings.vault.limitsShort"\).*$/m,
  'footnote={botId && !member ? t("settings.vault.intro") : undefined}>',
);

// The Bot card's temporary delivery expires. The entry kept by ACO remains shared.
const sharing = JSON.parse(NodeFS.readFileSync(NodePath.join(here, "vault.json"), "utf8"));
for (const [language, hint] of Object.entries(sharing)) {
  const path = NodePath.join(work, "src/locales", language + ".json");
  const pack = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  for (const key of [
    "settings.vault.intro",
    "settings.vault.subtitle",
    "settings.vault.secret.private",
    "logins.private",
  ]) {
    if (!(key in english)) throw new Error("Upstream dropped the string " + key);
    pack[key] = hint.shared;
  }
  // LoginForm already shows the sharing scope. Both sign-in cards also need the same
  // disclosure about password access, regardless of the Bot's browser profile.
  for (const key of ["signIn.save.note", "signIn.save.noteShared"]) {
    if (!(key in english)) throw new Error("Upstream dropped the string " + key);
    pack[key] = hint.login;
  }
  for (const mode of ["ref", "file"]) {
    const key = "secretCard." + mode;
    if (!(key in english)) throw new Error("Upstream dropped the string " + key);
    pack[key] = hint.shared + " " + hint[mode];
  }
  NodeFS.writeFileSync(path, JSON.stringify(pack, null, 2));
}

// Validate the final copy, including the shared-vault wording, against the shipped English.
const localesDir = NodePath.join(work, "src/locales");
const reference = JSON.parse(NodeFS.readFileSync(NodePath.join(localesDir, "en.json"), "utf8"));
for (const file of NodeFS.readdirSync(localesDir)) {
  if (!file.endsWith(".json") || file === "source-hashes.json" || file === "en.json") continue;
  if (!Object.hasOwn(sharing, file.slice(0, -5))) throw new Error("Missing vault copy in " + file);
  const pack = JSON.parse(NodeFS.readFileSync(NodePath.join(localesDir, file), "utf8"));
  const arrow = file === "fa.json" ? " ← " : " → ";
  const mcpPath = pack["sidebar.nav.apps"] + arrow + pack["connectors.tab.mcp"];
  // RoutineCalendarPage indexes this space-separated label by getDay(), starting on Sunday.
  const days = pack["routines.interval.dayChips"]?.split(" ");
  if (days?.length !== 7 || days.includes("")) throw new Error("Review weekday labels in " + file);
  for (const [id, source] of Object.entries(reference)) {
    const text = pack[id];
    if (typeof text !== "string" || !text.trim() || tokens(text) !== tokens(source)) {
      throw new Error("Incomplete Bot translation " + file + " " + id);
    }
    if (source.includes("Apps → MCP servers") && !text.includes(mcpPath)) {
      throw new Error("MCP sign-in path does not match the menu in " + file + " " + id);
    }
  }
}

edit(
  "src/components/Avatar.tsx",
  /function MausAvatarComponent\([\s\S]*?(?=export const MausAvatar =)/,
  'import { MausAvatarComponent } from "./PacAvatar";\n',
);
// The Bot panel uses the PAC face. Drop the old renderer's private helpers with it.
const avatar = "src/components/Avatar.tsx";
edit(avatar, "export type MausAvatarProps = {", "$&\n  pacBotId?: string;\n  pacPreview?: string;");
edit(avatar, /const POINTER_GAZE = [\s\S]*?(?=const roomGradients =)/, "");
edit(avatar, "  useImperativeHandle,\n  useRef,\n", "");
edit(avatar, "CHROME_EYES, CHROME_GRADIENT, MAUS_COLORS, ", "");
edit(avatar, "CursorAvatar, type CursorAvatarHandle", "type CursorAvatarHandle");
edit(avatar, "mascotBodyColorSchema, mascotFaceInk, mascotMaterialSchema, ", "");
edit(avatar, "isCarvedBody, type BotBodyId", "type BotBodyId");
edit(
  avatar,
  /^import \{ (?:ACTIVE_STATES|MOTION_FACE|MASCOT_BODIES|engineBody|CarvedAvatar|ObjectAvatar|steelBodyImage)\b.*\n/gm,
  "",
);
// The persisted body identifies one PAC character. A seasonal skin must not swap it.
edit(
  "src/components/Avatar.tsx",
  'import { useFestivalDress, wornBody } from "@/lib/festival-dress";\n',
  "",
);
edit("src/components/Avatar.tsx", "  const festival = useFestivalDress();\n", "");
edit(
  "src/components/Avatar.tsx",
  "    avatarUrl?: string | null;",
  "    id?: string;\n    threadId?: string;\n$&",
);
edit(
  "src/components/Avatar.tsx",
  "        {...mascotProps}",
  "        pacBotId={bot.id}\n        pacThreadId={bot.threadId}\n$&",
);
edit(
  "src/components/Sidebar.tsx",
  "          state={stateForBot({ ...bot, messages: visible })}",
  `          pacThreadId={workingThreadId(bot)}
          state={waiting || working ? (waiting ? "curious" : "working") : stateForBot({ ...bot, messages: visible })}`,
);
edit(
  "src/components/Avatar.tsx",
  'Omit<MausAvatarProps, "color" | "gradient"> & {',
  "$&\n  pacThreadId?: string;",
);
edit(
  "src/components/Avatar.tsx",
  "wornBody(bot.mascotBody, bot.color, festival)",
  "bot.mascotBody",
);

// Only PAC portraits (matte) use the legacy expression and job-title heuristics.
edit(
  "src/lib/mascot.ts",
  "  mascotExpression?: string | null;",
  "  mascotMaterial?: string | null;\n$&",
);
edit(
  "src/lib/mascot.ts",
  "  const pinned = normalizeState(bot.mascotExpression);",
  '  const portrait = bot.mascotMaterial === "matte";\n  const pinned = portrait ? normalizeState(bot.mascotExpression) : null;',
);
edit(
  "src/lib/mascot.ts",
  '  if (last?.kind === "options") return "curious";',
  '$&\n  if (!portrait) return "idle";',
);

// PAC's visible sidebar owns playback while the embedded roster reports the live pose.
for (const file of ["Sidebar", "SidebarTiles", "PinnedCircleThreads", "SidebarPhoneHero"]) {
  const path = "src/components/" + file + ".tsx";
  if (file !== "Sidebar") edit(path, /^/, 'import { pacRoster } from "./PacChrome";\n');
  edit(
    path,
    /animated=\{(beat \|\| working \|\| noticing|Boolean\(bot.busy\))\}/,
    "animated={!pacRoster && ($1 || !bot.avatarUrl)}",
  );
}
edit(
  "src/components/ChatFindBar.tsx",
  '<div className="w-full px-3 pb-2 sm:px-5"',
  '<div data-pac-chat-find="" className="w-full px-3 pb-2 sm:px-5"',
);
edit(
  "src/components/ChatView.tsx",
  "const headerAnimated = headerBeat || busy;",
  "const headerAnimated = headerBeat || busy || !bot.avatarUrl;",
);

// Keep upstream's upload, framing, reset and keyboard handling, with a single grid per PAC style.
const avatarEditor = "src/components/bot-panel/AvatarEditorCard.tsx";
const profileAvatar = "src/components/BotProfileAvatarCard.tsx";
const welcomeAvatar = "src/components/MausBotCustomize.tsx";
for (const file of [avatarEditor, profileAvatar]) {
  edit(file, /, generating\b|, generate\b/g, "");
  edit(file, "RESET_MASCOT_PATCH, ", "");
  edit(file, "const { fileRef,", "const editor = useLookEditor(bot, onPatch);\n  const { fileRef,");
  edit(
    file,
    /disabled=\{busy\}(?=\s+onClick=\{\(\) => onPatch\(RESET_MASCOT_PATCH\))/,
    "disabled={busy || editor.saving}",
  );
  edit(
    file,
    "onClick={() => onPatch(RESET_MASCOT_PATCH)}",
    file === avatarEditor
      ? 'onClick={() => { setTab("bot"); void editor.reset(); }}'
      : "onClick={() => void editor.reset()}",
  );
}
// The visible upload button opens the same picker. Avoid a second, unnamed tab stop.
for (const file of [avatarEditor, profileAvatar]) {
  edit(file, 'accept="image/png,image/jpeg,image/gif,image/webp"', "$& hidden tabIndex={-1}");
}
// Reset is a separate action, outside the mutually exclusive avatar choices.
edit(
  avatarEditor,
  "<div ref={tabsRef}",
  '<div role="group" aria-label={t("botPanel.avatar.edit")} ref={tabsRef}',
);
edit(avatarEditor, 'role="tab"\n            aria-selected=', "aria-pressed=");
edit(avatarEditor, '[aria-selected="true"]', '[aria-pressed="true"]');
edit(avatarEditor, "ChevronDown, ", "");
edit(avatarEditor, "AvatarEditorCard({ bot, activeState,", "AvatarEditorCard({ bot,");
edit(
  avatarEditor,
  /import \{ isPlaceId \}[\s\S]*?(?=import \{ AvatarFraming)/,
  `import type { LocaleKey } from "@/locales";
import type { MausState } from "@/lib/mascot";
import type { Bot } from "@/state/store";
import { PacLookPicker, useLookEditor } from "../PacPortraitPicker";
import { pacLabel } from "../PacLabels";
`,
);
edit(
  avatarEditor,
  /import \{ MascotFaceColorPicker \}[\s\S]*?(?=const IMAGE_CROPS)/,
  `export type AvatarEditorTab = "bot" | "upload";

const TABS: ReadonlyArray<readonly [AvatarEditorTab, LocaleKey]> = [
  ["bot", "botPanel.avatar.tabBot"],
  ["upload", "botPanel.avatar.tabUpload"],
];

`,
);
edit(avatarEditor, /  const pickMascot = [\s\S]*?(?=  const onKeyDown =)/, "");
edit(
  avatarEditor,
  "{t(label)}",
  '{id === "bot" && editor.style === "card" ? pacLabel("Portraits") : t(label)}',
);
edit(
  avatarEditor,
  /\{tab === "bot" && \([\s\S]*?(?=\{tab === "upload" && \()/,
  `{tab === "bot" && <PacLookPicker editor={editor} busy={busy} />}

        `,
);

edit(
  profileAvatar,
  /import \{\n  PICKABLE_STATES,[\s\S]*?(?=import \{ AvatarFraming)/,
  `import type { MausMotion, MausState } from "@/lib/mascot";
import { BOT_AVATAR_CROPS } from "../../shared/bot-avatar";
import { BotAvatar } from "./Avatar";
import { PacLookPicker, useLookEditor } from "./PacPortraitPicker";
`,
);
edit(profileAvatar, /import \{ bodyName,[\s\S]*?(?=export function BotProfileAvatarCard)/, "\n");
edit(
  profileAvatar,
  /\{crop === "mascot" && \([\s\S]*?(?=\{error && <div role="alert")/,
  '{crop === "mascot" && <PacLookPicker editor={editor} busy={busy} />}\n\n        ',
);
edit(profileAvatar, /\nfunction BodyButton\([\s\S]*$/, "");

edit(
  welcomeAvatar,
  /^import \{ useState,[\s\S]*?(?=import type \{ AvatarPatch)/,
  `import type { RefObject } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile";
import { PacLookPicker, useLookEditor } from "./PacPortraitPicker";
`,
);
edit(welcomeAvatar, /^  const (?:\[generating|shape =).*\n/gm, "");
edit(
  welcomeAvatar,
  /<span className=\{LABEL\}>\{t\("onboarding.bot.color"\)\}[\s\S]*?(?=<div className="flex flex-wrap items-center gap-1.5 text-)/,
  `<span className={LABEL}>{t("mausbotWelcome.look")}</span>
        <PacLookPicker editor={editor} busy={image.busy} />
      </div>
      <div>
        `,
);
edit(welcomeAvatar, "image, onName, onPatch }", "image, onName, onPatch, look, onLook }");
edit(welcomeAvatar, "  preview: Bot;", "$&\n  look?: string;\n  onLook: (look: string) => void;");
edit(
  welcomeAvatar,
  "  const picture =",
  "  const editor = useLookEditor(preview, onPatch, look, onLook);\n  const picture =",
);
const welcome = "src/components/MausBotWelcome.tsx";
edit(
  welcome,
  /^/,
  'import { saveLook } from "./PacPortraitPicker";\nimport { pacLabel } from "./PacLabels";\n',
);
edit(
  welcome,
  "  const [draft, setDraft]",
  "  const [look, setLook] = useState<string>();\n  const [lookFailed, setLookFailed] = useState(false);\n$&",
);
edit(welcome, "<BotAvatar bot={preview}", "$& pacPreview={look}");
edit(
  welcome,
  "<MausBotCustomize preview={preview}",
  `{lookFailed && <div role="alert">{pacLabel("Could not save avatar. Try again.")}</div>}
              $& look={look} onLook={setLook}`,
);
edit(welcome, "const choose = (add: boolean) => {", "const choose = async (add: boolean) => {");
edit(
  welcome,
  "    const patch = welcomePatch",
  `    if (look && !(await saveLook(bot.id, look))) {
      setLeaving(false);
      setLookFailed(true);
      setEditing(true);
      return;
    }
$&`,
);
edit(
  welcomeAvatar,
  /\s*<span aria-hidden="true" className="text-ink-tertiary">·<\/span>\s*<button type="button" data-mausbot-welcome-generate=""[\s\S]*?<\/button>/,
  "",
);
edit(welcomeAvatar, /\s*\{generating && \([\s\S]*?\)\}/, "");
NodeFS.appendFileSync(
  NodePath.join(work, "src/styles.css"),
  "\n" + NodeFS.readFileSync(NodePath.join(here, "paper.css"), "utf8"),
);
const icons = NodePath.join(here, "../web/public");
for (const size of [192, 512]) {
  NodeFS.copyFileSync(
    NodePath.join(icons, "icon-" + size + "x" + size + ".png"),
    NodePath.join(work, "public/app-icon-" + size + ".png"),
  );
}
NodeFS.copyFileSync(
  NodePath.join(icons, "apple-touch-icon.png"),
  NodePath.join(work, "public/apple-touch-icon.png"),
);
const png = NodeFS.readFileSync(NodePath.join(icons, "icon-192x192.png"), "base64");
NodeFS.writeFileSync(
  NodePath.join(work, "public/app-icon.svg"),
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><image width="192" height="192" href="data:image/png;base64,' +
    png +
    '"/></svg>',
);
for (const file of ["index.html", "public/manifest.webmanifest"]) {
  edit(file, /(?:Open)?MausBot/g, "PAC Bot");
}
edit("public/manifest.webmanifest", /"\//g, '"./');
for (const file of ["AboutDialog", "settings/SettingsNav"]) {
  edit("src/components/" + file + ".tsx", 'src="/app-icon.svg"', 'src="./app-icon.svg"');
}
edit("src/lib/brand.ts", 'PRODUCT_NAME = "MausBot"', 'PRODUCT_NAME = "PAC Bot"');
edit("src/components/MausBotCustomize.tsx", /"MausBot"/g, '"PAC Bot"');

// Over a tunnel the shared chunks otherwise take many batches of HTTP/1.1 requests.
// Group the chat's static imports only. Older desktop clients replace one index stylesheet.
edit(
  "vite.config.ts",
  "manualChunks(id) {",
  `$&
          if (id.endsWith("/src/styles.css") || (id.includes("/src/pac-mascot/") && id.endsWith(".css"))) return "index";
          if (id.endsWith("/src/App.tsx")) return "pac-chat";`,
);
// Electron redirects the ACO entry to a bundled file. A chunk importing it back
// uses the bundle URL, so Chromium can execute main.tsx twice in the same frame.
edit(
  "vite.config.ts",
  "entryPages()]",
  `entryPages(), {
    name: "pac-single-entry",
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter(chunk => chunk.type === "chunk");
      const entry = chunks.find(chunk => chunk.isEntry && chunk.name === "index");
      if (!entry) this.error("Missing BOTS entry");
      for (const chunk of chunks) {
        if (chunk.imports.includes(entry.fileName) || chunk.dynamicImports.includes(entry.fileName)) {
          this.error(chunk.fileName + " imports the BOTS entry again");
        }
      }
    },
  }]`,
);

// The embedded web client and ACO share HTTP/SSE. ACO deliberately rejects socket upgrades.
edit("src/lib/live-events.ts", "!overrides.createEventSource && isDirectWebBrowser()", "false");
edit("src/lib/live-events.ts", "isDirectWebBrowser, websocketEvents", "websocketEvents");
// The iOS keyboard and an expanding composer resize the viewport even when
// the last message stays the same size. Use the existing reader-follow state.
edit(
  "src/lib/bottom-follow.ts",
  "    observer.observe(transcript);",
  `    observer.observe(transcript);
    if (scroller.ownerDocument?.documentElement.hasAttribute("data-pac-phone")) observer.observe(scroller);`,
);
edit(
  "src/lib/language-preference.ts",
  "let sessionChoice: string | null | undefined;",
  'let sessionChoice: string | null | undefined = new URLSearchParams(globalThis.location?.search).get("pacLocale") || undefined;',
);
// The first embedded page only needs the latest messages. Use the store's held-tail
// loader to prepend history after paint, keeping cursor replay and normal paging intact.
// Keep the original path for takeFirstSnapshot's check that the requested Bot still matches.
const openingQuery = "messages=32&tail=4";
const desktopOpeningQuery = "messages=32&tail=2";
NodeFS.copyFileSync(
  NodePath.join(here, "PacOpening.ts"),
  NodePath.join(work, "src/lib/PacOpening.ts"),
);
edit(
  "src/state/first-snapshot.ts",
  'import { serverFetch } from "../lib/relay-server";',
  'import { desktopOpening, openingFetch } from "../lib/PacOpening";',
);
edit("src/lib/shared-session.ts", /^/, 'import { openingFetch } from "./PacOpening";\n');
edit("src/lib/shared-session.ts", "readSessionState()", "readSessionState(openingFetch)");
// Keep the API helper's normal permission and error handling. Explicit
// refreshes, background reads and mutations never use the opening response.
edit("src/state/api.ts", /^/, 'import { openingModels } from "../lib/PacOpening";\n');
edit(
  "src/state/api.ts",
  "const res = await serverFetch(path, {",
  `const send = !writes && !background && path === "/api/instances" ? openingModels : serverFetch;
  const res = await send(path, {`,
);
// The sidebar needs the viewer's email, which the startup session already has.
edit("src/lib/default-bot.ts", /^/, 'import { readSharedSessionState } from "./shared-session";\n');
edit(
  "src/lib/default-bot.ts",
  'void api<{ email?: unknown }>("/api/auth/session", { timeoutMs: 10_000, background: true })',
  `const viewer = window.parent !== window && location.pathname.startsWith("/pac/omb/~s/")
    ? readSharedSessionState().then(state => ({ email: state.kind === "session" ? state.email : undefined }))
    : api<{ email?: unknown }>("/api/auth/session", { timeoutMs: 10_000, background: true });
  void viewer`,
);
// Initial config, reconnect and writes can all invalidate the session in one
// frame. Invalidate immediately, then refresh the displayed speaker once for
// the latest change. Explicit permission checks still run on every request.
edit(
  "src/lib/cloud-guest.ts",
  "if (reactorListeners.size > 0) void refreshReactor();",
  `const generation = ++reactorGeneration;
      setTimeout(() => {
        const latest = () => {
          if (generation === reactorGeneration && reactorListeners.size > 0) void refreshReactor();
        };
        if (reactorRead) void reactorRead.then(latest, latest);
        else latest();
      }, 16);`,
);
edit(
  "src/lib/cloud-guest.ts",
  "reactorRead ??= read(true).then(applyReactor).finally(() => { reactorRead = null; });",
  "if (!reactorRead) void refreshReactor();",
);
// Let the browser start both reads while parsing the entry bundle. Relative URLs
// keep the hints inside this document's session. Unsupported browsers fetch normally.
edit(
  "index.html",
  "<head>",
  `<head>
    <script>
      (() => {
        if (parent === window || !location.pathname.startsWith("/pac/omb/~s/")) return;
        const params = new URLSearchParams(location.search);
        if (params.has("pacStart")) return;
        let bot = params.get("bot") || params.get("pacResume");
        try {
          bot ||= localStorage.getItem("openmausbot.lastConversation.v1")?.trim();
        } catch {}
        const snapshot = "./api/bots?${openingQuery}" + (bot ? "&open=" + encodeURIComponent(bot) : "");
        for (const href of ["./api/auth/session", snapshot]) {
          const link = document.createElement("link");
          link.rel = "preload";
          link.as = "fetch";
          link.crossOrigin = "anonymous";
          link.href = href;
          document.head.append(link);
        }
      })();
    </script>`,
);
edit(
  "src/state/first-snapshot.ts",
  "const response = serverFetch(path,",
  `const openingPath = typeof window !== "undefined" && window.parent !== window
    ? path.replace("messages=" + MESSAGE_PAGE_SIZE + "&tail=" + SNAPSHOT_TAIL, desktopOpening ? "${desktopOpeningQuery}" : "${openingQuery}")
    : path;
  const response = openingFetch(openingPath,`,
);
edit(
  "src/state/chat-snapshot.ts",
  "if (!shortHeld(owner) || filled.has(owner.threadId)) break;",
  `if (started && typeof window !== "undefined" && window.parent !== window) break;
    $&`,
);
// The initial automatic backfill needs just the page above the visible
// rows. Scrolling, a saved reading position and branch changes still ask for
// the full 200-message page with the original cursor and generation.
edit(
  "src/state/store.tsx",
  '{ type: "loadOlderMessages"; threadId: string }',
  '{ type: "loadOlderMessages"; threadId: string; prefetch?: boolean }',
);
edit(
  "src/state/held-tails.ts",
  'dispatch({ type: "loadOlderMessages", threadId });',
  'dispatch({ type: "loadOlderMessages", threadId, prefetch: !moved.has(threadId) });',
);
edit("src/state/message-history.ts", /^/, 'import { desktopOpening } from "../lib/PacOpening";\n');
edit(
  "src/state/message-history.ts",
  "  void api<{ messages: Message[]; hasMore?: boolean }>(",
  `  const limit = desktopOpening && action.prefetch && owner && owner.messages.length >= 32 &&
    readTranscriptPosition(owner.id + ":" + owner.threadId)?.atEnd !== false ? 32 : MESSAGE_PAGE_SIZE;
$&`,
);
edit(
  "src/state/message-history.ts",
  "messages?limit=${MESSAGE_PAGE_SIZE}&before=",
  "messages?limit=${limit}&before=",
);
// Start the real session check alongside the first snapshot. A translated locale
// chunk and the optional brand file can each cost another round trip over SSH.
edit("src/main.tsx", /^/, 'import { readSharedSessionState } from "./lib/shared-session";\n');
edit(
  "src/main.tsx",
  "if (withTheApp) startFirstSnapshot();",
  `$&
const openingSession = withTheApp ? readSharedSessionState() : null;`,
);
edit(
  "src/main.tsx",
  "const session = await readSessionState();",
  "const session = await (openingSession ?? readSessionState());",
);
edit(
  "src/main.tsx",
  "void Promise.all([bootstrapBrand(), chooseRoot(), pageLanguage]).then(([, root]) => {",
  `const branding = bootstrapBrand();
void Promise.all([window.parent === window ? branding : undefined, chooseRoot(), pageLanguage]).then(([, root]) => {`,
);
// Read the address before the link handler consumes it. The speculative snapshot and
// hydration must ask for the same Bot, even when third-party storage is blocked.
edit(
  "src/lib/last-conversation.ts",
  "export function readLastConversation(): string | null {",
  `const address = new URLSearchParams(globalThis.location?.search);
let initialBot = address.get("bot") || address.get("pacResume");
$&
  if (initialBot) return initialBot;`,
);
edit(
  "src/lib/last-conversation.ts",
  "export function rememberConversation(id: string): void {",
  "$&\n  initialBot = null;",
);
// Reuse the app's normal link resolution (including thread permissions and missing links).
edit(
  "src/hooks/use-external-chat-links.ts",
  "import { takeThreadLinkFromLocation }",
  "import { takeThreadLinkFromLocation, threadRefUrl }",
);
edit(
  "src/hooks/use-external-chat-links.ts",
  "return window.ogb?.onChatLink?.(setLink);",
  `const unsubscribe = window.ogb?.onChatLink?.(setLink);
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.source !== "pac") return;
      const { type, bot, thread } = event.data;
      if (typeof bot !== "string") return;
      if (type === "open-bot") setLink("openmausbot://bot/" + encodeURIComponent(bot));
      if (type === "open-thread" && typeof thread === "string") setLink(threadRefUrl({ botId: bot, threadId: thread }));
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      unsubscribe?.();
    };`,
);
edit(
  "src/state/snapshot-navigation.ts",
  /const resumed = resumeId && .*?;\n  return selectedId .*?;/,
  `const resumed = bots.find((bot) => bot.id === resumeId && !bot.hidden);
  return selectedId && known(selectedId) ? selectedId : (resumed ?? bots.find((bot) => !bot.hidden))?.id ?? "";`,
);
// Post the actual selection after hydration, including when localStorage is unavailable.
// Room chats never inherit the previous private bot's desktop.
edit(
  "src/state/store.tsx",
  "if (state.selectedId) rememberConversation(state.selectedId);\n  }, [state.selectedId]);",
  `if (state.selectedId) rememberConversation(state.selectedId);
  }, [state.selectedId]);
  const pacSelection = state.bots.find((bot) => bot.id === state.selectedId);
  useEffect(() => {
    if (state.selectedId) window.parent.postMessage({
      source: "pac-omb", type: "selected", id: pacSelection?.id, name: pacSelection?.name, thread: pacSelection?.threadId
    }, "*");
  }, [pacSelection?.name, pacSelection?.id, pacSelection?.threadId, state.selectedId]);`,
);
// Reuse the bot palette's contrast-checked solid tone. Keep the upstream opt-out, other
// speakers, rich results and attachment-only rows outside the coloured text treatment.
edit(
  "src/components/ChatView.tsx",
  "import { userBubbleStyle }",
  "import { userBubbleStyle, userBubbleTone }",
);
edit(
  "src/components/ChatView.tsx",
  "() => (colorMine ? userBubbleStyle(bot.color) : undefined)",
  `() => {
    if (!colorMine || pacPhone) return;
    const { background, ink } = userBubbleTone(bot.color);
    return { ...userBubbleStyle(bot.color), "--pac-bubble-fill": background, "--pac-bubble-ink": ink };
  }`,
);
edit(
  "src/components/ChatView.tsx",
  'joinedCorners(user ? "end" : "start", join)',
  'cn(join.below && $&, join.above && (user ? "rounded-se-[6px]" : "rounded-ss-[6px]"))',
);
// The chat header ends with the Bot panel button, after New chat.
edit(
  "src/components/ChatView.tsx",
  /const computerButton = !phoneMenu && <button[\s\S]*?<\/button>;/,
  "const computerButton = null;",
);
edit(
  "src/components/ChatView.tsx",
  "{!inForkPanel && <NewThreadHeaderButton botId={bot.id} />}",
  '{!pacPhone && !inForkPanel && <NewThreadHeaderButton botId={bot.id} />}{!inForkPanel && <PacPanelToggle open={state.settingsOpen} setOpen={(open) => dispatch({ type: "toggleSettings", open })} />}',
);
edit(
  "src/components/ChatView.tsx",
  /^/,
  'import { pacEmbedded, pacPhone, PacPanelToggle } from "./PacChrome";\n',
);
edit("src/components/ChatView.tsx", /^/, 'import { PacRoutineSummary } from "./PacBotRoutines";\n');
edit(
  "src/components/ChatView.tsx",
  "{(advanced || remoteClient) && <BotActivityPicker bot={bot} />}",
  "{!routineExecution && !inForkPanel && <PacRoutineSummary botId={bot.id} />}\n      $&",
);
// Runs are background work. Keep reports and copied approvals in the conversation.
// Only named requests (sign-in, credentials) require opening the original card.
const runCard = "src/components/RoutineRunCard.tsx";
edit(runCard, 't("chat.automation.openRun")', 't("routines.run.review")');
edit(runCard, "{canOpen && (", "{canOpen && asking && line.copyOf && !message.card && (");
edit(
  runCard,
  "{onOpen && run.executionThreadId && (",
  '{onOpen && run.executionThreadId && (run.status === "waiting" || run.goalStatus === "needs-input") && (',
);
edit(
  runCard,
  'run.goalStatus === "needs-input" ? "routines.run.review"',
  'run.goalStatus === "needs-input" || run.status === "waiting" ? "routines.run.review"',
);
edit(runCard, /  const chipBorder = .*;\n/, "");
edit(
  runCard,
  /<span data-automation-badge .*?>\n/,
  '<span data-automation-badge className="flex min-w-0 items-center gap-1.5">\n',
);
edit(runCard, /      <span aria-hidden="true" data-automation-rule .*\n/, "");
edit(
  "src/components/ChatView.tsx",
  "prev?.automation?.runId !== m.automation.runId",
  "(prev?.automation?.runId !== m.automation.runId || (m.automation.needsYou && m.automation.copyOf && !m.card))",
);
edit(
  "src/components/ChatView.tsx",
  "(advanced || remoteClient) && awayFromMainThread",
  "!routineExecution && (advanced || remoteClient) && awayFromMainThread",
);
edit(
  "src/components/ChatView.tsx",
  /\{routineExecution && <div className="mx-5[^]*?\n      <\/div>\}/,
  `{routineExecution && <div data-pac-task-context className="mx-auto flex max-w-full items-center gap-2 px-4 text-[12px] text-ink-secondary">
        {canOpenResults && resultsThreadId && <button type="button" onClick={() => openThread(dispatch, { botId: bot.id, threadId: resultsThreadId }, store.state(), showThreads)} className="flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 hover:bg-raised hover:text-ink pointer-coarse:min-h-11">
          <span aria-hidden="true">←</span>{t("routines.results.back")}
        </button>}
        <span className="truncate py-1" title={routineExecution.routineName}>{t("routines.executionDetails", { name: routineExecution.routineName })}</span>
      </div>}`,
);
edit(
  "src/components/ChatView.tsx",
  /<WatchScreenButton botId=\{bot.id\} [^\n]*?idle=\{computerButton\} \/>/,
  "computerButton",
);
edit(
  "src/components/Composer.tsx",
  "const micShown = !locked && !busy && micReady;",
  "const micShown = false;",
);
// PAC supplies its own voice and computer integrations.
edit("src/components/Composer.tsx", "ready: micReady, ", "");
edit(
  "src/components/ChatView.tsx",
  "import { Monitor, Square, Webhook }",
  "import { Square, Webhook }",
);
edit("src/components/ChatView.tsx", /^import \{ rememberComputerPanelOpen \} .*\n/m, "");
edit(
  "src/components/SpeakButton.tsx",
  "return localVoice || (Boolean(tts?.configured) && Boolean(voiceId || tts?.voice));",
  "void tts; void voiceId; void localVoice; return false;",
);
edit(
  "src/components/message-menu.tsx",
  "if (canSpeak && text && !speak.ready) {",
  "if (false && canSpeak && text && !speak.ready) {",
);
edit(
  "src/components/ComposerPlusMenu.tsx",
  "...(callBotId === undefined ? [] : CALL_MODES.map((entry, index): SidebarMenuItem => {",
  "...(callBotId === undefined ? [] : ([] as typeof CALL_MODES).map((entry, index): SidebarMenuItem => {",
);
edit(
  "src/components/NewBotDialog.tsx",
  'const SECTIONS = ["Identity", "Soul", "Skills", "Memory", "Routines", "Access", "Model", "Permissions", "Voice & alerts"] as const;',
  'const SECTIONS = ["Identity", "Soul", "Skills", "Memory", "Routines", "Access", "Model", "Permissions"] as const;',
);
edit(
  "src/components/NewBotDialog.tsx",
  '  Model: "botSettings.sections.model", Permissions: "botSettings.sections.permissions", "Voice & alerts": "botSettings.sections.voice",',
  '  Model: "botSettings.sections.model", Permissions: "botSettings.sections.permissions",',
);
// Discard legacy default notes before applying a selected role or editing one Bot's own notes.
edit(
  "src/lib/new-bot.ts",
  "const template = structuredClone(answer.defaults);",
  "const template = structuredClone({ ...answer.defaults, memory: {} });",
);
// Choose once per creation draft. Leave saved defaults and explicit artwork alone.
edit(
  "src/lib/new-bot.ts",
  "import { templateModel,",
  'import { newBotSpirit } from "@/pac-mascot/appearance";\n$&',
);
edit(
  "src/lib/new-bot.ts",
  "  const selection = template.profile.modelSelection;",
  `  if (named && !template.profile.avatarUrl && !template.profile.mascotBody) {
    Object.assign(template.profile, newBotSpirit().profile);
  }
$&`,
);
// Members and paired devices skip startingTemplate. Only send appearance
// fields allowed for these clients, leaving placement and access unchanged.
edit(
  "src/lib/new-bot.ts",
  "JSON.stringify(name ? { name } : {})",
  "JSON.stringify({ settings: newBotSpirit().profile, ...(name ? { name } : {}) })",
);
edit(
  "src/lib/new-bot.ts",
  "JSON.stringify({ ...placed, ...(name ? { name } : {}) })",
  "JSON.stringify({ ...placed, settings: newBotSpirit().profile, ...(name ? { name } : {}) })",
);
const newBotDialog = "src/components/NewBotDialog.tsx";
edit(
  newBotDialog,
  'const sections = useAdvancedMode() ? SECTIONS : SECTIONS.filter((section) => section !== "Model");',
  `const advanced = useAdvancedMode();
  const sections = SECTIONS.filter(section => (advanced || section !== "Model") && (!defaultsMode || section !== "Memory"));`,
);
edit(
  newBotDialog,
  'aria-label={t("memory.fileLabel", { path })}',
  'aria-label={t("memory.title")}',
);
edit(
  newBotDialog,
  "<option key={file}>{file}</option>",
  '<option key={file} value={file}>{file === "MEMORY.md" ? t("memory.botMemory") : file.replace(/^memory\\//, "").replace(/\\.md$/, "")}</option>',
);
edit(
  newBotDialog,
  'aria-label={t("memory.contents")}',
  '$& placeholder={t("memory.indexPlaceholder")}',
);
// PAC keeps memory per Bot. Settings links and the team map can open outside the chat panel.
edit("src/components/ChatView.tsx", "savesToTeamMemory, TEAM_MEMORY_ITEM", "TEAM_MEMORY_ITEM");
edit("src/components/ChatView.tsx", "savesToTeamMemory(bot, Boolean(team))", "false");
const profileSettings = "src/components/ProfileSettings.tsx";
edit(profileSettings, 'import { AboutMeSettings } from "./AboutMeSettings";\n', "");
edit(profileSettings, "      <AboutMeSettings />\n", "");
const memorySection = "src/components/bot-settings/MemorySection.tsx";
edit(memorySection, /^import \{ (?:useAdvancedMode|roomMemoryCaptureEnabled) \} from .*\n/gm, "");
edit(memorySection, "api, ApiError, type Bot, type ConfigStatus", "ApiError, type Bot");
edit(memorySection, "sameFields, useStoreDispatch, useStoreSelector", "useStoreDispatch");
edit(
  memorySection,
  /^  \/\/ A fine-grained choice:.*\n  const advanced = useAdvancedMode\(\);\n/m,
  "",
);
edit(
  memorySection,
  /  const state = useStoreSelector[\s\S]*?(?=  const placed = isPlaceId)/,
  "  const dispatch = useStoreDispatch();\n",
);
edit(memorySection, /^  const \[rooms(?:Error|Saving), .*\n/gm, "");
edit(memorySection, /  const toggleRooms = async [\s\S]*?(?=  const tidyNow = async)/, "");
edit(memorySection, /^ +rooms=\{placed .*\n +aboutMe=\{advanced .*memoryLearnAboutMe.*\n/m, "");
const teamMap = "src/components/TeamMapPage.tsx";
edit(teamMap, 'import { TeamMemoryDialog } from "./TeamMemoryDialog";\n', "");
edit(teamMap, /^ +const \[memoryEditor, setMemoryEditor\] = .*\n/m, "");
edit(teamMap, "        onMemory={(section, label) => setMemoryEditor({ section, label })}\n", "");
edit(teamMap, /^ +\{memoryEditor && <TeamMemoryDialog .*\n/m, "");

// Ignore any remembered advanced mode, including on the first load after upgrading.
// The profile and its child pages share one panel, including for direct links.
edit("src/lib/simple-only.ts", "SIMPLE_ONLY: boolean = false", "SIMPLE_ONLY: boolean = true");
for (const file of [
  "PacBotPanel.tsx",
  "PacBotFiles.tsx",
  "PacBotRoutines.tsx",
  "PacBotSchedules.ts",
  "PacBotTasks.tsx",
  "PacSentText.tsx",
  "PacBotText.ts",
  "PacLabels.ts",
]) {
  NodeFS.copyFileSync(NodePath.join(here, file), NodePath.join(work, "src/components", file));
}
// The summary below an in-flight message and the corresponding status row
// should use the same localized notice. Some older engines send only prose.
edit(
  "src/lib/activity-text.ts",
  /^/,
  'import { pacWaitNotice } from "../components/PacBotText";\n',
);
edit(
  "src/lib/activity-text.ts",
  "  return noticeText(tool.nameCode, english, tool.nameParams);",
  `  if (!tool.nameCode && globalThis.document?.documentElement.hasAttribute("data-pac-phone")) {
    return pacWaitNotice(english, activeLocale());
  }
  return noticeText(tool.nameCode, english, tool.nameParams);`,
);
edit("src/lib/live-activity.ts", /^/, 'import { activityText } from "./activity-text";\n');
edit(
  "src/lib/live-activity.ts",
  '.exec(message.tool.name.slice("notice:".length).trim())',
  '.exec(activityText(message.tool, message.tool.name.slice("notice:".length).trim()))',
);
// Render the same composer marks in both direct and room messages on iPhone.
for (const file of ["src/components/ChatView.tsx", "src/components/RoomTextMessage.tsx"]) {
  edit(
    file,
    'import { ThreadRefText } from "./ThreadRefs";',
    'import { renderPacSentText } from "./PacSentText";',
  );
}
edit(
  "src/components/ChatView.tsx",
  "<ThreadRefText text={visibleText} peers={mentionPeers} />",
  "{renderPacSentText({ text: visibleText, peers: mentionPeers })}",
);
edit(
  "src/components/RoomTextMessage.tsx",
  "<ThreadRefText text={display} peers={peers} everyone={!dm} />",
  "{renderPacSentText({ text: display, peers, everyone: !dm })}",
);
edit("src/components/lazy-screens.tsx", 'import("./BotSettingsDialog")', 'import("./PacBotPanel")');
// Keep PAC's transparent mascots unobstructed: move the avatar edit mark from a face-covering
// overlay to a small circular corner badge that also avoids the Chief of Staff crown.
edit(
  "src/components/bot-panel/PanelHero.tsx",
  `        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center rounded-[18px] bg-black/0 text-white opacity-0 transition-[opacity,background-color] group-hover:bg-black/40 group-hover:opacity-100 group-focus-visible:bg-black/40 group-focus-visible:opacity-100 group-focus-within:opacity-100 touch:opacity-100 motion-reduce:transition-none"
        >
          <Pencil size={20} />
        </span>`,
  `        <span
          aria-hidden="true"
          data-panel-avatar-edit=""
          className={cn(
            "pointer-events-none absolute -bottom-0.5 flex size-[22px] items-center justify-center rounded-full border border-edge bg-menu text-ink-secondary ring-2 ring-app transition-colors duration-[120ms] group-hover:text-ink group-focus-visible:text-ink group-aria-expanded:text-ink motion-reduce:transition-none",
            bot.chiefOfStaff ? "-left-0.5" : "-right-0.5",
          )}
        >
          <Pencil size={11} />
        </span>`,
);
edit(
  "src/components/bot-panel/PanelHero.tsx",
  'className="group relative rounded-[18px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"',
  'className="group relative cursor-pointer rounded-[18px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"',
);
edit("src/components/bot-panel/PanelHero.tsx", "top-[calc(100%+4px)]", "top-[calc(100%+6px)]");
// Clean up Chinese automation sentences: split on CJK punctuation, drop a leading schedule
// phrase that repeats `{when}`, and break long CJK clauses at natural comma boundaries.
const automations = "src/lib/automations.ts";
edit(
  automations,
  `  let clause = instructions.replace(/^\\s*please\\s+/i, "").split(/[.:;!?\\n]|\\s[—–-]\\s/)[0]?.trim().replace(TECHNICAL_TAIL, "") ?? "";`,
  `  let clause = instructions.replace(/^\\s*please\\s+/i, "").split(/[.:;!?。！？；\\n]|\\s[—–-]\\s/)[0]?.trim().replace(TECHNICAL_TAIL, "") ?? "";`,
);
edit(
  automations,
  `  const cut = clause.slice(0, PHRASE_CHARS);
  return \`\${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : PHRASE_CHARS).trimEnd()}…\`;`,
  `  const cut = clause.slice(0, PHRASE_CHARS);
  if (/[\\u3400-\\u9fff]/.test(clause)) {
    const comma = Math.max(cut.lastIndexOf("，"), cut.lastIndexOf("、"), cut.lastIndexOf(","));
    const end = comma > 18 ? comma : PHRASE_CHARS;
    return \`\${cut.slice(0, end).replace(/[,，、:：\\s]+$/, "")}…\`;
  }
  return \`\${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : PHRASE_CHARS).trimEnd()}…\`;`,
);
edit(
  automations,
  `export function automationSentence(automation: Pick<Automation, "kind" | "name" | "instructions" | "schedule" | "appTrigger">, botName: string): string {
  const does = doesPhrase(automation.instructions);
  if (automation.kind === "app" && automation.appTrigger) return t("automations.sentence.appEvent", { when: appWhen(automation.appTrigger), bot: botName, does });
  if (automation.kind === "schedule" && automation.schedule) {
    return t("automations.sentence.schedule", { when: plainWhen(automation.schedule), bot: botName, does });
  }
  return t("automations.sentence.app", { source: sourcePhrase(automation.name), bot: botName, does });
}`,
  `function stripLeadingWhen(instructions: string, when: string): string {
  const prefix = when.trim().replace(/[.*+?^$()|[\\]\\\\]/g, (ch) => "\\\\" + ch).replace(/\\s+/g, "\\\\s*");
  if (!prefix) return instructions;
  const stripped = instructions.trimStart().replace(new RegExp(\`^\${prefix}[,，、:：\\\\s]*\`, "i"), "").trimStart();
  return stripped || instructions;
}

export function automationSentence(automation: Pick<Automation, "kind" | "name" | "instructions" | "schedule" | "appTrigger">, botName: string): string {
  if (automation.kind === "app" && automation.appTrigger) {
    return t("automations.sentence.appEvent", { when: appWhen(automation.appTrigger), bot: botName, does: doesPhrase(automation.instructions) });
  }
  if (automation.kind === "schedule" && automation.schedule) {
    const when = plainWhen(automation.schedule);
    return t("automations.sentence.schedule", { when, bot: botName, does: doesPhrase(stripLeadingWhen(automation.instructions, when)) });
  }
  return t("automations.sentence.app", { source: sourcePhrase(automation.name), bot: botName, does: doesPhrase(automation.instructions) });
}`,
);
// Keep upstream's live store, editors, error handling and undo API.
const triggerCard = "src/components/TriggerCard.tsx";
NodeFS.copyFileSync(
  NodePath.join(here, "PacTriggerSummary.tsx"),
  NodePath.join(work, "src/components/PacTriggerSummary.tsx"),
);
edit(triggerCard, /const ACTION = "[^"]+";/, "");
edit(triggerCard, "automationSentence, ", "");
edit(triggerCard, "firstRunLine, ", "");
edit(triggerCard, "runLine, statusWord", "runLine");
edit(
  triggerCard,
  "const sentence = automationSentence(automation, botName);",
  "const title = automation.name.trim() || fallbackName || botName;",
);
edit(
  triggerCard,
  /  let line: string;[\s\S]*?(?=  const undo =)/,
  `  const line = status.state === "paused" ? ""
    : status.state === "needs-you" ? status.reason || ""
    : status.state === "done" ? lastRan ?? ""
    : last?.status === "running" ? t("automations.runningNow")
    : next ? t("automations.card.next", { when: next })
    : lastRan ?? (automation.appTrigger ? appWaitingLine(automation.appTrigger) : capital(t("automations.notRunYet")));

`,
);
edit(triggerCard, "max-w-[840px]", "max-w-[min(var(--chat-prose-max),var(--chat-card-pct))]");
edit(
  triggerCard,
  /aria-label=\{sentence\}[\s\S]*?(?=      \{\(error \|\| actions.error\))/,
  `aria-label={title} className="w-full max-w-[min(var(--chat-prose-max),var(--chat-card-pct))] rounded-[14px] border border-edge bg-card px-3.5 pt-3 pb-2 text-[13px]">
      <PacTriggerSummary automation={automation} status={status} title={title} line={line} busy={Boolean(actions.busy)}
        onOpen={() => { if (!showInPanel("detail")) dispatch({ type: "showRoutines", view: "list", routineId: automation.id }); }}
        onToggle={() => void actions.toggle(automation)}
        items={[
          { key: "edit", label: t("automations.edit"), onSelect: () => { if (!showInPanel("edit")) setEditing(true); } },
          ...(automation.kind === "webhook" ? [{ key: "copy", label: actions.copied === automation.id ? t("automations.address.copied") : t("automations.address.copy"), disabled: Boolean(actions.busy), onSelect: () => void actions.copyAddress(automation.id) }] : []),
          ...(threadId && card.requestId ? [{ key: "undo", label: undoing ? t("automations.card.undoing") : t("automations.card.undo"), disabled: undoing, onSelect: undo }] : []),
        ]}
      />
`,
);
edit(
  triggerCard,
  'import { cn } from "@/lib/cn";',
  'import { PacTriggerSummary } from "./PacTriggerSummary";\nimport { showTask } from "./PacBotRoutines";',
);
// In its bot's own chat a schedule opens beside the conversation. Elsewhere there is no panel for it.
edit(
  triggerCard,
  "  if (!ref) return null;\n",
  `  const chatBotId = useStoreSelector((state) => state.activeView === "chat" ? state.selectedId : null);
$&  const showInPanel = (page: "detail" | "edit") => {
    if (!routine || routine.schedule.type === "event" || (routine.botId !== chatBotId && !routine.botIds?.includes(chatBotId ?? ""))) return false;
    dispatch({ type: "toggleSettings", open: true, section: "routines" });
    showTask({ botId: chatBotId!, page, id: routine.id });
    return true;
  };
`,
);
edit(
  "src/components/ApprovalCard.tsx",
  '<span className="min-w-0 truncate" title={summary.line}>',
  '<button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)} className="min-w-0 cursor-pointer truncate text-start hover:text-ink" title={summary.line}>',
);
edit(
  "src/components/ApprovalCard.tsx",
  "        </span>\n        {!undone && canUndo",
  "        </button>\n        {!undone && canUndo",
);
edit(
  "src/components/ApprovalCard.tsx",
  /        <button\n          type="button"\n          aria-expanded=\{open\}\n          onClick=\{\(\) => setOpen\(\(value\) => !value\)\}\n          className=\{TEXT_TAG\}[\s\S]*?<\/button>/,
  "",
);
edit(
  "src/components/ApprovalCard.tsx",
  '<div className="w-full max-w-[840px] text-[13px] text-ink-secondary" data-applied-change={name}>',
  '<div className="w-full max-w-[min(var(--chat-prose-max),var(--chat-card-pct))] text-[13px] text-ink-secondary" data-applied-change={name}>',
);
edit(
  "src/components/ApprovalCard.tsx",
  '  "inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[12px] text-ink-secondary ring-[0.5px] ring-edge hover:bg-ink/[0.06] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";',
  '  "inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full px-1.5 text-[12px] text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";',
);
edit(
  "src/components/StatusActivityRow.tsx",
  'role="status" className="flex w-fit max-w-[min(var(--chat-prose-max),var(--chat-card-pct))] flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-hairline/40 bg-panel px-3 py-2 text-[13px] text-ink-secondary"',
  'role="status" data-status-notice="" className="flex w-fit max-w-[min(var(--chat-prose-max),var(--chat-card-pct))] flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-edge bg-panel px-3 py-2 text-[13px] text-ink-secondary"',
);
edit(
  "src/components/StatusActivityRow.tsx",
  'role="status" className="flex w-fit max-w-[min(var(--chat-prose-max),var(--chat-card-pct))] items-start gap-2 rounded-xl border border-hairline/40 bg-panel px-3 py-2 text-[13px] text-ink-secondary"',
  'role="status" data-status-notice="" className="flex w-fit max-w-[min(var(--chat-prose-max),var(--chat-card-pct))] items-start gap-2 rounded-xl border border-edge bg-panel px-3 py-2 text-[13px] text-ink-secondary"',
);
// Heartbeats describe current progress. Leave durable warnings and failures intact.
edit(
  "src/lib/activity-runs.ts",
  "function group(messages: Message[], foldAssistantTurns: boolean): TranscriptItem[] {",
  `export function isQuietConnectionNotice(message: Message) {
  return message.kind === "activity" && (message.tool?.nameCode === "chat.notice.acpQuietConnectionOpen" ||
    message.tool?.nameCode === "chat.notice.acpQuietConnectionOpenStop");
}

$&
  if (messages.some(isQuietConnectionNotice)) {
    const pending = new Map<string, Message>();
    const key = (row: Message) => row.turnId || "bot:" + (row.from?.botId ?? "");
    for (const row of messages) {
      if (isQuietConnectionNotice(row)) pending.set(key(row), row);
      else if (row.role === "bot" || row.turnTerminal) pending.delete(key(row));
      else if (row.role === "user") pending.delete("bot:");
    }
    messages = messages.filter(row => !isQuietConnectionNotice(row) || pending.get(key(row)) === row);
  }`,
);
edit(
  "src/components/StatusActivityRow.tsx",
  'import { t } from "@/lib/i18n";',
  'import { activeLocale, t } from "@/lib/i18n";\nimport { pacLabel, waitDuration } from "./PacLabels";',
);
edit(
  "src/components/StatusActivityRow.tsx",
  "import { statusActivity }",
  "import { isQuietConnectionNotice, statusActivity }",
);
edit(
  "src/components/StatusActivityRow.tsx",
  "  const Icon = status.kind",
  `  if (isQuietConnectionNotice(message)) {
    const params = message.tool?.nameParams;
    const locale = activeLocale();
    const label = params?.name && params.quiet
      ? pacLabel("Waiting for {0} · {1}", locale, String(params.name), waitDuration(String(params.quiet), locale))
      : status.text;
    return <div role="status" className="flex items-center gap-2 px-1 text-[12px] text-ink-secondary" title={message.tool?.name.slice(7).trim()}>
      <span aria-hidden className="size-2 shrink-0 rounded-full border border-current motion-safe:animate-pulse" />
      {label}
    </div>;
  }
$&`,
);
// PAC mounts only selected identity fields. The sidebar toggle belongs to the full settings
// screen, where the user can also restore a hidden default bot.
edit(
  "src/components/bot-settings/IdentitySection.tsx",
  "<DefaultBotHideRow bot={bot} />",
  "{!parts && <DefaultBotHideRow bot={bot} />}",
);
// PAC's roster is outside the frame. Reserve only the chat and the 300px inspector inside it.
edit(
  "src/App.tsx",
  /^/,
  'import { pacPhone, pacRoster, pacTell } from "./components/PacChrome";\n',
);
edit(
  "src/App.tsx",
  "useMediaQuery(SIDEBAR_AND_BOT_PANEL_FIT, true)",
  'useMediaQuery(pacRoster ? "(min-width: 680px)" : SIDEBAR_AND_BOT_PANEL_FIT, true)',
);
edit(
  "src/App.tsx",
  '<BotSettingsDialog key="settings" bot={bot}',
  "<BotSettingsDialog key={bot.id} bot={bot}",
);
// Use the preview row. The upstream host row prints the server address and a second timestamp.
const conversations = "src/components/bot-panel/Conversations.tsx";
edit(conversations, 'import { useSettingsPlace } from "../settings/settings-place";\n', "");
edit(conversations, /  const settingsPlace = useSettingsPlace\(\);\n  const placeName = .*;\n/, "");
edit(conversations, " place={placeName}", "");
// A blank chat keeps the previous thread id until the first send. Selecting that
// row must leave the draft even though the server has no thread to switch to.
edit(
  conversations,
  "if (task.threadId !== current.threadId) openBotThread(dispatch, current, task.threadId, false);",
  '$&\n    else dispatch({ type: "select", id: current.id });',
);
edit(
  conversations,
  "  const recent = useRecentMessages(bot, listed, threads.transcriptGeneration);",
  "  const blank = useStoreSelector((s) => s.newChat?.botId === bot.id);\n$&",
);
edit(
  conversations,
  "ownerId={bot.id} current={task.threadId === bot.threadId}",
  "ownerId={bot.id} current={!blank && task.threadId === bot.threadId}",
);
edit(
  "src/components/SidebarThreadRow.tsx",
  '{selectMode && <span aria-hidden="true" title={tickable',
  '{panel && current && !selectMode && <Check aria-hidden="true" size={16} strokeWidth={2.5} className="shrink-0 text-accent" />}\n        $&',
);
// An untitled thread already uses the last message for its heading.
edit(
  "src/components/SidebarThreadRow.tsx",
  '{preview && <span dir="auto" className="min-w-0 truncate text-[13px]',
  '{preview && !previewAsTitle && <span dir="auto" className="min-w-0 truncate text-[13px]',
);
edit(
  "src/components/SidebarThreadRow.tsx",
  "const displayTitle = localizedTaskTitle(task.title);",
  'const displayTitle = localizedTaskTitle(task.title) || (panel ? preview || t("task.newShort") : "");',
);
// Keep row actions local. Activity links to memory and the normal list needs no "Idle" accordion.
edit(conversations, /onArchive, onMemory \}/g, "onArchive }");
edit(
  conversations,
  "{shown.map(([id, tasks]) => (",
  `{shown.map(([id, tasks]) => shown.length === 1 && id === "settled" ? (
        <ThreadRows key={id} label={t("botPanel.threads.title")}>{tasks.map((task) => row(task))}</ThreadRows>
      ) : (`,
);
// Use the same panel from the Bot's name. Keep New conversation in the header for every thread.
edit("src/components/ChatView.tsx", " switcher={!inForkPanel}", "");
const newThread = "src/components/NewThreadHeaderButton.tsx";
edit(newThread, /^import \{ useAdvancedMode \} .*\n/m, "");
edit(newThread, "useBotHasThreads, useThreadTabsShown", "useThreadTabsShown");
edit(
  newThread,
  /  const simplePill = .*\n  const pillHasIt = .*\n  if \(pillHasIt\) return null;\n/,
  "",
);
// Bot templates stay local. The desktop roster and phone list open this same menu.
const botMenu = "src/components/SidebarBotMenu.tsx";
edit(botMenu, /^import .* from "\.\/publish-template";\n/m, "");
edit(
  botMenu,
  /^(?:  const publish(?:Ref|Choices|Items|Row) = .*|      data-bot-menu-publish=.*)\n/gm,
  "",
);
edit(botMenu, ' | "publish"', "");
edit(botMenu, /publish: publish(?:Ref|Items), /g, "");
edit(botMenu, /publishRow,\s*/g, "");
edit(
  botMenu,
  'flyout === "place" ? t("placeMove.moveTo") : t("template.publish")',
  't("placeMove.moveTo")',
);
edit(botMenu, "Trash2, Upload, Users", "Trash2, Users");
// PAC may list the Bot under its project. Picking its department again shows it there.
edit(
  botMenu,
  "name, () => moveBotsToSection(dispatch, [bot.id], name), { disabled: name === current },",
  "name, () => { moveBotsToSection(dispatch, [bot.id], name); pacJoined(bot.id, name); }, { disabled: !pacRoster && name === current },",
);
edit(botMenu, /^/, 'import { pacJoined, pacRoster } from "./PacChrome";\n');

// Both sidebar menus can still release existing holds, but cannot create new ones.
edit(botMenu, "MoreHorizontal, Pause, Pencil", "MoreHorizontal, Pencil");
edit(botMenu, "isBotHeld, isEveryBotPaused", "isEveryBotPaused");
edit(
  botMenu,
  /^  \/\/ Only the owner or an admin pauses;[\s\S]*?(?=  const newThreadHint =)/m,
  `  const resumeItem = (label: string, resume: () => Promise<unknown>) =>
    item(<Play size={16} className="text-ink-secondary" />, label, () => {
      void resume().catch((error: unknown) => dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) }));
    });
  const resumeBot = admin === true && isPausedHere(config, "bot", bot.id)
    ? resumeItem(t("pause.resumeBot"), () => setPaused("bot", bot.id, false)) : null;
  const resumeAll = admin === true && isEveryBotPaused(config)
    ? resumeItem(t("pause.resumeAll"), () => setEveryBotPaused(false)) : null;

`,
);
edit(botMenu, /^( +)pause,\n\1pauseAll,/gm, "$1resumeBot,\n$1resumeAll,");

const chatMenu = "src/components/ChatMoreMenu.tsx";
edit(chatMenu, /^import .* from "\.\/publish-template";\n/m, "");
edit(chatMenu, /^  const publishHere = .*\n/m, "");
edit(chatMenu, /^    \.\.\.\(publish \? .*\n/m, "");
edit(chatMenu, /^  \.\.\.items.filter\(.*PUBLISH_ITEM.*\n/m, "");
edit(
  chatMenu,
  "EXPORT_ITEMS.includes(item.key)).map((item, index)",
  "EXPORT_ITEMS.includes(item.key)).map((item)",
);
edit(
  chatMenu,
  "heading: undefined, separatorBefore: index === 0",
  "heading: undefined, separatorBefore: false",
);
edit("src/App.tsx", "LazyPublishTemplateHost, ", "");
edit("src/App.tsx", "      <LazyPublishTemplateHost />\n", "");
edit("src/components/lazy-overlays.tsx", /^export const LazyPublishTemplateHost = .*\n/m, "");

// Existing template cards and department exports keep local save and details.
const template = "src/components/TemplateCard.tsx";
edit(template, /^import .* from "@\/lib\/(?:app-links|copy-text|session)";\n/gm, "");
edit(template, /^const STATUS_KEY = \{[\s\S]*?\} as const;\n/m, "");
edit(
  template,
  "ArrowUpRight, Check, ChevronDown, Copy, FolderDown, Github, Library, Loader2, MoreHorizontal, RefreshCw, Trash2, Upload",
  "ChevronDown, FolderDown, Loader2, MoreHorizontal, RefreshCw, Trash2",
);
edit(template, "COMMUNITY_UPLOAD_URL, TEMPLATE_UPDATE_MESSAGE", "TEMPLATE_UPDATE_MESSAGE");
edit(template, ", type TemplateRepoPublish", "");
edit(
  template,
  "addToTeamTemplates, askBot, countsLine, creditShown, deleteTemplate, downloadTemplate, githubConnection, publishTemplate, publishToRepo, saveTemplateFolder",
  "askBot, countsLine, deleteTemplate, downloadTemplate, saveTemplateFolder",
);
edit(
  template,
  /          <span className=\{cn\("ui-chip shrink-0 [\s\S]*?STATUS_KEY\[card.status\][\s\S]*?<\/span>\n/,
  "",
);
edit(template, /^  const publishedBy = .*\n|^        \{publishedBy && .*\n/gm, "");
edit(
  "src/lib/template-share.ts",
  't("template.scrubbed", { list:',
  't("template.skipped", { list:',
);
edit(template, /function useOwnProfileName\([\s\S]*?(?=export function useTemplateActions)/, "");
edit(template, /  const \[teamNote,[\s\S]*?(?=  useEffect\(\(\) => setCard)/, "");
edit(
  template,
  /    card, busy, error, saved, downloaded, teamNote,[\s\S]*?(?=    save: \(\) => run)/,
  "    card, busy, error, saved, downloaded,\n",
);
edit(
  template,
  /function CopyLinkButton\([\s\S]*?(?=  const saveButton = )/,
  `export function TemplateButtons({ actions, extra }: { actions: TemplateActions; extra?: ReactNode }) {
  const { card, busy } = actions;
  if (card.status === "gone") return null;
`,
);
edit(
  template,
  /  const main = card.fallback [\s\S]*?(?=export function TemplateNotes)/,
  '  return <div className="mt-2.5 flex flex-wrap items-center gap-1.5">{saveButton}{extra}</div>;\n}\n\n',
);
edit(template, "downloaded, teamNote } = actions", "downloaded } = actions");
edit(
  template,
  /^    \{(?:card.fallback && <p .*template.publishUnavailable|teamNote && <p |card.status === "failed" && card.error).*\n/gm,
  "",
);
edit(template, /^    \.\.\.\((?:team|repoOffered|card.fallback) \? .*\n/gm, "");
edit(template, /^      \{repo && <TemplateRepoPublishDialog .*\n/m, "");
edit(template, /  const \[repo, setRepo\] = .*\n  const team = .*\n  const repoOffered = .*\n/, "");
edit(
  template,
  /      <TemplateButtons actions=\{actions\} primary=.*\n/,
  "      <TemplateButtons actions={actions}\n",
);
edit(template, /\/\*\* Share's second GitHub target:[\s\S]*$/, "");
const shareDialog = "src/components/ShareTemplateDialog.tsx";
edit(shareDialog, /^import .* from "(?:@\/lib\/(?:app-links|cn)|\.\/AskCard)";\n/gm, "");
edit(shareDialog, "useId, useRef, useState", "useId, useState");
edit(shareDialog, "FolderDown, Github, Globe, Library, Loader2", "Loader2");
edit(
  shareDialog,
  "import { COMMUNITY_UPLOAD_URL, type TemplateCard }",
  "import type { TemplateCard }",
);
edit(
  shareDialog,
  /import \{ TemplateButtons, .*\n/,
  'import { TemplateButtons, TemplateCardBody, TemplateModal, TemplateNotes, useTemplateActions } from "./TemplateCard";\n',
);
edit(
  shareDialog,
  /const deptActionChip =[\s\S]*?(?=export type ShareTemplateTarget)/,
  `function DepartmentTemplate({ card }: { card: TemplateCard }) {
  const actions = useTemplateActions(card);
  return <>
    <TemplateCardBody card={actions.card} />
    <TemplateButtons actions={actions} />
    <TemplateNotes actions={actions} />
  </>;
}

`,
);
edit(
  shareDialog,
  /department !== null \? <DepartmentTemplate .* : <Shared .*\/>/,
  "<DepartmentTemplate card={card} />",
);

// PAC's phone list owns navigation. Older PAC hosts still use the original embedded drawer.
const chatView = "src/components/ChatView.tsx";
edit(
  "src/App.tsx",
  "onClick={openDrawer}",
  'onClick={pacPhone ? () => pacTell({ type: "back-to-bots" }) : openDrawer}',
);
edit(
  "src/App.tsx",
  "  const backPlace = {",
  `  useEffect(() => {
    if (!pacPhone) return;
    pacTell({ type: "phone-navigation", enabled: !calendarFocus, botLinks: true });
    const show = () => openDrawer();
    window.addEventListener("pac-show-bots", show);
    return () => window.removeEventListener("pac-show-bots", show);
  }, [calendarFocus, openDrawer]);
$&`,
);
edit(
  "src/App.tsx",
  "const firstRun = cloudFirstRun(",
  "const firstRun = pacPhone ? null : cloudFirstRun(",
);
edit(
  "src/App.tsx",
  "const teamWelcomeOn = teamWelcomeDue(",
  "const teamWelcomeOn = !pacPhone && teamWelcomeDue(",
);
// On desktop the import offer can cover a returning chat after a background
// startup. Keep the manual import command and all account notices available.
edit(
  "src/components/AppNotices.tsx",
  "const grokDue = !remote",
  "const grokDue = window.parent === window && !remote",
);
// These global overlays run independently of the initial route. In particular,
// the helper offer waits until the first reply finishes. Never mount the
// welcome keeper on a phone: it can save a pending desktop onboarding flag.
for (const overlay of [
  "<CloudHowTo />",
  "<CloudSetup viewer={viewer} welcomeShown={welcomeOnScreen} />",
  "<WelcomeKeeper viewer={viewer} />",
  "<LazyWelcomeGate viewer={viewer} />",
  "<LazyMausBotWelcome viewer={viewer} />",
  "<LazyGuidedTour />",
  "<LazyFirstConversationTour quiet={spotlightsQuiet(viewer)} />",
  "<LazyAppNotices quiet={paletteOpen || drawerOpen || Boolean(localVmWorkspaceBotId)} viewer={viewer} />",
]) {
  edit("src/App.tsx", overlay, "{!pacPhone && $&}");
}
edit("src/components/NoEngines.tsx", /^/, 'import { pacPhone } from "./PacChrome";\n');
edit("src/components/NoEngines.tsx", "if (remoteClient) {", "if (pacPhone || remoteClient) {");
edit(
  chatView,
  /^/,
  'import { isOnboardingCard } from "./OptionCard";\nimport { withoutAnsweredWaits } from "./PacBotText";\n',
);
edit(
  chatView,
  "useMemo(() => visibleMessages({ messages: allMessages, activeLeafId }), [allMessages, activeLeafId])",
  `useMemo(() => {
    const visible = visibleMessages({ messages: allMessages, activeLeafId });
    return pacPhone ? withoutAnsweredWaits(visible.filter((message) => !message.helperIntro && !message.helperFollowup && !isOnboardingCard(message))) : visible;
  }, [allMessages, activeLeafId])`,
);
edit(
  chatView,
  "<UpgradeCardSlot bot={bot} messages={messages} show={atLatest} />",
  "{!pacPhone && $&}",
);
edit(chatView, "{m.setupOffer && <SetupOffer", "{!pacPhone && m.setupOffer && <SetupOffer");
edit(
  chatView,
  "const simpleDesktop = !advanced && !phone",
  "const simpleDesktop = !pacPhone && !advanced && !phone",
);
// On a phone keep the real editor docked at the bottom, including the first turn.
// Only the PAC App knows the signed-in display name and owns the editable draft.
edit(chatView, /^/, 'import { pacAvatarSpec } from "./PacAvatar";\n');
edit(
  chatView,
  "welcome = useChatWelcome(bot, messages, simpleDesktop && mayWrite && !inForkPanel)",
  "intro = useChatWelcome(bot, messages, (simpleDesktop || pacPhone) && mayWrite && !inForkPanel), welcome = !pacPhone && intro",
);
edit(
  chatView,
  "ref={composerDockRef} data-chat-welcome=",
  "ref={composerDockRef} data-pac-phone-intro={pacPhone && intro ? pacAvatarSpec(bot) : undefined} data-chat-welcome=",
);
// Keep the native date and time controls, with field names when the visual prompt is absent.
const routinePage = "src/components/RoutineCalendarPage.tsx";
edit(
  routinePage,
  '<input type="date" value={date}',
  '<input aria-label={t("routines.editor.starts")} type="date" value={date}',
);
edit(
  routinePage,
  '<input type="time" step={CALENDAR_SLOT_MINUTES * 60} value={startTime}',
  '<input aria-label={t("routines.cron.time")} type="time" step={CALENDAR_SLOT_MINUTES * 60} value={startTime}',
);
edit(
  routinePage,
  'role="dialog" aria-modal="true" aria-label={t(existingRoutine',
  'data-pac-schedule="" $&',
);
// Keep the existing message actions and copy feedback. On a phone there is
// no hover to discover the reply controls. Streaming and user rows stay quiet.
const messageActions = "src/components/MessageActions.tsx";
edit(messageActions, /^/, 'import { pacPhone } from "./PacChrome";\n');
edit(
  messageActions,
  "const drawn = armed || items.length === 0;",
  'const drawn = armed || items.length === 0 || (pacPhone && side === "bot" && !streaming);',
);
edit(
  chatView,
  `      {canReact && !peer && <ReactAction threadId={threadId} message={message} />}
      {!simple && text && <CopyButton text={text} className={messageActionClass} />}`,
  `      {pacPhone && text?.trim() && <CopyButton text={text} className={messageActionClass} />}
      {canReact && !peer && <ReactAction threadId={threadId} message={message} />}
      {!pacPhone && !simple && text && <CopyButton text={text} className={messageActionClass} />}`,
);
// Keep code actions off the first line on touch screens, including very short snippets.
edit(
  "src/components/CodeBlock.tsx",
  'data-look="code-block" className="chat-code-block group/code',
  'data-look="code-block" data-pac-code-language={displayLanguage} className="chat-code-block group/code',
);
edit(
  "src/components/JumpToLatestButton.tsx",
  'aria-label={label ?? t("chat.jumpToLatestAria")}',
  'data-pac-jump="" aria-label={label ?? t("chat.jumpToLatestAria")}',
);
const phoneTitle = "src/components/ChatHeadPill.tsx";
edit(phoneTitle, /^/, 'import { pacPhone } from "./PacChrome";\n');
edit(
  phoneTitle,
  "const face = <BotAvatar bot={bot} size={28}",
  "const face = pacPhone ? null : <BotAvatar bot={bot} size={28}",
);
// The title still opens the thread picker. Status and the current step live in the transcript.
edit(phoneTitle, "{conversation && (", "{!pacPhone && conversation && (");
edit(
  phoneTitle,
  "{working && <span data-chathead-working",
  "{!pacPhone && working && <span data-chathead-working",
);
edit(
  chatView,
  "{isPlaceId(bot.id) ? null : phoneMenu ?",
  "{pacPhone || isPlaceId(bot.id) ? null : phoneMenu ?",
);
edit(
  chatView,
  "{!isPlaceId(bot.id) && <HeaderShare",
  "{!pacPhone && !isPlaceId(bot.id) && <HeaderShare",
);

// Group by turn once instead of rescanning the complete history before each answer.
// Both upstream predicates require that a row belongs to the terminal's turn.
const activityRuns = "src/lib/activity-runs.ts";
edit(
  activityRuns,
  "  messages.forEach((terminal, terminalIndex) => {",
  `  const turns = new Map<string, { first: number; rows: Message[] }>();
  messages.forEach((terminal, terminalIndex) => {
    if (!terminal.turnId) return;
    let turn = turns.get(terminal.turnId);
    if (!turn) {
      turn = { first: terminalIndex, rows: [] };
      turns.set(terminal.turnId, turn);
    }
    if (folded(terminal, terminal.turnId)) turn.rows.push(terminal);`,
);
edit(
  activityRuns,
  /    const before = messages.slice\(0, terminalIndex\);[\s\S]*?    const startedAt = turnStartedAt\(messages, firstIndex, rows\[0\].at\);/,
  `    if (!turn.rows.length) return;
    const rows = turn.rows.slice();
    const startedAt = turnStartedAt(messages, turn.first, rows[0].at);`,
);

// Advanced mode can add another row of tabs and a "back to main chat" button.
// The phone title already opens the conversation picker.
edit(
  chatView,
  "headTabs = useThreadTabsShown() && !inForkPanel",
  "headTabs = useThreadTabsShown() && !pacPhone && !inForkPanel",
);
edit(
  chatView,
  "{!routineExecution && (advanced || remoteClient) && awayFromMainThread",
  "{!pacPhone && !routineExecution && (advanced || remoteClient) && awayFromMainThread",
);
edit(
  chatView,
  "{!simpleHead && !bot.busy && bot.waitingForTeammates",
  "{!pacPhone && !simpleHead && !bot.busy && bot.waitingForTeammates",
);
// The PAC composer already owns stop. Don't put a second interrupt button beside the title.
edit(
  chatView,
  "{!simpleHead && (bot.busy || bot.waitingForTeammates)",
  "{!pacPhone && !simpleHead && (bot.busy || bot.waitingForTeammates)",
);
const toolActivity = "src/components/ToolActivity.tsx";
edit(toolActivity, /^/, 'import { pacPhone } from "./PacChrome";\n');
edit(
  toolActivity,
  "const advanced = useAdvancedMode();",
  "const advanced = useAdvancedMode() && !pacPhone;",
);
edit(
  toolActivity,
  "<details onToggle=",
  '<details data-pac-step={pacPhone ? (failed ? "failed" : live ? "live" : "settled") : undefined} onToggle=',
);
edit(
  toolActivity,
  '<div className="space-y-3 border-t',
  '{(!pacPhone || expanded) && <div className="space-y-3 border-t',
);
edit(toolActivity, "</div>\n    </details>", "</div>}\n    </details>");

// The phone menu keeps only chat-local actions. Model choice lives in the composer.
edit(
  "src/components/ChatMoreMenu.tsx",
  "  return { items, on: findOpen || state.inspectorOpen || state.activityOpen };",
  '  return { items: items.filter(({ key }) => ["find", "copy", "download"].includes(key)), on: findOpen };',
);
// Leave the current turn's progress in place without opening a second activity panel.
const nowCard = "src/components/NowCard.tsx";
edit(nowCard, /^import \{ (?:focusActivityRun|useStoreDispatch) \} .*\n/gm, "");
edit(nowCard, "  const dispatch = useStoreDispatch();\n", "");
edit(nowCard, /  const turnId = live\.turnId[\s\S]*?  const openActivity = [\s\S]*?\n  };\n/, "");
edit(nowCard, " onOpenActivity={openActivity}", "");
edit(
  "src/App.tsx",
  "{ enabled: sidebarInline, inspector: !remoteClient }",
  "{ enabled: sidebarInline && window.parent === window, inspector: false }",
);
// These shortcuts expect upstream model settings, which the PAC panel does not have.
edit(
  "src/components/ChatView.tsx",
  "          {phone && <UsageAlert engine={bot.modelSelection?.instanceId} model={bot.modelSelection?.model} />}\n",
  "",
);
edit("src/components/ChatView.tsx", 'import { UsageAlert } from "./EngineUsage";\n', "");
const rescue = "src/components/FirstReplyRescueRow.tsx";
edit(rescue, /^import \{ (?:openBotSettings|useAdvancedMode) \} .*\n/gm, "");
edit(rescue, "requestAiSwitch, useAiSwitchRow", "useAiSwitchRow");
edit(rescue, "sameFields, useStoreDispatch, useStoreSelector", "sameFields, useStoreSelector");
edit(rescue, /const pill = "[^"]*";[\s\S]*?(?=export function FirstReplyRescueRow)/, "");
edit(rescue, "  const dispatch = useStoreDispatch();\n  const advanced = useAdvancedMode();\n", "");
edit(rescue, /  \/\/ Where this bot's AI is chosen:[\s\S]*?(?=  return \()/, "");
edit(rescue, /      \{live && \(\n        <span[\s\S]*?\n      \)\}\n/, "");
edit(
  "src/components/composer-simple.ts",
  /export const SIMPLE_CONTROL = .*?;/,
  'export const SIMPLE_CONTROL = "size-7 rounded-full bg-control text-ink hover:bg-menu-active focus-visible:ring-2 focus-visible:ring-focus";',
);

// The PAC host needs the stacked editor's thread-aware tools. Keep the original
// standalone layout when there is no host to supply model and workspace state.
// Read-only chats have no composer, so their model stays in the header.
const composer = "src/components/Composer.tsx";
const attachments = "src/components/ComposerAttachments.tsx";
edit(
  attachments,
  '<div className="mb-2 flex flex-wrap gap-2">',
  '<div data-pac-attachments="" className="mb-2 flex flex-wrap gap-2">',
);
edit(attachments, "      title={title}", "      data-pac-attachment={label} title={title}");
edit(attachments, "        onClick={onRemove}", '        data-pac-remove="" onClick={onRemove}');
edit(
  attachments,
  "            onClick={() => onNotice(null)}",
  '            data-pac-dismiss-notice="" onClick={() => onNotice(null)}',
);
edit("src/components/RichTable.tsx", "<dialog ref={ref}", '<dialog data-pac-table="" ref={ref}');
edit(
  "src/components/ChatView.tsx",
  "!phone && (!advanced || canWrite === false)",
  "!phone && ((!pacEmbedded && !advanced) || canWrite === false)",
);
NodeFS.copyFileSync(
  NodePath.join(here, "PacComposerBridge.tsx"),
  NodePath.join(work, "src/components/PacComposerBridge.tsx"),
);
NodeFS.copyFileSync(
  NodePath.join(here, "PacTextPastes.ts"),
  NodePath.join(work, "src/components/PacTextPastes.ts"),
);
NodeFS.copyFileSync(
  NodePath.join(here, "PacModelBridge.ts"),
  NodePath.join(work, "src/components/PacModelBridge.ts"),
);
edit(
  composer,
  /^/,
  'import { pacEmbedded } from "./PacChrome";\nimport { usePacComposerBridge } from "./PacComposerBridge";\n',
);
edit(
  composer,
  "const singleRow = useMediaQuery(PHONE_LAYOUT);",
  "const singleRow = useMediaQuery(PHONE_LAYOUT) && !pacEmbedded;",
);
edit(
  composer,
  "const simpleDock = !advanced && !singleRow;",
  "const simpleDock = !pacEmbedded && !advanced && !singleRow;",
);
edit(
  composer,
  "const stacked = advanced && !singleRow;",
  "const stacked = !simpleDock && !singleRow;",
);
edit(
  "src/components/ComposerAdvancedTools.tsx",
  "<ModelPicker key=",
  '<ModelPicker className="pac-bot-model" key=',
);
// Keep the original model-switch and confirmation paths, including this thread's permissions.
edit(
  "src/components/ModelPicker.tsx",
  /^/,
  'import { usePacModelBridge } from "./PacModelBridge";\n',
);
edit(
  "src/components/ModelPicker.tsx",
  "  const thinking: SimpleThinking | null =",
  `  const pacVariants = variantChoices(state, selection, threadId ?? bot.threadId);
  usePacModelBridge(rootRef, {
    instances: pickerInstances, selection, levels, levelLabel: effortLabel,
    variants: pacVariants?.options.map(option => ({ id: option.id, label: variantLabel(option, active?.driverKind) })) ?? null,
    pick, writeEffort, manage: remote ? undefined : openEngines,
    follows, follow: pickBotModel, botModel: botModelName, botName: profile.name,
    writeVariant: (variant) => {
      const { effort: _effort, variant: _variant, ...model } = selection;
      dispatch({ type: "setModel", botId: bot.id, threadId, selection: { ...model, ...(variant !== undefined ? { variant } : {}) } });
    },
  });
  const thinking: SimpleThinking | null =`,
);
edit(
  "src/components/ComposerContextMenu.tsx",
  "<span ref={root} data-composer-context ",
  "<span ref={root} data-composer-context data-pac-tokens={fullest?.tokens} data-pac-window={fullest?.window} ",
);
edit(
  composer,
  'setChannelMode("chat");\n  };\n\n  useSendOnRequest',
  'setChannelMode("chat");\n    return true;\n  };\n\n  useSendOnRequest',
);
edit(
  composer,
  '  return (\n    <div className={cn("pointer-events-none relative px-4"',
  `  const pacHeight = usePacComposerBridge({
    id: draftId, title: group?.name ?? bot?.name ?? "", color: bot?.color, shell: shellRef, text, busy, blocked: locked || blocking || attachmentPending,
    canPasteText: !locked && !blocking && !placed,
    canSteer: group ? roomSteers : canSteer, stoppable: stoppable && !locked,
    hasFiles: attachments.length > 0 || commentsQueued, edit: editText,
    submit: send, interrupt: interruptTurn, attach: pickFiles,
  });
  return (
    <div style={pacHeight && !welcome ? { paddingBottom: 0 } : undefined} className={cn("pointer-events-none relative px-4"`,
);
edit(
  composer,
  "<div data-composer-row ",
  '<div style={pacHeight ? {height: pacHeight, visibility:"hidden", overflow:"hidden"} : undefined} data-composer-row ',
);
edit(
  composer,
  "<div ref={shellRef} data-tour=",
  '<div ref={shellRef} style={pacHeight ? {padding:0,border:0,boxShadow:"none",background:"transparent"} : undefined} data-tour=',
);
edit(composer, "<MentionTextarea", "{!pacHeight && <MentionTextarea");
edit(composer, "/>\n          {stacked && (", "/>}\n          {stacked && (");

// The embedded app shares bandwidth with PAC's desktop stream. Load optional screens on demand.
edit("src/App.tsx", "useEffect(() => preloadScreens(), []);", "");
edit(
  "src/App.tsx",
  "PluginsPanel, preloadScreens, PublishedAppsPage",
  "PluginsPanel, PublishedAppsPage",
);

// One row at the top of the roster holds PAC's 对话 / BOTS switch, where the PAC App keeps it on its
// other pages. Search moves to the row below.
edit("src/components/Sidebar.tsx", "{!lights && searchPill}", "<PacSections />");
edit(
  "src/components/Sidebar.tsx",
  "!inlineSearch && (!simple || lights) && (",
  "!inlineSearch && (",
);
edit(
  "src/components/Sidebar.tsx",
  '<div className={simple ? "px-4 pb-2" : "px-3 pb-2 pt-1"}>{searchPill}</div>',
  '<div data-pac-search={simple ? "" : undefined} className={simple ? "px-3 pb-2" : "px-3 pb-2 pt-1"}>{searchPill}</div>',
);
edit("src/components/Sidebar.tsx", /^/, 'import { PacSections } from "./PacChrome";\n');

// Reuse the upstream store's panel visibility and selection, including links and shortcuts.
const store = "src/state/store.tsx";
edit(
  store,
  /^/,
  'import { pacEmbedded, pacPhone, usePacPanel, usePacRoster } from "@/components/PacChrome";\n',
);
// A PAC phone opens the exact selected conversation. Simple mode otherwise
// redirects to Main after hydration, racing the explicit link for that same bot.
edit(
  store,
  'if (bot && state.activeView === "chat" && botOpensTo(bot, showThreads)',
  'if (!pacPhone && bot && state.activeView === "chat" && botOpensTo(bot, showThreads)',
);
// A pinned chat link already chooses the launch thread. Do not let the later
// config restore redirect it back to the Bot's default conversation.
edit(
  store,
  "const launched = useRef(false);",
  'const launched = useRef(pacEmbedded && new URLSearchParams(location.search).has("thread"));',
);
edit(
  store,
  "const pacSelection = state.bots.find(",

  `usePacPanel(state.settingsOpen, state.botSettingsSection, rawDispatch);
  usePacRoster(state.bots, state.groups, state.selectedId, state.hydrated === true, rawDispatch);
  const pacSelection = state.bots.find(`,
);
edit(
  store,
  "botSettingsSection: action.section ?? state.botSettingsSection,",
  'botSettingsSection: action.section ?? "overview",',
);
edit(
  store,
  'case "toggleComputer": {\n      const open = action.open ?? !state.computerOpen;\n',
  `$&      if (open && pacEmbedded) {
        return reducer(state, { type: "toggleSettings", open: true, section: "access", botId: action.botId });
      }
`,
);
edit(
  "src/components/Sidebar.tsx",
  "  const [newChatOpen, setNewChatOpen] = useState(false);\n",
  "  const [newChatOpen, setNewChatOpen] = useState(false);\n  usePacCreate(setNewChatOpen);\n" +
    '  usePacNewBot(teamSettingsAllowed === false && !state.config?.team ? undefined : (done) => dispatch({ type: "newBot", ...done }));\n',
);
edit(
  "src/components/Sidebar.tsx",
  'import { PacSections } from "./PacChrome";',
  'import { PacSections, usePacCreate, usePacNames, usePacNewBot, pacRoster, pacMenuInset, pacTell } from "./PacChrome";',
);
// Keep the upstream menus, permission checks and confirmation dialogs in the Bot document.
const sidebar = "src/components/Sidebar.tsx";
// The native rail and PAC's roster replace these controls. Mounting their hidden
// upstream counterparts would still fetch account, announcement and plan data.
edit("src/App.tsx", "<RailFootRelay />", "{window.ogb?.rail && <RailFootRelay />}");
edit(sidebar, "<SidebarProfileMenu iconOnly circle />", "{!pacRoster && $&}");
edit(sidebar, "{rail ? <SimpleRailFooter", "{pacRoster ? null : rail ? <SimpleRailFooter");
// In PAC the host folds its own sections. Keep every row addressable in the embedded
// document, including when the user last folded that section in the stand-alone app.
edit(
  sidebar,
  "const collapsed = !headless && sectionCollapsed(id);",
  "const collapsed = !pacRoster && !headless && sectionCollapsed(id);",
);
edit(
  sidebar,
  "data-sidebar-section-id={id}",
  "$& data-pac-roster-label={headless ? undefined : sectionLabel(id)} data-pac-department={!remoteClient && editable && teamSettingsAllowed !== false ? editable : undefined}",
);
// Like New chat, the picker must stay in the viewport when the drawer is translated offscreen.
edit(
  sidebar,
  "{newRoom && <NewRoomPanel onClose={() => setNewRoom(false)} />}",
  "{newRoom && createPortal(<NewRoomPanel onClose={() => setNewRoom(false)} />, document.body)}",
);
edit(
  sidebar,
  "  const deletingRoom = deletingRoomId ?",
  `  useEffect(() => {
    if (!pacRoster) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.source !== "pac" || event.data.type !== "roster-menu") return;
      const { id, kind, x, y, inset, names } = event.data;
      if (typeof id !== "string" || !Number.isFinite(y)) return;
      pacMenuInset(inset, names === true);
      const point = { x: Number.isFinite(x) ? Math.max(8, x) : 8, y: Math.max(8, y) };
      setMenu(null);
      setRoomMenu(null);
      if (kind === "group" && state.groups.some(group => group.id === id)) {
        window.focus();
        setRoomMenu({ groupId: id, ...point });
      } else if (kind === "bot") {
        const bot = state.bots.find(bot => bot.id === id && !bot.hidden);
        if (bot) (isPlacedBot(bot) ? openPlacedMenu : setMenu)({ botId: id, ...point });
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [state.bots, state.groups]);
  const deletingRoom = deletingRoomId ?`,
);
edit(
  sidebar,
  '<span className="truncate text-[13px] leading-[18px] text-ink-secondary">{preview}',
  '<span data-pac-preview="" className="truncate text-[13px] leading-[18px] text-ink-secondary">{preview}',
);
edit(
  sidebar,
  '<span className={cn("flex min-w-0 items-center gap-1.5 truncate text-[13px] leading-[18px]", showRole',
  '<span data-pac-preview="" className={cn("flex min-w-0 items-center gap-1.5 truncate text-[13px] leading-[18px]", showRole',
);
// The rows and headings here have no width, so their name fields would open unseen and save
// themselves on blur. PAC's list names Bots and departments, and this page saves the names.
edit(
  "src/components/SidebarBotDrag.tsx",
  "    startNew: (botIds: string[]) => startNew(botIds),",
  "    finishNaming,\n$&",
);
edit(
  sidebar,
  "onRenamed: sections.renamed,",
  'onRenamed: (from, to) => { sections.renamed(from, to); if (pacRoster) pacTell({ type: "department-renamed", from, to }); },',
);
edit(
  sidebar,
  "  const sideLists = useTeamSideLists(state)",
  `  const pacNames = usePacNames({
    renameBot: (botId, name) => {
      if (!remoteClient) return dispatch({ type: "updateBot", botId, patch: { name } });
      void api("/api/bots/" + botId + "/profile", { method: "PATCH", body: JSON.stringify({ name }) })
        .then(({ bot }) => dispatch({ type: "botPatched", bot }))
        .catch((cause) => dispatch({ type: "error", message: cause instanceof Error ? cause.message : String(cause) }));
    },
    addDepartment: (botId, name) => botDrag.finishNaming({ kind: "new", botIds: [botId], name }, name),
    renameDepartment: (section, name) => {
      if (!remoteClient && teamSettingsAllowed !== false) botDrag.finishNaming({ kind: "rename", section }, name);
    },
    deleteDepartment: (name) => {
      if (!remoteClient && teamSettingsAllowed !== false) setDeletingTeam(name);
    },
  });
  const sideLists = useTeamSideLists(state)`,
);
edit(
  sidebar,
  "onRename={(botId) => setRenameRequest(",
  'onRename={(botId) => pacRoster ? pacNames.pick("rename", botId, state.bots.find((bot) => bot.id === botId)?.name) : setRenameRequest(',
);
edit(
  sidebar,
  'onNewSection={density === "icons"',
  'onNewSection={pacRoster ? (botId) => pacNames.pick("new-department", botId) : density === "icons"',
);
edit(
  sidebar,
  "      <BotContextMenu\n",
  "      {pacNames.dialog && createPortal(pacNames.dialog, document.body)}\n$&",
);
// A renamed department's heading would take the focus into this hidden list.
const sidebarSections = "src/components/SidebarSections.tsx";
edit(
  sidebarSections,
  "const focusHeader = (name: string) => requestAnimationFrame(",
  "const focusHeader = (name: string) => !pacRoster && requestAnimationFrame(",
);
edit(sidebarSections, /^/, 'import { pacRoster } from "./PacChrome";\n');
edit(
  "src/App.tsx",
  'aria-label={t("app.openBotList")}',
  'aria-label={t(pacPhone ? "rail.back" : "app.openBotList")} data-pac-open-list=""',
);
// The embedded app has its own React tree. Share Files' artwork without its PAC theme store.
for (const file of ["FileFormatArt.tsx", "fileFormat.ts"]) {
  NodeFS.copyFileSync(
    NodePath.join(here, "../web/src/pac/files", file),
    NodePath.join(work, "src/components/bot-panel", file),
  );
}
const libraryThumbnail = "src/components/bot-panel/LibraryThumbnail.tsx";
edit(
  libraryThumbnail,
  'import { FileTypeIcon } from "../FileTypeIcon";',
  'import { FileFormatArt } from "./FileFormatArt";',
);
edit(libraryThumbnail, /^/, 'import { useColorScheme } from "@/lib/color-scheme";\n');
edit(libraryThumbnail, "  const picture =", '  const dark = useColorScheme() === "dark";\n$&');
edit(
  libraryThumbnail,
  "<FileTypeIcon name={file.name} size={14} />",
  "<FileFormatArt name={file.name} size={36} dark={dark} />",
);
// A reply that links a non-file target such as file:///dev/null must not list a "null" file.
edit(
  "src/components/AttachmentGallery.tsx",
  "    if (!path || !href) return [];\n    const identity = fileIdentity(href);",
  "    if (!path || !href || /^\\/dev\\//.test(path)) return [];\n    const identity = fileIdentity(href);",
);
