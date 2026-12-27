// oxlint-disable effecttsgo/global-timers -- Schedules the base-skill import, outside Effect.
/**
 * 09 · 技能. The skills ACO manages live as folders under `~/.pac/skills/` behind the SkillStore
 * seam; this module owns them: the 设置 · 技能 routes, the base skills copied in from pac-skills/,
 * the Agent's two skill tools, and the list a new thread is shown. Skills a Harness installed for
 * itself stay the Harness's: the catalog lists them and nothing here writes to them.
 */
import { MEMORY_API, type SkillImport, type ToolInfo } from "@t3tools/pac-contracts";

import { locatePacAssetDir } from "../assets.ts";
import { localCliAuthorized } from "../cliToken.ts";
import { contributeSessionSkills } from "../harness/sessionContext.ts";
import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import { PacHttpError, readJson } from "../util.ts";
import { botSkills, skillDiscoveryTools, type InstalledSkill } from "./catalog.ts";
import { FileSkillStore } from "./fileStore.ts";
import { SkillService } from "./service.ts";
import type { SkillStore } from "./store.ts";

export interface SkillsModuleService {
  readonly skills: SkillService;
  /** Every skill an Agent can use; `harness: false` leaves out the ones a Harness installed. */
  catalog(options?: { harness?: boolean }): Promise<InstalledSkill[]>;
}

export interface SkillsModuleOptions {
  /** Test seam: a store other than the folders under `~/.pac/skills`. */
  store?: SkillStore;
  skillsDir?: string;
  /** Interval to retry the base-skill import while the store is down; 0 = only at start (tests). */
  retryMs?: number;
}

export function createSkillsModule(options: SkillsModuleOptions = {}): PacModule {
  let skills: SkillService | undefined;
  let runtime: PacRuntimeContext | undefined;
  let timer: NodeJS.Timeout | undefined;
  let releaseSessionSkills: (() => void) | undefined;

  const service = () => {
    if (!skills) throw new PacHttpError(503, "unavailable", "The skills module is not running.");
    return skills;
  };

  const toolkitTools = async (ctx: PacRuntimeContext) => {
    const registry = ctx.getService<{ registry?: { list(): Promise<ToolInfo[]> } }>(
      "toolkit",
    )?.registry;
    if (!registry) return undefined;
    return new Map((await registry.list()).map((tool) => [tool.name, tool]));
  };

  return {
    name: "skills",
    async start(ctx) {
      runtime = ctx;
      const store: SkillStore = options.store ?? new FileSkillStore({ homeDir: ctx.homeDir });
      const skillsDir = options.skillsDir ?? locatePacAssetDir("pac-skills");
      const installed = new SkillService({
        store,
        dataDir: ctx.dataDir,
        log: ctx.log,
        ...(skillsDir ? { skillsDir } : {}),
      });
      skills = installed;
      // The list a new thread is shown is cut short, so the skills in use come first.
      releaseSessionSkills = contributeSessionSkills(async () => {
        const recent = new Map(installed.recentSkillKeys().map((key, rank) => [key, rank]));
        const rank = (key: string) => recent.get(key) ?? Number.MAX_SAFE_INTEGER;
        return (await botSkills(ctx, { harness: false }))
          .map(({ key, description }) => ({ key, ...(description ? { description } : {}) }))
          .sort((left, right) => rank(left.key) - rank(right.key));
      });
      // Base skills: copied into the shared folder (again when pac-skills/ changed).
      const importSkills = async () => {
        if (skills !== installed) return true;
        const result = await installed
          .importBuiltinSkills()
          .catch(() => ({ imported: [], unchanged: [], failed: ["*"] }));
        if (result.imported.length > 0)
          ctx.log.info("PAC base skills imported", { skills: result.imported });
        return (await store.health().check()).healthy && result.failed.length === 0;
      };
      const retryMs = options.retryMs ?? 60_000;
      void importSkills().then((done) => {
        if (done || retryMs <= 0 || skills !== installed) return;
        timer = setInterval(() => {
          void importSkills().then((ok) => {
            if (ok && timer) {
              clearInterval(timer);
              timer = undefined;
            }
          });
        }, retryMs);
        timer.unref();
      });
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      releaseSessionSkills?.();
      releaseSessionSkills = undefined;
      skills?.close();
      skills = undefined;
      runtime = undefined;
    },
    service: (): SkillsModuleService | undefined => {
      const ctx = runtime;
      return skills && ctx
        ? { skills, catalog: (catalogOptions) => botSkills(ctx, catalogOptions) }
        : undefined;
    },
    tools: (ctx) => skillDiscoveryTools(ctx),
    // The paths keep their /pac/memory prefix: the App and older clients call them there.
    routes: (ctx) => [
      {
        // `pacli` loads the skills ACO manages as its own (`/skill:name`); a Harness's skills
        // stay with that Harness. Token in ~/.config/pac/cli.json.
        method: "GET",
        path: "/pac/cli/skills",
        auth: false,
        handle: async (request) => {
          if (!localCliAuthorized(request))
            return Response.json(
              { error: "unauthorized", message: "bad CLI token" },
              { status: 401 },
            );
          const skills = await botSkills(ctx, { harness: false });
          return Response.json(
            {
              skills: skills.flatMap(({ name, file }) => (file ? [{ name, file }] : [])),
            },
            { headers: { "cache-control": "no-store" } },
          );
        },
      },
      {
        method: "GET",
        path: MEMORY_API.skills,
        handle: async () => {
          // 9.7 依赖的工具: flag base skills whose tools are missing, off, or limited to bots.
          const tools = await toolkitTools(ctx);
          const listed = (await service().list()).map((skill) => {
            const requires = skill.builtin ? service().skillRequirements(skill.name) : [];
            if (requires.length === 0 || !tools) return skill;
            const missingTools = requires.filter((name) => {
              const tool = tools.get(name);
              return (
                !tool ||
                !tool.enabled ||
                (tool.allowBots?.length ?? 0) > 0 ||
                tool.state === "pending"
              );
            });
            return { ...skill, requires, ...(missingTools.length > 0 ? { missingTools } : {}) };
          });
          return json({ skills: listed, githubFolders: true });
        },
      },
      {
        method: "POST",
        path: MEMORY_API.skills,
        handle: async (request) =>
          json(
            await service().importSkill(await readJson<SkillImport>(request), { createOnly: true }),
            201,
          ),
      },
      {
        method: "DELETE",
        path: "/pac/memory/skills/:name",
        handle: async (_request, { params, url }) => {
          await service().deleteSkill(params.name!, url.searchParams.get("shared") !== "0");
          return json({ ok: true });
        },
      },
      {
        method: "POST",
        path: "/pac/memory/skills/:name/update",
        handle: async (request, { params }) => {
          const body = await readJson<{ shared?: unknown; confirm?: unknown }>(request);
          return json(
            await service().updateSkill(
              params.name!,
              body.shared !== false,
              typeof body.confirm === "string" ? body.confirm : undefined,
            ),
          );
        },
      },
      {
        method: "PUT",
        path: "/pac/memory/skills/:name/state",
        handle: async (request, { params }) => {
          const body = await readJson<{ enabled?: unknown; shared?: unknown }>(request);
          if (typeof body.enabled !== "boolean") {
            throw new PacHttpError(400, "invalid_argument", "enabled must be a boolean.");
          }
          return json(
            await service().setSkillEnabled(params.name!, body.shared !== false, body.enabled),
          );
        },
      },
    ],
  };
}

export const skillsModule = createSkillsModule();
