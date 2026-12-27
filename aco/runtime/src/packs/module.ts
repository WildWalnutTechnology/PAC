/**
 * 能力包: PACKS routes. A pack is a connector and a guide skill handled as one thing; this module
 * only keeps which packs are installed and drives the toolkit and the skill store, which stay the
 * owners of the parts.
 */
import {
  CAPABILITY_PACKS,
  MCP_SERVER_PRESETS,
  PACKS,
  type CapabilityPack,
  type PackInfo,
} from "@t3tools/pac-contracts";

import type { SkillsModuleService } from "../skills/module.ts";
import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import type { ToolkitService } from "../toolkit/module.ts";
import { nowIso, PacHttpError, readJson, sha256 } from "../util.ts";
import { PACK_GUIDES } from "./guides.ts";

const MIGRATIONS = [
  `CREATE TABLE pack (
     id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, installed_at TEXT NOT NULL
   );`,
  // Which guide text was installed, so a newer one shipped with ACO replaces it.
  `ALTER TABLE pack ADD COLUMN guide_hash TEXT;`,
];

interface PackRow {
  id: string;
  enabled: number;
  installed_at: string;
  guide_hash: string | null;
}

export function createPacksModule(): PacModule {
  let db: PacDb | undefined;

  const packOf = (id: string): CapabilityPack => {
    const pack = CAPABILITY_PACKS.find((entry) => entry.id === id);
    if (!pack) throw new PacHttpError(404, "not_found", PacHttpError.text`No pack ${id}.`);
    return pack;
  };
  const toolkit = (ctx: PacRuntimeContext) => {
    const service = ctx.getService<ToolkitService>("toolkit");
    if (!service) throw new PacHttpError(503, "unavailable", "The PAC toolkit is not running.");
    return service;
  };
  const skillsOf = (ctx: PacRuntimeContext) => {
    const service = ctx.getService<SkillsModuleService>("skills")?.skills;
    if (!service) throw new PacHttpError(503, "unavailable", "The skill store is not running.");
    return service;
  };
  const toolsOf = (ctx: PacRuntimeContext, pack: CapabilityPack) =>
    toolkit(ctx)
      .servers.tools()
      .filter((tool) => tool.provider === pack.id);

  const info = async (ctx: PacRuntimeContext, pack: CapabilityPack): Promise<PackInfo> => {
    const row = db!.get<PackRow>("SELECT * FROM pack WHERE id = ?", pack.id);
    const service = toolkit(ctx);
    const tools = toolsOf(ctx, pack);
    const connected = service.store.server(pack.id) !== undefined;
    const guide = (await skillsOf(ctx).list()).find(
      (skill) => skill.name === pack.skill && skill.shared,
    );
    const names = new Set(tools.map((tool) => tool.name));
    const used = service.registry.usage().filter((entry) => names.has(entry.tool));
    const lastUsedAt = used
      .map((entry) => entry.lastAt)
      .filter((at): at is string => at !== undefined)
      .sort()
      .at(-1);
    return {
      id: pack.id,
      skill: pack.skill,
      installed: row !== undefined,
      enabled: row ? row.enabled === 1 : true,
      connector: !connected
        ? "missing"
        : tools.some((tool) => service.registry.pendingReason(tool) !== undefined)
          ? "pending"
          : service.servers.healthOf(pack.id) === "down"
            ? "down"
            : "ok",
      tools: tools.length,
      writeTools: tools.filter((tool) => !tool.readOnly).length,
      guide: !guide ? "missing" : guide.enabled ? "on" : "off",
      calls: used.reduce((sum, entry) => sum + entry.count - entry.failed, 0),
      ...(lastUsedAt ? { lastUsedAt } : {}),
      ...(row ? { installedAt: row.installed_at } : {}),
    };
  };

  /** The pack's tools and guide follow one switch. */
  const apply = async (ctx: PacRuntimeContext, pack: CapabilityPack, enabled: boolean) => {
    const service = toolkit(ctx);
    for (const tool of toolsOf(ctx, pack)) await service.registry.setPolicy(tool.name, { enabled });
    const skills = skillsOf(ctx);
    const guide = (await skills.list()).find((skill) => skill.name === pack.skill && skill.shared);
    if (guide && guide.enabled !== enabled) await skills.setSkillEnabled(pack.skill, true, enabled);
  };

  /**
   * A guide that shipped with a newer ACO replaces the installed one, as base skills do. One that
   * is switched off or was removed is left alone: Repair brings the new text.
   */
  const refreshGuides = async (ctx: PacRuntimeContext) => {
    const skills = ctx.getService<SkillsModuleService>("skills")?.skills;
    if (!skills) return;
    const present = new Set(
      (await skills.list())
        .filter((skill) => skill.shared && skill.enabled)
        .map((skill) => skill.name),
    );
    for (const row of db!.all<PackRow>("SELECT * FROM pack")) {
      const pack = CAPABILITY_PACKS.find((entry) => entry.id === row.id);
      const shipped = pack ? PACK_GUIDES[pack.id] : undefined;
      if (!pack || !shipped || row.guide_hash === sha256(shipped) || !present.has(pack.skill))
        continue;
      await skills.importSkill({ content: shipped, shared: true });
      db!.run("UPDATE pack SET guide_hash = ? WHERE id = ?", sha256(shipped), pack.id);
      ctx.log.info("Capability pack guide updated", { pack: pack.id });
    }
  };

  return {
    name: "packs",
    async start(ctx) {
      db = openPacDb(ctx.dataDir, "packs.sqlite", "packs", MIGRATIONS);
      await refreshGuides(ctx).catch((error: unknown) =>
        ctx.log.warn("Could not refresh capability pack guides", { error: String(error) }),
      );
    },
    async stop() {
      db?.close();
      db = undefined;
    },
    tools: (ctx) => [
      {
        name: "pac_packs_list",
        description:
          "List the capabilities (a service's tools plus a guide for using it, e.g. Notion or web search) this computer offers and whether each is installed. When a task needs a service whose tools you cannot find, check here: if its capability is not installed or is off, tell the user to install or turn it on in the App Center under Capabilities. Only the user can install one, since it needs their sign-in.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        readOnly: true,
        approval: "never",
        handler: async () => ({
          capabilities: await Promise.all(
            CAPABILITY_PACKS.map(async (pack) => {
              const preset = MCP_SERVER_PRESETS.find((entry) => entry.id === pack.id);
              const { installed, enabled, connector, guide } = await info(ctx, pack);
              return {
                id: pack.id,
                title: preset?.title ?? pack.id,
                description: preset?.description ?? "",
                installed,
                enabled,
                connector,
                ...(installed && guide === "on" ? { guide: `shared:${pack.skill}` } : {}),
              };
            }),
          ),
        }),
      },
    ],
    routes: (ctx) => [
      {
        method: "GET",
        path: PACKS.list,
        handle: async () =>
          json({ packs: await Promise.all(CAPABILITY_PACKS.map((pack) => info(ctx, pack))) }),
      },
      {
        method: "POST",
        path: PACKS.item(":id"),
        handle: async (_request, { params }) => {
          const pack = packOf(params.id!);
          // Signing in is yours to do, so the App connects first (设置 · 连接器 does the same).
          if (!toolkit(ctx).store.server(pack.id))
            throw new PacHttpError(
              409,
              "connector_missing",
              "Connect the service first, then install the pack.",
            );
          const skills = skillsOf(ctx);
          const parked = (await skills.list()).find(
            (skill) => skill.name === pack.skill && skill.shared && !skill.enabled,
          );
          // Installing again repairs: the guide comes back as shipped and everything is on.
          if (parked) await skills.setSkillEnabled(pack.skill, true, true);
          await skills.importSkill({ content: PACK_GUIDES[pack.id]!, shared: true });
          db!.run(
            `INSERT INTO pack (id, enabled, installed_at, guide_hash) VALUES (?, 1, ?, ?)
             ON CONFLICT (id) DO UPDATE SET enabled = 1, guide_hash = excluded.guide_hash`,
            pack.id,
            nowIso(),
            sha256(PACK_GUIDES[pack.id]!),
          );
          await apply(ctx, pack, true);
          return json(await info(ctx, pack), 201);
        },
      },
      {
        method: "PUT",
        path: PACKS.state(":id"),
        handle: async (request, { params }) => {
          const pack = packOf(params.id!);
          const body = await readJson<{ enabled?: unknown }>(request);
          if (typeof body.enabled !== "boolean")
            throw new PacHttpError(400, "invalid_argument", "enabled must be a boolean.");
          if (!db!.get("SELECT 1 FROM pack WHERE id = ?", pack.id))
            throw new PacHttpError(409, "not_installed", "This pack is not installed.");
          await apply(ctx, pack, body.enabled);
          db!.run("UPDATE pack SET enabled = ? WHERE id = ?", body.enabled ? 1 : 0, pack.id);
          return json(await info(ctx, pack));
        },
      },
      {
        method: "DELETE",
        path: PACKS.item(":id"),
        handle: async (_request, { params }) => {
          const pack = packOf(params.id!);
          const service = toolkit(ctx);
          if (service.store.server(pack.id))
            service.registry.forget(await service.servers.remove(pack.id));
          const skills = skillsOf(ctx);
          if ((await skills.list()).some((skill) => skill.name === pack.skill && skill.shared))
            await skills.deleteSkill(pack.skill, true);
          db!.run("DELETE FROM pack WHERE id = ?", pack.id);
          return json({ ok: true });
        },
      },
    ],
  };
}

export const packsModule = createPacksModule();
