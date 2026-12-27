/**
 * What ACO hands a Harness session when it starts (04 · 4.11): modules register here, T3's Codex
 * and Claude Code adapters read here. The adapters have no runtime context at the spawn site, so
 * the registry is process-wide; a module registers at start and disposes at stop.
 */
import { secretNameProblem } from "@t3tools/pac-contracts";

interface SessionEnvOptions {
  /** Background helpers need the same display isolation without replacing the task's token. */
  readonly issueDesktopToken?: boolean;
}

export type SessionEnvProvider = (
  threadId: string,
  providerSessionId?: string,
  options?: SessionEnvOptions,
) => Record<string, string> | undefined;

/** A PAC skill a new thread is told about; the Harness lists the skills installed into it itself. */
export interface SessionSkill {
  key: string;
  description?: string;
}
export type SessionSkillsProvider = () => Promise<ReadonlyArray<SessionSkill>>;
export type SessionDesktopProvider = () => Promise<string | undefined>;
export type SessionSpaceContextProvider = (threadId: string) => Promise<string | undefined>;

const PROXY_NAME =
  /^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|http_proxy|https_proxy|all_proxy|no_proxy)$/;

/**
 * Who may add environment variables, in the order they are applied (a later slot wins), and the
 * names each may set. A slot cannot reach outside its names, whatever its provider returns.
 */
const ENV_SLOTS = {
  // 密钥与环境变量: never a name the Harness itself runs on (secretNameProblem).
  secrets: (name: string) => secretNameProblem(name) === null,
  // 出口 IP: the chosen address wins over a proxy kept in the secrets.
  egress: (name: string) => PROXY_NAME.test(name),
  // A long-lived provider can serve many tasks. Never change the server's own temp directory.
  taskTemp: (name: string) => ["TMPDIR", "TMP", "TEMP", "PAC_TASK_CACHE"].includes(name),
  // Only the runtime's desktop broker can install the task launchers or replace an outer display.
  desktop: (name: string) =>
    [
      "PATH",
      "PAC_BUILD_PATH",
      "DISPLAY",
      "WAYLAND_DISPLAY",
      "XAUTHORITY",
      "CHROME_USER_DATA_DIR",
      "BASH_ENV",
      "BROWSER",
      "PAC_DESKTOP_TOKEN",
    ].includes(name),
} as const;

export type SessionEnvSlot = keyof typeof ENV_SLOTS;

const envProviders = new Map<SessionEnvSlot, SessionEnvProvider>();
let skillsProvider: SessionSkillsProvider | undefined;
let desktopProvider: SessionDesktopProvider | undefined;
let workGuide: string | undefined;
type MachineContextProvider = (threadId: string) => string | undefined;
let machineProvider: MachineContextProvider | undefined;

export function contributeSessionMachineContext(provider: MachineContextProvider) {
  machineProvider = provider;
  return () => {
    if (machineProvider === provider) machineProvider = undefined;
  };
}

export function pacSessionMachineContext(threadId: string) {
  if (!threadId) return undefined;
  try {
    return machineProvider?.(threadId);
  } catch {
    return undefined;
  }
}

export function contributeSessionWorkGuide(guide: string) {
  workGuide = guide;
  return () => {
    if (workGuide === guide) workGuide = undefined;
  };
}

let spaceContextProvider: SessionSpaceContextProvider | undefined;

/** Registers a slot's provider (replacing an earlier one); the disposer removes only this one. */
export function contributeSessionEnv(slot: SessionEnvSlot, provider: SessionEnvProvider) {
  envProviders.set(slot, provider);
  return () => {
    if (envProviders.get(slot) === provider) envProviders.delete(slot);
  };
}

/** Registers the list of PAC skills a new thread is shown, the ones in use first. */
export function contributeSessionSkills(provider: SessionSkillsProvider) {
  skillsProvider = provider;
  return () => {
    if (skillsProvider === provider) skillsProvider = undefined;
  };
}

/** Registers the lightweight desktop + installed apps directory injected on turn 1. */
export function contributeSessionDesktop(provider: SessionDesktopProvider) {
  desktopProvider = provider;
  return () => {
    if (desktopProvider === provider) desktopProvider = undefined;
  };
}

/** Registers the live per-thread Space & active app context appended on each turn. */
export function contributeSessionSpaceContext(provider: SessionSpaceContextProvider) {
  spaceContextProvider = provider;
  return () => {
    if (spaceContextProvider === provider) spaceContextProvider = undefined;
  };
}

/** Which slots have a provider, in the order they are applied (diagnostics and tests). */
export const sessionEnvSlots = (): SessionEnvSlot[] =>
  (Object.keys(ENV_SLOTS) as SessionEnvSlot[]).filter((slot) => envProviders.has(slot));

/** Drops every registration; for tests. */
export function resetSessionContext() {
  envProviders.clear();
  skillsProvider = undefined;
  desktopProvider = undefined;
  spaceContextProvider = undefined;
  workGuide = undefined;
  machineProvider = undefined;
}

/** Environment a thread's Harness is started with. A provider that throws adds nothing. */
export const pacHarnessEnvironment = (
  threadId: string | null | undefined,
  providerSessionId?: string,
  options?: SessionEnvOptions,
): Record<string, string> => {
  if (!threadId) return {};
  const env: Record<string, string> = {};
  for (const slot of Object.keys(ENV_SLOTS) as SessionEnvSlot[]) {
    const allowed = ENV_SLOTS[slot];
    let values: Record<string, string> | undefined;
    try {
      const provider = envProviders.get(slot);
      values =
        slot === "desktop"
          ? provider?.(threadId, providerSessionId, options)
          : provider?.(threadId);
    } catch {
      continue;
    }
    for (const [name, value] of Object.entries(values ?? {})) {
      if ((name === "BASH_ENV" || slot === "taskTemp") && env[name] !== undefined) continue;
      if (typeof value === "string" && allowed(name)) env[name] = value;
    }
  }
  return env;
};

/** Codex: one app-server serves many threads, so per-thread values go into the thread's shell environment policy. */
export const pacCodexThreadConfig = (
  threadId: string | null | undefined,
  providerSessionId?: string,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(pacHarnessEnvironment(threadId, providerSessionId)).map(([key, value]) => [
      `shell_environment_policy.set.${key}`,
      value,
    ]),
  );

/** PAC skills a new thread is told about; none while the skills module is not running. */
export const pacSessionSkills = async (): Promise<ReadonlyArray<SessionSkill>> => {
  try {
    return (await skillsProvider?.()) ?? [];
  } catch {
    return [];
  }
};

/** Compact desktop spaces & installed apps directory for turn-1 system context. */
export const pacSessionDesktopDirectory = async (): Promise<string | undefined> => {
  try {
    const text = await desktopProvider?.();
    return text?.trim() || undefined;
  } catch {
    return undefined;
  }
};

/** Dynamic per-thread active Space / App document context for model turns. */
export const pacSessionSpaceContext = async (threadId: string): Promise<string | undefined> => {
  if (!threadId) return undefined;
  try {
    const text = await spaceContextProvider?.(threadId);
    return [text?.trim(), workGuide].filter(Boolean).join("\n") || undefined;
  } catch {
    return undefined;
  }
};
