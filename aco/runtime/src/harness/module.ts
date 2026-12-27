// oxlint-disable effecttsgo/node-builtin-import -- Reads and writes Claude Code's settings file outside Effect.
/**
 * Harness CLI · 权限与审批 for Claude Code: per-action rules and a command list, kept in Claude
 * Code's own `~/.claude/settings.json` (`permissions.allow / ask / deny`), which T3's Claude
 * driver loads with the user setting source. Entries PAC does not manage are left as they are.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  HARNESS,
  HARNESS_CLI,
  PAC_ACTION_LEVELS,
  PAC_HARNESS_ACTIONS,
  type PacActionLevel,
  type PacClaudePermissions,
  type PacHarnessAction,
} from "@t3tools/pac-contracts";

import { json, type PacLoginEnvironment, type PacModule, type PacT3Access } from "../module.ts";
import { PacHttpError, readJson, requireString } from "../util.ts";
import { CliLogins } from "./cliLogin.ts";

const ACTION_TOOLS: Record<PacHarnessAction, readonly string[]> = {
  command: ["Bash"],
  files: ["Edit", "Write"],
  network: ["WebFetch", "WebSearch"],
};
const LISTS = ["allow", "ask", "deny"] as const;
type RuleList = (typeof LISTS)[number];
const BASH_RULE = /^Bash\((.+)\)$/;

type Settings = Record<string, unknown> & {
  permissions?: Record<string, unknown> &
    Partial<Record<RuleList, string[]>> & {
      additionalDirectories?: string[];
    };
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const commandOf = (rule: string): string | null => {
  const inner = BASH_RULE.exec(rule)?.[1];
  return inner === undefined ? null : inner.replace(/:\*$/u, "");
};

const ruleOf = (command: string): string =>
  `Bash(${/[*:]/u.test(command) ? command : `${command}:*`})`;

export function readClaudePermissions(settings: Settings): PacClaudePermissions {
  const permissions = settings.permissions ?? {};
  const lists = Object.fromEntries(
    LISTS.map((list) => [list, strings(permissions[list])]),
  ) as Record<RuleList, string[]>;
  const level = (action: PacHarnessAction): PacActionLevel => {
    const tools = ACTION_TOOLS[action];
    for (const list of ["deny", "ask", "allow"] as const) {
      if (tools.every((tool) => lists[list].includes(tool))) return list;
    }
    return "default";
  };
  return {
    actions: Object.fromEntries(PAC_HARNESS_ACTIONS.map((a) => [a, level(a)])) as Record<
      PacHarnessAction,
      PacActionLevel
    >,
    commands: {
      allow: lists.allow.flatMap((rule) => commandOf(rule) ?? []),
      deny: lists.deny.flatMap((rule) => commandOf(rule) ?? []),
    },
    directories: strings(permissions.additionalDirectories),
  };
}

function cleanCommands(value: unknown): string[] {
  return [
    ...new Set(
      strings(value)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ].map((entry) => {
    if (entry.length > 200 || /[()\n]/u.test(entry)) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`Not a command prefix: ${entry.slice(0, 40)}`,
      );
    }
    return entry;
  });
}

/** Rewrites only PAC's entries: the action tools, Bash(...) rules and the extra folders. */
export function applyClaudePermissions(settings: Settings, input: unknown): Settings {
  const body = (typeof input === "object" && input !== null ? input : {}) as Partial<
    Record<keyof PacClaudePermissions, unknown>
  >;
  const current = readClaudePermissions(settings);
  const actions = { ...current.actions };
  const requested = (body.actions ?? {}) as Record<string, unknown>;
  for (const action of PAC_HARNESS_ACTIONS) {
    const level = requested[action];
    if (level === undefined) continue;
    if (!PAC_ACTION_LEVELS.includes(level as PacActionLevel)) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`${action} must be default, allow, ask or deny.`,
      );
    }
    actions[action] = level as PacActionLevel;
  }
  const commandsInput = (body.commands ?? {}) as Record<string, unknown>;
  const commands = {
    allow:
      commandsInput.allow === undefined
        ? current.commands.allow
        : cleanCommands(commandsInput.allow),
    deny:
      commandsInput.deny === undefined ? current.commands.deny : cleanCommands(commandsInput.deny),
  };
  const directories =
    body.directories === undefined
      ? current.directories
      : [
          ...new Set(
            strings(body.directories)
              .map((entry) => entry.trim())
              .filter(Boolean),
          ),
        ];

  const managed = new Set(Object.values(ACTION_TOOLS).flat());
  const permissions = { ...settings.permissions };
  for (const list of LISTS) {
    permissions[list] = strings(permissions[list]).filter(
      (rule) => !managed.has(rule) && commandOf(rule) === null,
    );
  }
  for (const action of PAC_HARNESS_ACTIONS) {
    const level = actions[action];
    if (level !== "default") permissions[level] = [...permissions[level]!, ...ACTION_TOOLS[action]];
  }
  permissions.allow = [...permissions.allow!, ...commands.allow.map(ruleOf)];
  permissions.deny = [...permissions.deny!, ...commands.deny.map(ruleOf)];
  if (directories.length > 0) permissions.additionalDirectories = directories;
  else delete permissions.additionalDirectories;
  for (const list of LISTS) if (permissions[list]!.length === 0) delete permissions[list];
  return { ...settings, permissions };
}

export function createHarnessModule(
  options: { claudeHome?: string; logins?: (homeDir: string) => CliLogins } = {},
): PacModule {
  let file = "";
  let logins: CliLogins | undefined;
  let t3: PacT3Access | undefined;
  const cliLogins = (): CliLogins => {
    if (!logins) throw new PacHttpError(503, "unavailable", "The harness module is not running.");
    return logins;
  };
  /** Clients before `instanceId` sign in the CLI's own default account. */
  const loginEnvironment = async (
    body: Record<string, unknown>,
    driver: string,
  ): Promise<PacLoginEnvironment | undefined> => {
    if (body.instanceId === undefined || !t3?.providerLoginEnvironment) return undefined;
    const environment = await t3.providerLoginEnvironment(requireString(body, "instanceId"));
    if (environment?.driver !== driver)
      throw new PacHttpError(404, "not_found", "This account is no longer on the computer.");
    return environment;
  };
  const read = (): Settings => {
    try {
      const raw = JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown;
      if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return raw as Settings;
      throw new PacHttpError(409, "conflict", "Claude Code's settings.json is not an object.");
    } catch (error) {
      if (error instanceof PacHttpError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new PacHttpError(409, "conflict", "Claude Code's settings.json is not valid JSON.");
    }
  };
  return {
    name: "harness",
    async start(ctx) {
      t3 = ctx.t3;
      file = NodePath.join(
        options.claudeHome ?? NodePath.join(ctx.homeDir, ".claude"),
        "settings.json",
      );
      logins = options.logins?.(ctx.homeDir) ?? new CliLogins({ homeDir: ctx.homeDir });
    },
    async stop() {
      logins?.close();
      logins = undefined;
    },
    routes: () => [
      {
        method: "GET",
        path: HARNESS.claudePermissions,
        handle: async () => json(readClaudePermissions(read())),
      },
      {
        method: "PUT",
        path: HARNESS.claudePermissions,
        handle: async (request) => {
          const next = applyClaudePermissions(read(), await readJson(request));
          NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
          const temp = `${file}.pac-${process.pid}`;
          NodeFS.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`);
          NodeFS.renameSync(temp, file);
          return json(readClaudePermissions(next));
        },
      },
      {
        method: "POST",
        path: HARNESS_CLI.login,
        handle: async (request) => {
          const body = await readJson(request);
          const driver = requireString(body, "driver");
          return json(
            cliLogins().start(
              driver,
              body.replaceAttempt === undefined ? undefined : requireString(body, "replaceAttempt"),
              await loginEnvironment(body, driver),
            ),
          );
        },
      },
      {
        method: "GET",
        path: HARNESS_CLI.loginItem(":id"),
        handle: async (_request, { params }) => json(cliLogins().get(params.id!)),
      },
      {
        method: "DELETE",
        path: HARNESS_CLI.loginItem(":id"),
        handle: async (_request, { params }) => json(cliLogins().cancel(params.id!)),
      },
      {
        method: "POST",
        path: HARNESS_CLI.loginInput(":id"),
        handle: async (request, { params }) =>
          json(cliLogins().input(params.id!, requireString(await readJson(request), "text"))),
      },
      {
        // Older PAC clients only provided a driver. Never fall back to its default login.
        method: "POST",
        path: HARNESS_CLI.keyLogin,
        handle: async () => {
          throw new PacHttpError(
            409,
            "instance_required",
            "Update PAC App and select a Codex connection before saving an API key. No key was changed.",
          );
        },
      },
    ],
  };
}

export const harnessModule = createHarnessModule();
