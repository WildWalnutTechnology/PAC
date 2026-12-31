/**
 * AIOS reads the computer's MCP servers, skills and plugins from each Harness's own files.
 * The Harness keeps managing its own entries.
 */

export const HARNESS_CAPABILITIES = {
  botSkills: "/pac/harness-capabilities/bot-skills",
  /** GET -> PacHarnessMcpReport. */
  mcpServers: "/pac/harness-capabilities/mcp-servers",
  /** GET -> PacHarnessSkillsReport. */
  skills: "/pac/harness-capabilities/skills",
  /** GET -> PacHarnessPluginsReport. */
  plugins: "/pac/harness-capabilities/plugins",
  /** GET -> PacCapabilityCatalog: connectors and skills, ACO's and the Harnesses' own, in one list. */
  catalog: "/pac/harness-capabilities/catalog",
} as const;

export const PAC_HARNESS_SOURCES = [
  "claude",
  "codex",
  "gemini",
  "cursor",
  "opencode",
  "agents",
  "pi",
  "qwen",
  "copilot",
  "goose",
  "kimi",
  "kimiCode",
  "windsurf",
] as const;
/** Whose config the entry was found in; `agents` is the shared ~/.agents/skills folder. */
export type PacHarnessSource = (typeof PAC_HARNESS_SOURCES)[number];

/**
 * user: available in every project; project: only in one folder (Claude `local` scope);
 * plugin: brought by an installed Claude plugin.
 */
export type PacHarnessScope = "user" | "project" | "plugin";

export interface PacHarnessOrigin {
  source: PacHarnessSource;
  scope: PacHarnessScope;
  /** The config file or skill folder it was read from. */
  file: string;
  /** The folder a project-scoped entry belongs to. */
  project?: string;
  /** The Claude plugin it comes with, e.g. `magicpath@magicpath`. */
  plugin?: string;
  /** Turned off in this Harness's config. */
  disabled?: boolean;
}

export interface PacHarnessMcpServer {
  name: string;
  transport: "stdio" | "http" | "sse";
  /** stdio: the command line, with values that look like keys or tokens masked. */
  command?: string;
  /** http / sse: the address without its query string. */
  url?: string;
  /** Every Harness (and scope) it was found in; the same name added twice shows once. */
  origins: PacHarnessOrigin[];
}

export interface PacHarnessMcpReport {
  servers: PacHarnessMcpServer[];
}

export interface PacHarnessSkill {
  name: string;
  description?: string;
  origins: PacHarnessOrigin[];
}

export interface PacHarnessSkillsReport {
  skills: PacHarnessSkill[];
}

/** Installed plugins, including ones that supply neither skills nor MCP servers. */
export interface PacHarnessPlugin {
  /** The Harness's plugin key (usually name@marketplace), unique within its source. */
  id: string;
  name: string;
  source: "claude" | "codex" | "grok";
  /** User-level setting. A particular project's policy can override it. */
  enabled: boolean;
  /** Omitted when multiple versions are present. */
  version?: string;
  projectOnly?: boolean;
}

export interface PacHarnessPluginsReport {
  plugins: PacHarnessPlugin[];
}

/**
 * One connector or skill an Agent on this computer can use, whoever added it. `managedBy: "aco"`
 * entries are installed, switched and removed in ACO and reach every Harness; `"harness"` entries
 * sit in a Harness's own config, which ACO reads and never changes.
 */
export interface PacCapability {
  kind: "mcp" | "skill";
  /**
   * Unique in the catalog. Connectors: `aco:<name>` or `harness:<name>`. Skills: the key the skill
   * tools take (`shared:<name>`, `user:<name>`, `harness:<name>`).
   */
  key: string;
  name: string;
  description?: string;
  managedBy: "aco" | "harness";
  /** managedBy "harness": the Harnesses whose config holds it, once each. */
  harnesses?: PacHarnessSource[];
  /** managedBy "harness": every place it was found (file, scope, whether it is off there). */
  origins?: PacHarnessOrigin[];
  /** A connector's command line (keys masked) or address. */
  detail?: string;
  /** A Harness entry is off only when every Harness that has it turned it off. */
  enabled: boolean;
  /** Connectors ACO manages: how many tools it offers. */
  tools?: number;
}

export interface PacCapabilityCatalog {
  capabilities: PacCapability[];
}
