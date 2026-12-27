// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Reads installed SKILL.md files outside Effect.
/**
 * The one list of skills an Agent on this computer can use: the ones ACO manages (shipped with it
 * or added by you, `shared:` / `user:` keys) and the ones a Harness installed for itself
 * (`harness:` keys, read from its own folders and never changed here). The Agent's two skill tools
 * and the list a new thread is shown read this.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { PacRuntimeContext, PacTool } from "../module.ts";
import { englishTermGroups } from "../toolkit/searchTerms.ts";
import { PacHttpError, requireString } from "../util.ts";
import { capabilityCatalog, capabilityUsable } from "../harness-capabilities/catalog.ts";
import { scanHarnessSkills } from "../harness-capabilities/scan.ts";
import type { SkillService } from "./service.ts";

/** What the skills module exposes to the catalog (ctx.getService("skills")). */
interface SkillsLookup {
  readonly skills: SkillService;
}

export interface InstalledSkill {
  key: string;
  name: string;
  description?: string;
  file?: string;
  read(): Promise<string>;
}

/** `harness: false` leaves out the skills installed into a Harness (and the scan of its folders). */
export async function botSkills(
  ctx: PacRuntimeContext,
  options: { harness?: boolean } = {},
): Promise<InstalledSkill[]> {
  const managed = ctx.getService<SkillsLookup>("skills")?.skills;
  const [native, stored] = await Promise.all([
    options.harness === false
      ? { skills: [] }
      : scanHarnessSkills({ home: ctx.homeDir, env: process.env }),
    managed?.list().catch(() => []) ?? [],
  ]);
  const entries = new Map<string, InstalledSkill>();
  const addFile = (key: string, name: string, file: string, description?: string) =>
    entries.set(key, {
      key,
      name,
      file,
      ...(description ? { description } : {}),
      read: () => NodeFSP.readFile(file, "utf8"),
    });

  for (const skill of native.skills) {
    const origin = skill.origins.find((entry) => !entry.disabled && !entry.project);
    if (origin)
      addFile(
        "harness:" + skill.name,
        skill.name,
        NodePath.join(origin.file, "SKILL.md"),
        skill.description,
      );
  }
  if (managed) {
    for (const file of managed.builtinSkillFiles()) {
      const name = NodePath.basename(NodePath.dirname(file));
      addFile("shared:" + name, name, file);
    }
    for (const skill of stored) {
      const key = (skill.shared ? "shared:" : "user:") + skill.name;
      if (!skill.enabled) {
        entries.delete(key);
        continue;
      }
      const local = entries.get(key);
      const file =
        local?.file ??
        (skill.uri && NodePath.isAbsolute(skill.uri)
          ? NodePath.join(skill.uri, "SKILL.md")
          : undefined);
      entries.set(key, {
        ...local,
        key,
        name: skill.name,
        ...(file ? { file } : {}),
        ...(skill.description ? { description: skill.description } : {}),
        read: local?.read ?? (() => managed.skillContent(skill)),
      });
    }
  }
  return [...entries.values()];
}

/**
 * A search is usually followed by a read, and each lists every skill folder on this computer;
 * the two share one listing for a few seconds.
 */
const LISTING_MS = 5_000;
const listings = new WeakMap<
  PacRuntimeContext,
  { at: number; revision: number | undefined; skills: Promise<InstalledSkill[]> }
>();
function listedSkills(ctx: PacRuntimeContext): Promise<InstalledSkill[]> {
  // A skill switched off or removed a moment ago must not be offered from the shared listing.
  const revision = ctx.getService<SkillsLookup>("skills")?.skills.revision;
  const cached = listings.get(ctx);
  if (cached && cached.revision === revision && Date.now() - cached.at < LISTING_MS)
    return cached.skills;
  const skills = botSkills(ctx);
  listings.set(ctx, { at: Date.now(), revision, skills });
  skills.catch(() => listings.delete(ctx));
  return skills;
}

export const skillDiscoveryTools = (ctx: PacRuntimeContext): PacTool[] => [
  {
    name: "pac_skills_search",
    description:
      "Find an enabled PAC or installed Harness skill by name or task. Returns matching skill keys and summaries. Use pac_skills_read to load the instructions.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    readOnly: true,
    handler: async (args) => {
      const query = requireString(args, "query").trim().toLowerCase();
      // Every word that matches counts, the name most; a word that matches nothing costs nothing.
      const terms = query
        .split(/[\s,，。、]+/u)
        .filter((term) => term.length > 0)
        .map((term) => [term])
        .concat(englishTermGroups(query));
      // The one catalog (ACO's skills and each Harness's own) is what is searched.
      const { capabilities } = await capabilityCatalog(ctx);
      return {
        skills: capabilities
          .filter((entry) => entry.kind === "skill" && capabilityUsable(entry))
          .map((skill) => {
            const name = skill.name.toLowerCase();
            const text = (skill.key + " " + (skill.description ?? "")).toLowerCase();
            let score = 0;
            for (const words of terms)
              score += words.some((word) => name.includes(word))
                ? 3
                : words.some((word) => text.includes(word))
                  ? 1
                  : 0;
            return { skill, score };
          })
          .filter((hit) => hit.score > 0)
          .sort(
            (left, right) =>
              right.score - left.score || left.skill.key.localeCompare(right.skill.key),
          )
          .slice(0, 20)
          .map(({ skill: { key, name, description } }) => ({ key, name, description })),
      };
    },
  },
  {
    name: "pac_skills_read",
    description:
      "Read an enabled skill's SKILL.md by exact catalog key. Continue at nextOffset when present. Resolve referenced files relative to the returned directory.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" }, offset: { type: "integer", minimum: 0 } },
      required: ["key"],
      additionalProperties: false,
    },
    readOnly: true,
    handler: async (args) => {
      const key = requireString(args, "key");
      const offset = args.offset ?? 0;
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
        throw new PacHttpError(400, "invalid_argument", "offset must be a nonnegative integer.");
      const skill = (await listedSkills(ctx)).find((entry) => entry.key === key);
      if (!skill) throw new PacHttpError(404, "not_found", "This skill is unavailable.");
      const content = await skill.read();
      if (offset === 0 && !key.startsWith("harness:"))
        ctx.getService<SkillsLookup>("skills")?.skills.markSkillUsed(key);
      const text = content.slice(offset, offset + 12000);
      const end = offset + text.length;
      return {
        key,
        text,
        ...(skill.file ? { directory: NodePath.dirname(skill.file) } : {}),
        ...(end < content.length ? { nextOffset: end } : {}),
      };
    },
  },
];
