import { isCommunity } from "../community.ts";
/**
 * The settings navigation of the PAC App. There are two sets of settings and nothing else: the
 * PAC App's (this App, this device and the account) and the cloud computer's (the one chosen in
 * the picker). A setting belongs to the cloud computer when it changes with the computer.
 */
import { type Msg, msg } from "gt-react";

export const PAC_SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "notch",
  "workspace",
  "notifications",
  "device",
  "account",
  "updates",
  "about",
  "my-pac",
  "performance",
  "hardware",
  "network",
  "proxy",
  "agents",
  "media-generation",
  "code",
  "scheduled-tasks",
  "secrets",
  "privacy",
] as const;
export type PacSettingsSectionId = (typeof PAC_SETTINGS_SECTIONS)[number];

/** Which of the two sets a section is listed under. */
export type PacSettingsDomain = "app" | "computer";
export const PAC_SETTINGS_DOMAINS: ReadonlyArray<PacSettingsDomain> = ["app", "computer"];

/**
 * What a section's settings are saved against: this App only, the account (every computer), or
 * the computer chosen in the picker. Shown as the tag beside the page title.
 */
export type PacSettingsScope = "client" | "account" | "computer";

export interface PacSettingsSection {
  readonly id: PacSettingsSectionId;
  readonly domain: PacSettingsDomain;
  readonly scope: PacSettingsScope;
  readonly label: string | Msg;
}

const allSections: ReadonlyArray<PacSettingsSection> = [
  {
    id: "account",
    domain: "app",
    scope: "account",
    label: msg({ context: "PAC settings section" })`Account & subscription`,
  },
  {
    id: "general",
    domain: "app",
    scope: "client",
    label: msg({ context: "PAC settings section" })`General`,
  },
  {
    id: "appearance",
    domain: "app",
    scope: "client",
    label: msg({
      context: "PAC settings section: colours, fonts and the desktop theme",
    })`Appearance`,
  },
  {
    id: "notch",
    domain: "app",
    scope: "client",
    label: msg`Notch`,
  },
  {
    id: "workspace",
    domain: "app",
    scope: "client",
    label: msg({
      context: "PAC settings section: chat, diffs, shortcuts, voice and screenshots",
    })`Chat & input`,
  },
  // Listed with the App because it is about how the user is alerted; the preferences are still
  // saved on each computer.
  {
    id: "notifications",
    domain: "app",
    scope: "computer",
    label: msg({ context: "PAC settings section" })`Notifications`,
  },
  {
    id: "device",
    domain: "app",
    scope: "client",
    label: msg({
      context: "PAC settings section: what this device lets cloud computers do",
    })`This device`,
  },
  {
    id: "updates",
    domain: "app",
    scope: "client",
    label: msg("Software update"),
  },
  {
    id: "about",
    domain: "app",
    scope: "client",
    label: msg({ context: "PAC settings section" })`About & help`,
  },
  {
    id: "my-pac",
    domain: "computer",
    scope: "computer",
    label: msg({ context: "PAC settings section: state and storage of a computer" })`Overview`,
  },
  {
    id: "performance",
    domain: "computer",
    scope: "computer",
    label: msg({ context: "current computer resource usage" })`Performance`,
  },
  {
    id: "hardware",
    domain: "computer",
    scope: "computer",
    label: msg("Devices and remote control"),
  },
  {
    id: "network",
    domain: "computer",
    scope: "computer",
    label: msg("Network management"),
  },
  {
    id: "proxy",
    domain: "computer",
    scope: "computer",
    label: msg({ context: "PAC settings section: the user's own proxy" })`Proxy`,
  },
  {
    id: "agents",
    domain: "computer",
    scope: "computer",
    label: msg({
      context: "PAC settings section: Agent CLIs, model providers, defaults and usage",
    })`Models & Agents`,
  },
  {
    id: "media-generation",
    domain: "computer",
    scope: "computer",
    label: msg("Media generation"),
  },
  {
    id: "scheduled-tasks",
    domain: "computer",
    scope: "computer",
    label: msg("Scheduled tasks"),
  },
  {
    id: "code",
    domain: "computer",
    scope: "computer",
    label: msg({
      context: "PAC settings section: source control, worktrees, projects and the browser",
    })`Dev environment`,
  },
  {
    id: "secrets",
    domain: "computer",
    scope: "computer",
    label: msg({ context: "PAC settings section: every saved API key, token and password" })`Vault`,
  },
  {
    id: "privacy",
    domain: "computer",
    scope: "computer",
    label: msg({ context: "PAC settings section" })`Data & privacy`,
  },
];

export const isUnavailableSection = (path: string) =>
  isCommunity && /^(?:account|hardware|device|network|egress|updates|notch|my-pac)(?:\/|$)/.test(path);

export const PAC_SETTINGS_NAV = allSections.filter(({ id }) => !isUnavailableSection(id));

export const PAC_SETTINGS_DOMAIN_LABELS: Record<PacSettingsDomain, string | Msg> = {
  app: msg({ context: "product name, keep in English" })`PAC`,
  computer: msg({ context: "PAC settings group: selected cloud computer" })`Cloud computer`,
};

/** The sections of one set, in display order. */
export function pacSettingsDomainSections(
  domain: PacSettingsDomain,
): ReadonlyArray<PacSettingsSection> {
  return PAC_SETTINGS_NAV.filter((section) => section.domain === domain);
}

/**
 * Sections that live in AIOS, with the memory view that shows them. They have no
 * entry in settings; old links to them land there.
 */
export const PAC_SETTINGS_IN_MEMORY = {
  aios: "overview",
  extensions: "discover",
  memory: "library",
  instructions: "instructions",
  connectors: "connectors",
  skills: "skills",
  "cli-tools": "cli",
  plugins: "plugins",
} as const;

/** Where a subpath lands in AIOS, or null when it is a settings page. */
export function pacSettingsMemoryView(subpath: string): string | null {
  const head = subpath.split("/").find((part) => part.length > 0) ?? "";
  return Object.hasOwn(PAC_SETTINGS_IN_MEMORY, head)
    ? PAC_SETTINGS_IN_MEMORY[head as keyof typeof PAC_SETTINGS_IN_MEMORY]
    : null;
}

/**
 * Pages that were merged into another one, by their old subpath (a whole subpath wins over its
 * first segment). Old links keep working and land on the tab that holds the content now.
 */
const PAC_SETTINGS_MOVED: Readonly<Record<string, string>> = {
  "general/appearance": "appearance/interface/all",
  "desktop-theme": "appearance/desktop",
  themes: "appearance/themes",
  "hardware/connection": "network",
  "hardware/egress": "network/egress",
  egress: "network/egress",
  harness: "agents/tools",
  "model-api/threads": "agents/defaults/threads",
  "model-api": "agents/tools",
  browser: "code/browser",
  onboarding: "about",
};

const isSectionId = (value: string): value is PacSettingsSectionId =>
  (PAC_SETTINGS_SECTIONS as readonly string[]).includes(value);

export interface PacSettingsLocation {
  readonly section: PacSettingsSectionId;
  /** The rest after the section, e.g. a device id under `hardware/` or a tab under `workspace/`. */
  readonly rest: string;
}

/**
 * `hardware/dev-1` to its section and rest. A merged page resolves to where its content is now;
 * unknown or empty subpaths open General.
 */
export function resolvePacSettingsLocation(subpath: string): PacSettingsLocation {
  const parts = subpath.split("/").filter((part) => part.length > 0);
  const [head = "", ...rest] = parts;
  if (isUnavailableSection(head)) return { section: "general", rest: "" };
  if (isSectionId(head)) {
    const whole = PAC_SETTINGS_MOVED[parts.join("/")];
    return whole ? resolvePacSettingsLocation(whole) : { section: head, rest: rest.join("/") };
  }
  const whole = Object.hasOwn(PAC_SETTINGS_MOVED, parts.join("/"))
    ? PAC_SETTINGS_MOVED[parts.join("/")]
    : undefined;
  const moved =
    whole ?? (Object.hasOwn(PAC_SETTINGS_MOVED, head) ? PAC_SETTINGS_MOVED[head] : undefined);
  if (moved === undefined) return { section: "general", rest: "" };
  const kept = whole === undefined ? rest : [];
  return resolvePacSettingsLocation([moved, ...kept].join("/"));
}

/** The subpath a location is served at, so an old link can be replaced by the current one. */
export function pacSettingsSubpath(location: PacSettingsLocation): string {
  return location.rest ? `${location.section}/${location.rest}` : location.section;
}

export function pacSettingsSection(id: PacSettingsSectionId): PacSettingsSection {
  return allSections.find((section) => section.id === id)!;
}

/**
 * Maps legacy workspace `/settings/<section>` routes into the PAC settings so deep links, search
 * items and keyboard shortcuts never fall back to the old settings modal.
 */
const LEGACY_SETTINGS_TO_PAC_SUBPATH: Readonly<Record<string, string>> = {
  "": "general",
  general: "general",
  appearance: "appearance/interface/all",
  chat: "workspace/chat",
  diffs: "workspace/diffs",
  keybindings: "workspace/keybindings",
  voice: "workspace/voice",
  "snap-shot": "workspace/snap-shot",
  providers: "agents/tools",
  "media-generation": "media-generation",
  tools: "connectors",
  threads: "agents/defaults/threads",
  browser: "code/browser",
  integrations: "code/browser",
  devices: "hardware/devices",
  connections: "hardware",
  network: "network",
  egress: "network/egress",
  "scheduled-tasks": "scheduled-tasks",
  "source-control": "code/source-control",
  worktrees: "code/worktrees",
  projects: "code/projects",
  secrets: "secrets",
  access: "privacy",
  archived: "privacy",
  maintenance: "my-pac/maintenance",
  storage: "my-pac/maintenance",
  diagnostics: "my-pac/diagnostics",
  labs: "about/labs",
  notch: "notch",
  about: "about",
  "open-source-licenses": "about/licenses",
};

const SETTINGS_TARGETS: Readonly<Record<string, string>> = {
  notifications: "notifications",
  "thread-notifications": "notifications",
  "pac-notch": "notch",
  "in-app-notifications": "notifications",
  "project-defaults": "agents/defaults",
  "default-model": "agents/defaults",
  "fallback-model": "agents/defaults",
  "default-permissions": "agents/defaults",
  "compact-idle-threads": "agents/defaults/threads",
  "usage-providers": "agents/usage",
  "text-generators": "agents/defaults/threads",
  "provider-auto-update": "agents/updates",
  "provider-health-check-interval": "agents/updates",
  "shared-panel-width": "appearance/chat",
  "chat-width": "appearance/chat",
  "html-preview-width": "appearance/chat",
  "thread-details-items": "appearance/chat",
  "sidebar-row-layout": "appearance/chat",
  "effort-display": "appearance/chat",
  "math-rendering": "appearance/chat",
  "word-wrap": "appearance/chat",
  "panel-animations": "appearance/chat",
  "environment-identification": "appearance/chat",
  "composer-context": "appearance/chat",
  "app-version": "about",
  "privacy-policy": "privacy",
  "secret-providers": "secrets/providers",
  "secret-providers-add": "secrets/providers",
};

export function pacSettingsSubpathForLegacyPath(pathname: string, hash = ""): string | null {
  const trimmed = pathname.replace(/\/+$/u, "");
  if (trimmed === "/settings") return "general";
  if (!trimmed.startsWith("/settings/")) return null;
  const target = hash.replace(/^#/, "");
  if (Object.hasOwn(SETTINGS_TARGETS, target)) return SETTINGS_TARGETS[target]!;
  const slug = trimmed.slice("/settings/".length).split("/")[0] ?? "";
  return Object.hasOwn(LEGACY_SETTINGS_TO_PAC_SUBPATH, slug)
    ? LEGACY_SETTINGS_TO_PAC_SUBPATH[slug]!
    : "general";
}
