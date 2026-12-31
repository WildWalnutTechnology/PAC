import { isCommunity } from "../community";
import type { ServerProvider } from "@t3tools/contracts";
import { cleanSearch as clean, searchAgents } from "./agentSearch.logic";
import { mSource, msg, type Msg } from "gt-react";

import { searchSettings, type SettingsSearchItem } from "~/components/settings/settingsSearch";
import { PAC_ROUTER_NAME } from "../website";
import { MEMORY_NAV } from "../memory/memoryNav.logic";
import {
  isUnavailableSection,
  PAC_SETTINGS_DOMAIN_LABELS,
  PAC_SETTINGS_IN_MEMORY,
  PAC_SETTINGS_NAV,
  pacSettingsSection,
  pacSettingsSubpathForLegacyPath,
  resolvePacSettingsLocation,
  type PacSettingsSectionId,
} from "./nav.logic";

export interface NavSearchMatch {
  readonly key: string;
  readonly title: string;
  readonly sectionLabel: string;
  readonly subpath: string;
  readonly targetId?: string;
}

interface Destination {
  readonly title: string | Msg;
  readonly aliases?: readonly (string | Msg)[];
  readonly group?: string | Msg;
  readonly subpath:
    | PacSettingsSectionId
    | `${PacSettingsSectionId}/${string}`
    | keyof typeof PAC_SETTINGS_IN_MEMORY;
  readonly keywords?: string | Msg;
  readonly targetId?: string;
}

// A destination represents an action or tab absent from the upstream row index.
// Both the UI language and the original names are searchable.
const destinations: readonly Destination[] = [
  { title: msg("Display"), subpath: "general", targetId: "display" },
  { title: msg("Projects"), subpath: "general", targetId: "sidebar" },
  { title: msg("Confirmations"), subpath: "general", targetId: "confirmations" },
  {
    title: msg("Usage bar"),
    aliases: [msg("Show usage consumed")],
    subpath: "general",
    targetId: "usage-limits-show-used",
  },
  {
    title: msg("Software update"),
    aliases: [msg("Automatically update installed apps")],
    subpath: "updates",
    keywords: msg(
      "Update PAC ACO system upgrade installed apps automatic updates check for updates",
    ),
  },
  {
    title: msg("Agent tool updates"),
    subpath: "agents/updates",
    keywords: msg("Update Harness CLI Agent upgrade version Codex Claude Code Gemini OpenCode"),
  },
  {
    title: msg("Manage models"),
    aliases: [msg("Models")],
    subpath: "agents/models",
    keywords: msg("Model list favorites show hide order"),
  },
  {
    title: msg("Add a model"),
    subpath: "agents/models",
    targetId: "add-model",
    keywords: msg("Add model custom model ID configure models"),
  },
  {
    title: msg("Add an Agent"),
    subpath: "agents/add",
    targetId: "add-agent",
    keywords: msg("Add Agent new provider connect ACP"),
  },
  {
    title: msg("Agent sign-in and installation"),
    aliases: [msg({ context: "PAC Agent settings tab" })`Agents`, msg("Enabled Agents")],
    subpath: "agents/tools",
    keywords: msg("Login log in install enable add Codex Claude Code Gemini OpenCode CLI"),
  },
  {
    title: msg("Agent accounts"),
    subpath: "agents/tools",
    keywords: msg("Switch account switch accounts log in change sign-in service account"),
  },
  {
    title: msg("Defaults & permissions"),
    subpath: "agents/defaults",
  },
  {
    title: msg("Session preferences"),
    subpath: "agents/defaults/threads",
    targetId: "thread-options",
  },
  {
    title: msg("Default model"),
    subpath: "agents/defaults",
    targetId: "default-model",
    keywords: msg("Choose model switch model change default model replace model"),
  },
  {
    title: msg("Default permissions"),
    aliases: [msg("Permissions and approvals")],
    subpath: "agents/defaults",
    targetId: "default-permissions",
    keywords: msg("Agent access approvals sandbox autonomy"),
  },
  {
    title: msg("Media generation"),
    subpath: "media-generation",
    keywords: msg(
      "Generate images video audio music song default priority order Codex Antigravity PaxAI Veo Suno MiniMax Pacli PAC Router MCP",
    ),
  },
  {
    title: msg("Images"),
    aliases: [msg("Image model")],
    subpath: "media-generation",
    targetId: "media-image",
  },
  {
    title: msg("Videos"),
    aliases: [msg("Video model")],
    subpath: "media-generation",
    targetId: "media-video",
  },
  { title: msg("Audio"), subpath: "media-generation", targetId: "media-audio" },
  {
    title: msg("API credit"),
    aliases: [PAC_ROUTER_NAME, msg("Balance"), msg("Top up")],
    subpath: "account/credit",
    targetId: "api-credit",
    keywords: msg("API credit usage balance top up model pricing"),
  },
  {
    title: msg("Usage limits"),
    aliases: [msg("Usage")],
    subpath: "agents/usage",
    keywords: msg("Quota remaining weekly tokens"),
  },
  {
    title: msg("Usage sources"),
    aliases: [msg("Usage providers")],
    subpath: "agents/usage",
    targetId: "usage-providers",
  },
  {
    title: msg("Text generators"),
    aliases: [msg("Text generation")],
    subpath: "agents/defaults/threads",
    targetId: "text-generators",
  },
  {
    title: msg("Provider health check interval"),
    aliases: [msg("Advanced Agent settings")],
    subpath: "agents/updates",
    targetId: "provider-health-check-interval",
  },
  {
    title: msg("Automatically update provider CLIs"),
    subpath: "agents/updates",
    targetId: "provider-auto-update",
  },
  {
    title: msg("Compact idle threads"),
    subpath: "agents/defaults/threads",
    targetId: "compact-idle-threads",
  },
  {
    title: msg("Colours & fonts"),
    aliases: [msg("Interface")],
    subpath: "appearance/interface",
  },
  {
    title: msg("Colour mode"),
    aliases: [msg("Colours")],
    subpath: "appearance",
    targetId: "colour-mode",
    keywords: msg("Dark mode light mode theme"),
  },
  {
    title: msg("Contrast"),
    aliases: [msg("High contrast")],
    subpath: "appearance",
    targetId: "setting-appearance-contrast",
    keywords: msg("High contrast darkens text and borders, for bright surroundings."),
  },
  {
    title: msg("Fonts"),
    aliases: [
      msg("Interface and prompts"),
      msg("Code and terminal"),
      msg("Text size"),
      msg("Chat font chat text size message font"),
    ],
    subpath: "appearance",
    targetId: "fonts",
    keywords: msg("Font size typeface terminal code"),
  },
  {
    title: msg("Interface font"),
    aliases: [msg("Interface font size")],
    subpath: "appearance",
    targetId: "interface-font",
  },
  {
    title: msg("Prompt font"),
    aliases: [msg("Prompt font size")],
    subpath: "appearance",
    targetId: "prompt-font",
  },
  {
    title: msg("Code font"),
    aliases: [msg("Code font size")],
    subpath: "appearance",
    targetId: "code-font",
  },
  {
    title: msg("Terminal font"),
    aliases: [msg("Terminal font size")],
    subpath: "appearance",
    targetId: "terminal-font",
  },
  {
    title: msg("Desktop theme"),
    aliases: [msg("Desktop Settings"), msg("Desktop wallpaper"), msg("Live wallpapers")],
    subpath: "appearance/desktop",
    keywords: msg("Wallpaper background"),
  },
  {
    title: msg("Edit widgets"),
    aliases: [msg("Widgets"), msg("Show widgets"), msg("Add widget"), msg("Remove widget")],
    subpath: "appearance/desktop",
    targetId: "desktop-widgets",
  },
  {
    title: msg({ context: "PAC settings tab: the theme store" })`Theme store`,
    aliases: [msg("Themes")],
    subpath: "appearance/themes",
  },
  {
    title: msg("Chat display"),
    aliases: [msg("Chat layout, rendering and motion")],
    subpath: "appearance/chat",
    targetId: "appearance-interface",
  },
  { title: msg("Chat"), subpath: "workspace/chat" },
  { title: msg("Composer"), subpath: "workspace/chat", targetId: "composer" },
  { title: msg("Follow-ups"), subpath: "workspace/chat", targetId: "follow-ups" },
  { title: msg("Subagents and side chats"), subpath: "workspace/chat", targetId: "side-threads" },
  { title: msg("Opening threads"), subpath: "workspace/chat", targetId: "opening-threads" },
  { title: msg("Activity"), subpath: "workspace/chat", targetId: "activity" },
  { title: msg("Screen reader"), subpath: "workspace/chat", targetId: "screen-reader" },
  { title: msg("Code diffs"), subpath: "workspace/diffs", keywords: msg("Diff compare changes") },
  {
    title: msg("Keyboard shortcuts"),
    aliases: [msg("Keybindings")],
    subpath: "workspace/keybindings",
    keywords: msg("Keyboard shortcuts hotkeys"),
  },
  {
    title: msg("Send shortcut"),
    subpath: "workspace/chat",
    targetId: "send-shortcut",
    keywords: msg("Send message Enter return key keyboard shortcut"),
  },
  { title: msg("Voice"), subpath: "workspace/voice", keywords: msg("Dictation microphone") },
  { title: msg("Screenshots"), subpath: "workspace/snap-shot", keywords: "SnapShot" },
  {
    title: msg("Quiet hours"),
    aliases: [msg("Do not disturb")],
    subpath: "notifications",
    targetId: "quiet-hours",
    keywords: msg("Do not disturb mute notification schedule"),
  },
  {
    title: msg("Event notifications"),
    aliases: [msg("Email notifications"), msg("System notification")],
    subpath: "notifications",
    targetId: "notification-events",
    keywords: msg("Alerts approval task finished"),
  },
  { title: msg("Inside the App"), subpath: "notifications", targetId: "in-app-notifications" },
  { title: msg("Local Agent"), subpath: "device", keywords: msg("This device permissions") },
  {
    title: msg("Account information"),
    aliases: [msg("My friends")],
    subpath: "account/profile",
  },
  {
    title: msg("Subscriptions & bills"),
    aliases: [msg("Subscriptions"), msg("Manage subscriptions")],
    subpath: "account/billing",
    targetId: "subscriptions",
  },
  {
    title: msg("Bill history"),
    aliases: [msg("Bills"), msg("View bills"), "Billing"],
    keywords: msg("See and download your invoices."),
    subpath: "account/billing",
    targetId: "bills",
  },
  {
    title: msg("Account & subscription"),
    subpath: "account",
    keywords: msg("PAC account billing sign in subscription plan sign out switch account"),
  },
  { title: msg("Experimental features (Labs)"), subpath: "about/labs", targetId: "labs" },
  { title: msg("Versions"), subpath: "about", targetId: "app-version", keywords: "PAC ACO" },
  {
    title: msg("Send feedback"),
    subpath: "about",
    targetId: "feedback",
    keywords: msg("Help support guide"),
  },
  {
    title: msg("Open source licences"),
    subpath: "about/licenses",
    targetId: "open-source-licenses",
    keywords: "licenses",
  },
  {
    title: msg("Activity manager"),
    subpath: "performance",
    keywords: msg("Power mode"),
  },
  {
    title: msg("Switch cloud computer"),
    subpath: "my-pac",
    targetId: "switch-computer",
    keywords: msg("Switch computer change computer switch cloud computer"),
  },
  {
    title: msg("Storage"),
    subpath: "my-pac",
    targetId: "storage",
    keywords: msg("Disk space storage space"),
  },
  {
    title: msg("Build output and logs"),
    aliases: [
      msg("Clean up"),
      msg("Disk cleanup"),
      msg("Clear cache"),
      msg("Clean up this computer"),
    ],
    subpath: "my-pac",
    targetId: "manual-cleanup",
    group: msg("Storage"),
    keywords: msg("Free up space clear cache clean caches remove build files clear logs"),
  },
  {
    title: msg("Automatic cleanup rules"),
    aliases: [msg("Maintenance & artifact cleanup"), msg("Artifacts and logs")],
    subpath: "my-pac/maintenance",
    targetId: "storage-artifacts",
    group: msg("Background activity"),
  },
  {
    title: msg("Restart service"),
    aliases: [msg("ACO service")],
    subpath: "my-pac",
    targetId: "restart-service",
    keywords: msg("Restart ACO service reconnect computer"),
  },
  {
    title: msg("Data export and migration"),
    aliases: [
      msg("Export all data"),
      msg("Export and download"),
      msg("Download ZIP"),
      msg("Restore from backup"),
      msg("Migrate to a new ACO"),
    ],
    subpath: "my-pac",
    targetId: "portability",
  },
  {
    title: msg("Backups and exports"),
    aliases: [msg("Backups"), msg("Home folder")],
    subpath: "my-pac",
    targetId: "backups",
    keywords: msg("Backup restore"),
  },
  { title: msg("Background activity"), subpath: "my-pac/maintenance", targetId: "background" },
  { title: msg("Diagnostics & telemetry"), subpath: "my-pac/diagnostics" },
  {
    title: msg("Devices for Agents"),
    aliases: [msg("Hardware"), msg("Devices")],
    subpath: "hardware",
    keywords: msg("Pair add device connect phone computer"),
  },
  {
    title: msg("Agent access"),
    aliases: [msg("Remote control by Agents")],
    subpath: "hardware",
    targetId: "agent-access",
  },
  { title: msg("Simulators & device sources"), subpath: "hardware/devices" },
  {
    title: msg("Connection status"),
    subpath: "network",
    keywords: msg(
      "Connection mode direct auto PAC Channel relay network public egress IP latency network interfaces",
    ),
  },
  {
    title: msg("Signed in today"),
    subpath: "network/logins",
  },
  {
    title: msg({
      context: "PAC settings section: computer-wide outbound tunnel (virtual network card)",
    })`Shared egress`,
    subpath: "network/egress",
    keywords: msg("Proxy exit IP address mihomo"),
  },
  {
    title: msg({ context: "PAC settings section: the user's own proxy" })`Proxy`,
    subpath: "proxy",
    keywords: msg("Home IP residential proxy HTTP SOCKS5 exit IP Agent computer terminal"),
  },
  {
    title: msg("Source control & PRs"),
    subpath: "code/source-control",
  },
  {
    title: msg("Projects & scripts"),
    subpath: "code/projects",
    keywords: msg("Startup scripts projects"),
  },
  { title: msg("Worktrees"), subpath: "code/worktrees", keywords: "Git worktree" },
  {
    title: msg({ context: "PAC settings section: built-in browser" })`Browser`,
    aliases: [msg("Cloud browser")],
    subpath: "code/browser",
    keywords: "Chrome",
  },
  {
    title: msg("Scheduled tasks"),
    aliases: [msg("New task"), msg("Create task")],
    subpath: "scheduled-tasks",
    keywords: msg("Automations reminders recurring tasks"),
  },
  {
    title: msg("API keys and passwords"),
    aliases: [msg("Add item")],
    subpath: "secrets",
    keywords: msg("API key token password credentials vault"),
  },
  {
    title: msg("External secret sources (1Password)"),
    subpath: "secrets/providers",
    targetId: "secret-providers",
  },
  {
    title: msg("Keep sessions for"),
    aliases: [msg("Session data")],
    subpath: "privacy",
    targetId: "session-retention",
  },
  {
    title: msg("Devices signed in to this computer"),
    aliases: [msg("Authorised devices"), "Authorized devices"],
    subpath: "privacy",
    targetId: "authorised-devices",
    keywords: msg("Manage login devices remove a device sign out old devices"),
  },
  {
    title: msg("Archived sessions"),
    subpath: "privacy",
    targetId: "archived",
    keywords: msg("Archive restore conversations"),
  },
  {
    title: msg("Export all sessions"),
    subpath: "privacy",
    targetId: "export-sessions",
    keywords: msg("Export data history"),
  },
  {
    title: msg("Delete all sessions"),
    aliases: [msg("Permanent deletion")],
    subpath: "privacy",
    targetId: "delete-sessions",
    keywords: msg(
      "Clear chat clear history delete data remove conversations delete chats delete conversation",
    ),
  },
  {
    title: msg("Product analytics"),
    aliases: [
      msg("Usage data"),
      msg("Product analytics policy"),
      msg("Allow PostHog analytics on this device"),
    ],
    subpath: "privacy",
    targetId: "product-analytics",
    keywords: msg("Usage data analytics telemetry reporting"),
  },
  {
    title: msg("Privacy policy"),
    subpath: "privacy",
    targetId: "privacy-policy",
  },
];

// Keep moved capabilities discoverable without creating a second copy of their settings.
const memoryKeywords = {
  aios: msg("AI memory and tools"),
  extensions: msg("GitHub extension catalog"),
  memory: msg("AI memory archive and drafts"),
  instructions: msg("Global instructions"),
  connectors: msg("MCP servers connectors integrations"),
  skills: msg("Skills install manage skills"),
  "cli-tools": msg("CLI tools command line"),
  plugins: msg("Claude Code and Codex plugins"),
} satisfies Record<keyof typeof PAC_SETTINGS_IN_MEMORY, string | Msg>;
const memoryDestinations: readonly Destination[] = (
  Object.keys(memoryKeywords) as (keyof typeof memoryKeywords)[]
).flatMap((subpath) => {
  const view = MEMORY_NAV.find((entry) => entry.id === PAC_SETTINGS_IN_MEMORY[subpath]);
  return view
    ? [
        {
          title: subpath === "aios" ? "AIOS" : view.label,
          subpath,
          keywords: memoryKeywords[subpath],
        },
      ]
    : [];
});

export function suggestedSettings(translate: (message: string | Msg) => string) {
  return ["agents/add", "agents/models", "updates"].map((subpath) => {
    const item = destinations.find((destination) => destination.subpath === subpath)!;
    const section = pacSettingsSection(resolvePacSettingsLocation(subpath).section);
    const label = translate(section.label);
    const title = translate(item.title);
    return {
      key: subpath,
      subpath,
      ...(item.targetId ? { targetId: item.targetId } : {}),
      title,
      sectionLabel: title === label ? translate(PAC_SETTINGS_DOMAIN_LABELS[section.domain]) : label,
    } satisfies NavSearchMatch;
  });
}

export function searchPacSettings(
  query: string,
  upstream: readonly SettingsSearchItem[],
  translate: (message: string | Msg) => string = mSource,
  providers: readonly ServerProvider[] = [],
): NavSearchMatch[] {
  const term = clean(query);
  if (!term) return [];
  const agents = searchAgents(term, providers, translate);
  if (agents.length) return agents;
  // A recipient may precede the account in Chinese. Exact account names above take priority.
  if (/^[为给]/u.test(term)) {
    const recipient = searchAgents(term.slice(1), providers, translate);
    if (recipient.length) return recipient;
  }
  const tokens = query
    .normalize("NFKC")
    .trim()
    .split(/\s+|(?<=\p{Script=Han})(?=[a-z0-9])|(?<=[a-z0-9])(?=\p{Script=Han})/iu)
    .map(clean)
    .filter(Boolean);
  const results: NavSearchMatch[] = [];
  const seen = new Set<string>();
  const append = (title: string, subpath: string, targetId?: string, group?: string | Msg) => {
    if (isUnavailableSection(subpath) || (isCommunity && targetId === "switch-computer")) return;
    if (Object.hasOwn(PAC_SETTINGS_IN_MEMORY, subpath)) {
      results.push({ key: subpath, title, sectionLabel: "AIOS", subpath });
      return;
    }
    const section = pacSettingsSection(resolvePacSettingsLocation(subpath).section);
    const label =
      subpath === "about/labs" ? translate(msg("Experimental features")) : translate(section.label);
    const key = `${section.id}:${clean(title)}`;
    if (seen.has(key) || (targetId && seen.has(`#${targetId}`))) return;
    seen.add(key);
    if (targetId) seen.add(`#${targetId}`);
    results.push({
      key,
      title,
      sectionLabel: group
        ? `${label} › ${translate(group)}`
        : title === label
          ? translate(PAC_SETTINGS_DOMAIN_LABELS[section.domain])
          : label,
      subpath,
      ...(targetId ? { targetId } : {}),
    });
  };
  const rank = ({ title, aliases = [], keywords = "" }: Destination) => {
    const labels = [title, ...aliases].flatMap((name) => [
      clean(translate(name)),
      clean(mSource(name)),
    ]);
    if (labels.includes(term)) return 4;
    if (labels.some((label) => label.startsWith(term))) return 3;
    if (labels.some((label) => label.includes(term))) return 2;
    const fields = [...labels, clean(translate(keywords)), clean(mSource(keywords))];
    return tokens.every((token) => fields.some((field) => field.includes(token))) ? 1 : 0;
  };
  const items: Destination[] = [
    // The platform-gated row index already supplies the notch and its search synonyms.
    ...PAC_SETTINGS_NAV.filter((section) => section.id !== "notch").map((section) => ({
      title: section.label,
      subpath: section.id,
      keywords: section.id,
    })),
    ...destinations,
    ...memoryDestinations,
  ];
  for (const { item, score } of items
    .map((item) => ({ item, score: rank(item) }))
    .sort((a, b) => b.score - a.score)) {
    if (score) append(translate(item.title), item.subpath, item.targetId, item.group);
  }

  const storageCleanup = results[0]?.targetId === "manual-cleanup";
  for (const item of searchSettings(query, upstream, translate)) {
    // A broad cleanup query should offer each task once, without surfacing a destructive shortcut.
    if (
      storageCleanup &&
      (item.id === "storage-delete-now" ||
        (item.to === "/settings/voice" && item.id !== "speech-post-processing"))
    )
      continue;
    // These upstream pages have different controls or live outside PAC settings.
    if (
      item.id === "navigation-entries" ||
      item.id === "working-shelf" ||
      [
        "/settings/tools",
        "/settings/access",
        "/settings/about",
        "/settings/connections",
        "/settings/archived",
        "/settings/secrets",
      ].includes(item.to)
    )
      continue;
    const target = item.targetId ?? item.id;
    const subpath = pacSettingsSubpathForLegacyPath(item.to, target);
    if (subpath) append(translate(item.title), subpath, target);
  }
  return results;
}
