// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Writes 0600 temp files for file-mode MCP secret delivery and sweeps them on a timer.
/**
 * 密码箱 (unified vault): routes over SecretsStore, the Harness environment hook, and native MCP
 * tools (`pac_vault_list`, `pac_vault_get`, `pac_vault_save`, `pac_vault_delete`) so Agents and
 * Bots can look up, use (inline or via 0600 file), and store credentials within their scope.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SECRETS,
  type PacSecretInput,
  type PacSecretKind,
  type PacSecretReveal,
  type PacSecretScope,
} from "@t3tools/pac-contracts";

import { contributeSessionEnv } from "../harness/sessionContext.ts";
import {
  json,
  type PacCaller,
  type PacModule,
  type PacProject,
  type PacRuntimeContext,
  type PacTool,
} from "../module.ts";
import type { PacToolkitService } from "../runtime.ts";
import { optionalString, PacHttpError, randomId, readJson } from "../util.ts";
import {
  setPacSecretRequestVaultLookup,
  setPacSecretRequestVaultSink,
  vaultInputFromSecretRequest,
} from "./requestVault.ts";
import { SecretsStore, type ThreadScope } from "./store.ts";

interface BotsLookup {
  lookupBotIdForThread?(threadId: string): string | undefined;
  store?: { listBots?(): Array<{ botId: string; name: string }> };
}

/** Long enough to pass the file to a command; a plaintext copy should not outlive that by much. */
const TEMP_TTL_MS = 10 * 60 * 1000;
const TEMP_SWEEP_MS = 60 * 1000;

const tempDir = (dataDir: string) => NodePath.join(dataDir, "vault-tmp");

/** Removes delivered secret files older than the TTL. */
function sweepSecretTempFiles(dataDir: string, now = Date.now()): void {
  const dir = tempDir(dataDir);
  let entries: string[];
  try {
    entries = NodeFS.readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = NodePath.join(dir, entry);
    try {
      if (NodeFS.statSync(full).mtimeMs < now - TEMP_TTL_MS) NodeFS.rmSync(full, { force: true });
    } catch {
      // ignore concurrent cleanup
    }
  }
}

function writeSecretTempFiles(dataDir: string, { value, notes, totpCode }: PacSecretReveal) {
  const dir = tempDir(dataDir);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  sweepSecretTempFiles(dataDir);
  const write = (text: string) => {
    const file = NodePath.join(dir, `${randomId()}.secret`);
    NodeFS.writeFileSync(file, text, { flag: "wx", mode: 0o600 });
    return file;
  };
  return {
    valueFile: write(value),
    ...(notes !== null ? { notesFile: write(notes) } : {}),
    ...(totpCode !== null ? { totpCodeFile: write(totpCode) } : {}),
  };
}

function cleanupTempDir(dataDir: string | undefined): void {
  if (!dataDir) return;
  try {
    NodeFS.rmSync(tempDir(dataDir), { recursive: true, force: true });
  } catch {
    // ignore
  }
}

export function createSecretsModule(): PacModule {
  let store: SecretsStore | undefined;
  let dataDir: string | undefined;
  let projects: PacProject[] = [];
  let releaseEnv: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  let sweepTimer: NodeJS.Timeout | undefined;

  const bots = (ctx: PacRuntimeContext) => ctx.getService<BotsLookup>("bots");
  const botList = (ctx: PacRuntimeContext) => {
    try {
      return (bots(ctx)?.store?.listBots?.() ?? []).map((bot) => ({
        id: bot.botId,
        name: bot.name,
      }));
    } catch {
      return [];
    }
  };
  const refreshProjects = async (ctx: PacRuntimeContext) => {
    projects = (await ctx.projects?.().catch(() => undefined)) ?? projects;
  };
  const label = (ctx: PacRuntimeContext) => (scope: PacSecretScope) =>
    scope.kind === "project"
      ? (projects.find((project) => project.id === scope.id)?.title ?? null)
      : scope.kind === "bot"
        ? (botList(ctx).find((bot) => bot.id === scope.id)?.name ?? null)
        : null;

  const scopeForCaller = (ctx: PacRuntimeContext, caller: PacCaller): ThreadScope | "all" => {
    if (caller.kind === "user") return "all";
    const projectId = caller.threadId ? store!.projectOfThread(caller.threadId) : null;
    const botId =
      caller.botId ??
      (caller.threadId ? (bots(ctx)?.lookupBotIdForThread?.(caller.threadId) ?? null) : null);
    return { projectId, botId };
  };

  const defaultWriteScope = (
    ctx: PacRuntimeContext,
    caller: PacCaller,
    requested?: string,
  ): PacSecretScope => {
    if (requested === undefined || requested === "all") return { kind: "all" };
    if (requested !== "bot" && requested !== "project") {
      throw new PacHttpError(400, "invalid_argument", "scope must be all, project or bot.");
    }
    const callerScope = scopeForCaller(ctx, caller);
    if (requested === "bot") {
      if (callerScope === "all" || !callerScope.botId) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          "Current session does not belong to a bot.",
        );
      }
      return { kind: "bot", id: callerScope.botId };
    }
    if (callerScope === "all" || !callerScope.projectId) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Current session does not belong to a project.",
      );
    }
    return { kind: "project", id: callerScope.projectId };
  };

  const tools = (ctx: PacRuntimeContext): PacTool[] => [
    {
      name: "pac_vault_list",
      description:
        "List or search saved credentials (website logins, API keys, secure notes) in this cloud computer's vault. Check here before asking the user with request_secret: values the user saved in earlier secret cards are kept here. Returns metadata only (name, kind, url, username, envVar, hasTotp), never plaintext passwords or keys.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Optional case-insensitive filter matching name, URL, username or envVar.",
          },
          kind: {
            type: "string",
            enum: ["login", "api_key", "note"],
            description: "Optional credential type filter.",
          },
        },
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      core: true,
      handler: async (args, caller) => {
        const query = optionalString(args, "query");
        const kind = optionalString(args, "kind") as PacSecretKind | undefined;
        return {
          items: store!.listForScope(scopeForCaller(ctx, caller), { query, kind }),
        };
      },
    },
    {
      name: "pac_vault_get",
      description:
        'Retrieve a credential by id, name or URL from the shared vault. File delivery returns private paths (valueFile and, when present, notesFile and totpCodeFile). Read them only inside the command that needs them. Files expire after 10 minutes. Use the code within totpRemainingSeconds. Use delivery="inline" only when a value must be typed. For refOnly entries use a secure credential request with reference delivery.',
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Vault item id (from pac_vault_list)." },
          name: {
            type: "string",
            description:
              "Exact item name or environment variable name (e.g. GitHub or OPENAI_API_KEY).",
          },
          url: {
            type: "string",
            description: "Website URL or hostname to match (e.g. github.com).",
          },
          delivery: {
            type: "string",
            enum: ["inline", "file"],
            description:
              'Use "file" (default for API keys and Bot requests) for separate 0600 files, or "inline" (default for other logins and notes) for text.',
          },
        },
        additionalProperties: false,
      },
      readOnly: true,
      approval: "by-policy",
      core: true,
      handler: async (args, caller) => {
        const requested = optionalString(args, "delivery");
        if (requested !== undefined && requested !== "file" && requested !== "inline") {
          throw new PacHttpError(400, "invalid_argument", "delivery must be file or inline.");
        }
        const callerScope = scopeForCaller(ctx, caller);
        const row = store!.findForScope(callerScope, {
          id: optionalString(args, "id"),
          name: optionalString(args, "name"),
          url: optionalString(args, "url"),
        });
        const revealed = store!.reveal(row.id, callerScope, {
          markUsed: true,
          access: { via: "tool", threadId: caller.threadId, botId: caller.botId },
        });
        // File delivery keeps the Bot's transcript redactor from altering a credential.
        const isBot = caller.kind === "bot" || (callerScope !== "all" && !!callerScope.botId);
        const delivery =
          requested ?? (isBot || revealed.item.kind === "api_key" ? "file" : "inline");
        const base = {
          id: revealed.item.id,
          kind: revealed.item.kind,
          name: revealed.item.name,
          url: revealed.item.url ?? null,
          username: revealed.item.username ?? null,
          envVar: revealed.item.envVar ?? null,
          hasTotp: revealed.hasTotp,
          totpRemainingSeconds: revealed.totpRemainingSeconds,
        };
        if (delivery === "file") {
          return {
            ...base,
            ...writeSecretTempFiles(dataDir ?? ctx.dataDir, revealed),
          };
        }
        return {
          ...base,
          value: revealed.value,
          notes: revealed.notes,
          totpCode: revealed.totpCode,
        };
      },
    },
    {
      name: "pac_vault_save",
      description:
        "Save a new credential (website login, API key, or secure note) into this cloud computer's vault, or update an existing item by id. Never echoes plaintext back.",
      inputSchema: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Existing vault item id to update; omit to create new.",
          },
          kind: {
            type: "string",
            enum: ["login", "api_key", "note"],
            description: "Credential type (default: api_key).",
          },
          name: { type: "string", description: "Display name (e.g. GitHub, OPENAI_API_KEY)." },
          value: { type: "string", description: "Password, API key/token, or note body." },
          username: { type: "string", description: "Account username or email (for logins)." },
          url: { type: "string", description: "Website or service URL." },
          envVar: {
            type: "string",
            description:
              "Optional shell-safe environment variable name to auto-inject into future sessions (e.g. OPENAI_API_KEY).",
          },
          totpSecret: {
            type: "string",
            description: "Optional Base32 2FA TOTP secret or otpauth:// URI.",
          },
          notes: { type: "string", description: "Optional encrypted notes." },
          scope: {
            type: "string",
            enum: ["all", "project", "bot"],
            description:
              "New items are shared by all sessions and bots on this computer. Specify project or bot to restrict access. Updates keep the existing scope by default.",
          },
        },
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      core: true,
      handler: async (args, caller) => {
        const id = optionalString(args, "id");
        const kind = optionalString(args, "kind") as PacSecretKind | undefined;
        const name = optionalString(args, "name");
        const value = optionalString(args, "value");
        const username = optionalString(args, "username");
        const url = optionalString(args, "url");
        const envVar = optionalString(args, "envVar");
        const totpSecret = optionalString(args, "totpSecret");
        const notes = optionalString(args, "notes");
        const scopeArg = optionalString(args, "scope");

        if (id) {
          const callerScope = scopeForCaller(ctx, caller);
          // Enforce scope access before updating.
          store!.findForScope(callerScope, { id });
          const patch: Partial<PacSecretInput> = {
            ...(kind !== undefined ? { kind } : {}),
            ...(name !== undefined ? { name } : {}),
            ...(value !== undefined ? { value } : {}),
            ...(username !== undefined ? { username } : {}),
            ...(url !== undefined ? { url } : {}),
            ...(envVar !== undefined ? { envVar } : {}),
            ...(totpSecret !== undefined ? { totpSecret } : {}),
            ...(notes !== undefined ? { notes } : {}),
            ...(scopeArg !== undefined ? { scope: defaultWriteScope(ctx, caller, scopeArg) } : {}),
          };
          return { item: store!.update(id, patch) };
        }

        if (!name || !value) {
          throw new PacHttpError(400, "invalid_argument", "name and value are required.");
        }
        const item = store!.create({
          kind: kind ?? "api_key",
          name,
          value,
          ...(username !== undefined ? { username } : {}),
          ...(url !== undefined ? { url } : {}),
          ...(envVar !== undefined ? { envVar } : {}),
          ...(totpSecret !== undefined ? { totpSecret } : {}),
          ...(notes !== undefined ? { notes } : {}),
          scope: defaultWriteScope(ctx, caller, scopeArg),
        });
        return { item };
      },
    },
    {
      name: "pac_vault_delete",
      description: "Delete a saved credential from this cloud computer's vault by id.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Vault item id to delete." },
        },
        required: ["id"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      core: false,
      handler: async (args, caller) => {
        const id = optionalString(args, "id");
        if (!id) throw new PacHttpError(400, "invalid_argument", "id is required.");
        store!.remove(id, scopeForCaller(ctx, caller));
        return { ok: true, id };
      },
    },
  ];

  return {
    name: "secrets",
    async start(ctx) {
      dataDir = ctx.dataDir;
      // Files a killed runtime left behind go once they are stale; a fresh one may still be in
      // use by a command another runtime on this data directory handed it to.
      sweepSecretTempFiles(ctx.dataDir);
      sweepTimer = setInterval(() => sweepSecretTempFiles(ctx.dataDir), TEMP_SWEEP_MS);
      sweepTimer.unref();
      const opened = new SecretsStore({
        dataDir: ctx.dataDir,
        scopeLabel: label(ctx),
        onUndecryptable: (name) =>
          ctx.log.warn("A saved secret could not be decrypted (secrets.key changed?)", { name }),
      });
      store = opened;
      unsubscribe = ctx.threadEvents?.subscribe((event) => {
        if (event.type !== "thread") return;
        if (event.deleted) opened.forgetThread(event.threadId);
        else opened.rememberThreadProject(event.threadId, event.projectId);
      });
      releaseEnv = contributeSessionEnv("secrets", (threadId) =>
        opened.environmentFor(
          {
            projectId: opened.projectOfThread(threadId),
            botId: bots(ctx)?.lookupBotIdForThread?.(threadId) ?? null,
          },
          threadId,
        ),
      );
      setPacSecretRequestVaultSink((saved) => {
        const input = vaultInputFromSecretRequest(saved);
        if (!input) return;
        opened.rememberThreadProject(saved.threadId, saved.projectId);
        opened.saveFromRequest({ ...input, scope: { kind: "all" } });
      });
      setPacSecretRequestVaultLookup(async (lookup) => {
        const botId = bots(ctx)?.lookupBotIdForThread?.(lookup.threadId);
        const caller: PacCaller = botId
          ? { kind: "bot", threadId: lookup.threadId, botId }
          : { kind: "thread", threadId: lookup.threadId };
        const toolkit = ctx.getService<PacToolkitService>("toolkit");
        if (!(await toolkit?.canCallWithoutApproval?.("pac_vault_get", caller))) return undefined;
        return opened.lookupDelivery({ botId: botId ?? null, projectId: lookup.projectId }, lookup);
      });
      await refreshProjects(ctx);
    },
    async stop() {
      setPacSecretRequestVaultLookup(undefined);
      setPacSecretRequestVaultSink(undefined);
      releaseEnv?.();
      releaseEnv = undefined;
      unsubscribe?.();
      clearInterval(sweepTimer);
      sweepTimer = undefined;
      store?.close();
      store = undefined;
      cleanupTempDir(dataDir);
      dataDir = undefined;
    },
    tools,
    routes: (ctx) => [
      {
        method: "GET",
        path: SECRETS.list,
        handle: async () => {
          await refreshProjects(ctx);
          return json({
            secrets: store!.list(),
            capabilities: { unifiedVault: true },
          });
        },
      },
      {
        method: "POST",
        path: SECRETS.list,
        handle: async (request) =>
          json(store!.create(await readJson<Partial<PacSecretInput>>(request)), 201),
      },
      {
        method: "GET",
        path: SECRETS.scopes,
        handle: async () => {
          await refreshProjects(ctx);
          return json({
            projects: projects.map(({ id, title }) => ({ id, title })),
            bots: botList(ctx).map(({ id, name }) => ({ id, name })),
          });
        },
      },
      {
        method: "POST",
        path: SECRETS.reveal(":id"),
        handle: async (_request, { params }) => {
          const { id, value, notes, totpCode, totpRemainingSeconds, hasTotp } = store!.reveal(
            params.id!,
            "all",
            { markUsed: false },
          );
          return json({ id, value, notes, totpCode, totpRemainingSeconds, hasTotp });
        },
      },
      {
        method: "GET",
        path: SECRETS.access(":id"),
        handle: async (_request, { params }) => json({ access: store!.accessLog(params.id!) }),
      },
      {
        method: "PUT",
        path: SECRETS.item(":id"),
        handle: async (request, { params }) =>
          json(store!.update(params.id!, await readJson<Partial<PacSecretInput>>(request))),
      },
      {
        method: "DELETE",
        path: SECRETS.item(":id"),
        handle: async (_request, { params }) => {
          store!.remove(params.id!);
          return json({ ok: true });
        },
      },
    ],
  };
}

export const secretsModule = createSecretsModule();
