// oxlint-disable effecttsgo/node-builtin-import -- plain path checks on project folders, outside Effect.
/**
 * Memory for this computer's command line (`pacli`, token in ~/.config/pac/cli.json). A terminal
 * session has no T3 thread, so it names its working folder instead: inside a project it reads and
 * writes that project's memory, elsewhere only the personal profile. The same privacy rules as a
 * thread apply: a request that declines memory or carries a credential reads and writes nothing.
 */
import type { MemorySearchMethod } from "@t3tools/pac-contracts";
import * as NodePath from "node:path";

import { localCliAuthorized } from "../cliToken.ts";
import type { PacHttpRoute, PacProject } from "../module.ts";
import { isRecord, PacHttpError, readJson } from "../util.ts";
import type { EverOSLike } from "./everos.ts";
import { ingestMessages } from "./messages.ts";
import { memoryPeer } from "./memoryPeer.ts";
import {
  checkedText,
  DEFAULT_EPISODE_FLOOR,
  forgetReference,
  memoryItem,
  memoryText,
  profileReferences,
  recallReferences,
  type MemoryReference,
} from "./nativeMemory.ts";
import { pacMemoryPolicy } from "./policy.ts";
import { looksSecret, turnAllowsMemory } from "./privacy.ts";

export const CLI_MEMORY_API = {
  context: "/pac/cli/memory/context",
  recall: "/pac/cli/memory/recall",
  save: "/pac/cli/memory/save",
  forget: "/pac/cli/memory/forget",
  ingest: "/pac/cli/memory/ingest",
} as const;

export interface CliMemoryDeps {
  memoryEnabled(): boolean;
  autoDigest(): boolean;
  engine(): EverOSLike | undefined;
  projects(): Promise<readonly PacProject[]>;
  readOnly(): boolean;
  userName?(): string | undefined;
  /** 画像摘要: whether profiles go into a turn's context. */
  profileSummary?(): boolean;
}

type Scope = "current" | "personal" | "space";
const METHODS = new Set<MemorySearchMethod>([
  "hybrid",
  "keyword",
  "vector",
  "agentic",
  "llm_multiround",
]);
/** Turns a terminal session may send at once; more is cut to the most recent. */
const MAX_RUNS = 12;
const CONTEXT_ITEMS = 6;
/** Turn context must not hold up the terminal; Pacli itself gives up after 2.5 s. */
const CONTEXT_TIMEOUT_MS = 2000;

/** The project whose folder holds `cwd`, the deepest when projects nest. */
export function projectForFolder(
  projects: readonly PacProject[],
  cwd: string,
): PacProject | undefined {
  const folder = NodePath.resolve(cwd);
  let best: PacProject | undefined;
  for (const project of projects) {
    const root = NodePath.resolve(project.path);
    const inside =
      folder === root ||
      folder.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep);
    if (inside && (!best || root.length > NodePath.resolve(best.path).length)) best = project;
  }
  return best;
}

const denied = () =>
  new PacHttpError(403, "memory_denied", "Memory is unavailable for this request or scope.");

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;

/** Whether the person's own request lets this turn use memory at all. */
export const promptAllowsMemory = (prompt: string | undefined, purpose: "use" | "forget" = "use") =>
  !!prompt && turnAllowsMemory(prompt, purpose);

export function cliMemoryRoutes(deps: CliMemoryDeps): PacHttpRoute[] {
  const target = async (
    data: Record<string, unknown>,
    scope: Scope,
    write: boolean,
    purpose: "use" | "forget" = "use",
  ) => {
    const engine = deps.engine();
    const cwd = text(data.cwd, 4096);
    if (!engine || !deps.memoryEnabled() || !cwd || (write && deps.readOnly())) throw denied();
    if (!promptAllowsMemory(text(data.prompt, 20_000), purpose)) throw denied();
    const project = projectForFolder(await deps.projects(), cwd);
    const space = project ? pacMemoryPolicy()?.spaceForProject?.(project.id) : undefined;
    if (scope === "personal" && space) throw denied();
    if (scope === "space" && (!space || (write && space.role === "viewer"))) throw denied();
    const peer =
      scope === "space"
        ? space!.peer
        : scope === "personal" || !project
          ? "personal"
          : memoryPeer(project.id);
    return { engine, peer, project };
  };

  const scopeOf = (value: unknown): Scope => {
    if (value === undefined || value === null) return "current";
    if (value === "current" || value === "personal" || value === "space") return value;
    throw new PacHttpError(400, "invalid_argument", "Unknown memory scope.");
  };

  const route = (
    path: string,
    run: (data: Record<string, unknown>) => Promise<unknown>,
  ): PacHttpRoute => ({
    method: "POST",
    path,
    auth: false,
    async handle(request) {
      if (!localCliAuthorized(request))
        return Response.json({ error: "unauthorized", message: "bad CLI token" }, { status: 401 });
      try {
        const data = await readJson<unknown>(request);
        if (!isRecord(data) || Array.isArray(data))
          throw new PacHttpError(400, "invalid_argument", "Expected an object.");
        return Response.json(await run(data), { headers: { "cache-control": "no-store" } });
      } catch (error) {
        const status = error instanceof PacHttpError ? error.status : 503;
        const code = error instanceof PacHttpError ? error.code : "unavailable";
        const message =
          error instanceof PacHttpError ? error.message : "EverOS could not confirm the request.";
        return Response.json({ error: code, message }, { status });
      }
    },
  });

  return [
    // Turn context: what this project remembers about the request, and on a session's first turn
    // the personal profile too. Returns nothing rather than failing when memory is off.
    route(CLI_MEMORY_API.context, async (data) => {
      const prompt = text(data.prompt, 2000);
      let place: Awaited<ReturnType<typeof target>>;
      try {
        place = await target(data, "current", false);
      } catch {
        return { memories: [] };
      }
      const { engine, peer, project } = place;
      const memories: MemoryReference[] = [];
      // The same gate as a thread's automatic recall: verified matches above the floor within a
      // deadline, at most one piece of agent experience, profiles only with 画像摘要 on.
      const profiles = deps.profileSummary?.() !== false;
      const query = prompt?.trim() ?? "";
      // oxlint-disable-next-line effecttsgo/global-date -- The bridge compares deadlines with the host Unix clock.
      const deadlineMs = Date.now() + CONTEXT_TIMEOUT_MS;
      const lane = (agent: boolean) =>
        query
          ? engine
              .recall({
                peer,
                query,
                agent,
                limit: agent ? 2 : 5,
                deadlineMs,
                ...(agent ? {} : { autoFloor: DEFAULT_EPISODE_FLOOR }),
              })
              .catch(() => [])
          : Promise.resolve([]);
      try {
        const [personal, own, episodes, experience] = await Promise.all([
          profiles && data.first === true && peer !== "personal"
            ? engine.profile("personal")
            : null,
          profiles ? engine.profile(peer) : null,
          lane(false),
          lane(true),
        ]);
        memories.push(
          ...profileReferences("personal", personal).slice(0, 8),
          ...profileReferences(peer, own).slice(0, 8),
          ...[
            ...episodes
              .filter((r) => r.kind === "episode" && (r.score ?? -1) >= DEFAULT_EPISODE_FLOOR)
              .slice(0, CONTEXT_ITEMS),
            ...experience.filter((r) => r.kind !== "episode" && (r.score ?? -1) >= 0.5).slice(0, 1),
          ]
            .map((row) => ({ uri: memoryItem(peer, row).uri, text: memoryText(row) }))
            .filter(({ text }) => text && !looksSecret(text)),
        );
      } catch {
        // EverOS is starting or out of credit: the turn goes on without memory.
      }
      return { ...(project ? { project: project.title } : {}), memories };
    }),
    route(CLI_MEMORY_API.recall, async (data) => {
      const { engine, peer } = await target(data, scopeOf(data.scope), false, "forget");
      const method = METHODS.has(data.method as MemorySearchMethod)
        ? (data.method as MemorySearchMethod)
        : "hybrid";
      return {
        memories: await recallReferences(engine, peer, text(data.query, 2000) ?? "", method),
      };
    }),
    route(CLI_MEMORY_API.save, async (data) => {
      const { engine, peer } = await target(data, scopeOf(data.scope), true);
      const content = checkedText(typeof data.content === "string" ? data.content : "");
      const row = await engine.note(peer, content, deps.userName?.());
      pacMemoryPolicy()?.rememberPeer?.(peer);
      return { uri: memoryItem(peer, row).uri };
    }),
    route(CLI_MEMORY_API.forget, async (data) => {
      const { engine, peer } = await target(data, scopeOf(data.scope), true, "forget");
      const uri = text(data.uri, 1024);
      if (!uri) throw new PacHttpError(400, "invalid_argument", "uri is required.");
      const removed = await forgetReference(engine, peer, uri);
      if (removed && peer === "personal" && uri.startsWith("pac-memory://personal/profile/"))
        pacMemoryPolicy()?.resetPersonalWindow?.();
      return { removed };
    }),
    // Finished turns of a project session, for EverOS to learn from as it does from threads.
    // Only inside a project, only with 自动整理记忆 on; each turn is checked on its own.
    route(CLI_MEMORY_API.ingest, async (data) => {
      const engine = deps.engine();
      const cwd = text(data.cwd, 4096);
      const session = text(data.session, 200);
      if (
        !engine ||
        !cwd ||
        !session ||
        !deps.memoryEnabled() ||
        !deps.autoDigest() ||
        deps.readOnly()
      )
        return { taken: 0 };
      const project = projectForFolder(await deps.projects(), cwd);
      if (!project) return { taken: 0 };
      const runs = (Array.isArray(data.runs) ? data.runs : [])
        .filter(isRecord)
        .slice(-MAX_RUNS)
        .map((run) => ({
          prompt: text(run.prompt, 20_000) ?? null,
          reply: text(run.reply, 20_000) ?? null,
          provider: "pacli",
          requestedAt: text(run.requestedAt, 64) ?? null,
          tools: [],
        }));
      const messages = ingestMessages(runs, deps.userName?.());
      if (!messages.length) return { taken: 0 };
      const peer = memoryPeer(project.id);
      pacMemoryPolicy()?.rememberPeer?.(peer);
      // Extraction takes tens of seconds, longer than Pacli waits for an answer. Accept the turns
      // and let EverOS work on them after the reply, so a slow model doesn't lose them.
      void engine
        .add({ peer, session: "pacli:" + session, messages, final: true })
        .catch(() => undefined);
      return { taken: messages.length };
    }),
  ];
}
