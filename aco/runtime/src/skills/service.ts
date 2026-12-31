// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Reads pac-skills/ and runs outside Effect.
/**
 * 09 · 技能: the skills ACO manages, as folders behind the SkillStore seam. This service adds what
 * the folders cannot say: which shipped with ACO, which are switched off, which was read last.
 * Skills a Harness installed for itself are never touched here (catalog.ts lists them).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SkillImport, SkillInfo, SkillUpdateReview } from "@t3tools/pac-contracts";

import type { PacLogger } from "../module.ts";
import { openMemoryDb } from "../store/memoryDb.ts";
import type { PacDb } from "../store/sqlite.ts";
import { isRecord, PacHttpError, sha256 } from "../util.ts";
import { frontMatter, SHARED_SKILLS, USER_SKILLS } from "./fileStore.ts";
import type { SkillStore } from "./store.ts";

/** The store reports itself down. The code predates the split from the memory module; the App reads it. */
export const skillsUnavailable = () =>
  new PacHttpError(503, "memory_unavailable", "技能目录不可用：这台电脑上的技能文件夹读不到。");

export interface SkillServiceOptions {
  store: SkillStore;
  dataDir: string;
  log: PacLogger;
  /** pac-skills/ directory (PAC_SKILLS_DIR overrides). */
  skillsDir?: string;
  now?: () => number;
}

export class SkillService {
  readonly db: PacDb;
  private readonly options: SkillServiceOptions;
  private changes = 0;

  /** Goes up whenever a skill is added, removed, updated or switched; a cached list checks it. */
  get revision() {
    return this.changes;
  }

  invalidateCatalog() {
    this.changes += 1;
  }

  constructor(options: SkillServiceOptions) {
    this.options = options;
    this.db = openMemoryDb(options.dataDir);
  }

  close() {
    this.db.close();
  }

  private iso() {
    return new Date(this.options.now?.() ?? Date.now()).toISOString();
  }

  /** Runs a SkillStore call; a store that reports itself down becomes unavailable. */
  private async ov<T>(task: () => Promise<T>): Promise<T> {
    const health = this.options.store.health();
    if (health.last() === false && !(await health.check()).healthy) throw skillsUnavailable();
    return task();
  }

  async list(): Promise<SkillInfo[]> {
    const result = await this.ov(() => this.options.store.listSkills());
    const builtin = new Set(
      this.db.all<{ name: string }>("SELECT name FROM skill_import").map((row) => row.name),
    );
    const disabled = this.db
      .all<{ name: string; shared: number; description: string | null }>(
        "SELECT name, shared, description FROM skill_disabled ORDER BY name",
      )
      .map((row): SkillInfo => {
        const root = row.shared ? SHARED_SKILLS : USER_SKILLS;
        const git = this.options.store.parkedGit?.(row.name, root);
        return {
          name: row.name,
          ...(row.description ? { description: row.description } : {}),
          root,
          shared: row.shared === 1,
          ...(row.shared === 1 && builtin.has(row.name) ? { builtin: true } : {}),
          ...(git ? { git } : {}),
          enabled: false,
        };
      });
    const active = (result?.skills ?? []).map((skill): SkillInfo => {
      const root =
        skill.root_uri ?? (skill.uri?.startsWith(SHARED_SKILLS) ? SHARED_SKILLS : USER_SKILLS);
      const shared = root === SHARED_SKILLS;
      const description = skill.description ?? skill.abstract;
      return {
        name: skill.name,
        ...(description ? { description } : {}),
        root,
        shared,
        ...(shared && builtin.has(skill.name) ? { builtin: true } : {}),
        ...(skill.uri ? { uri: skill.uri } : {}),
        ...(skill.git ? { git: skill.git } : {}),
        enabled: true,
      };
    });
    // A native installer may recreate a parked name. Keep the switch authoritative.
    const blocked = new Set(disabled.map((s) => s.root + "/" + s.name));
    return [...active.filter((s) => !blocked.has(s.root + "/" + s.name)), ...disabled];
  }

  /**
   * 技能开关: turning a skill off moves its folder out of the store (agents no longer find it) and
   * keeps its SKILL.md here for the list; turning it on moves the folder back.
   */
  async setSkillEnabled(name: string, shared: boolean, enabled: boolean): Promise<SkillInfo> {
    this.changes += 1;
    const root = shared ? SHARED_SKILLS : USER_SKILLS;
    const stored = this.db.get<{ content: string; description: string | null }>(
      "SELECT content, description FROM skill_disabled WHERE name = ? AND shared = ?",
      name,
      shared ? 1 : 0,
    );
    if (enabled) {
      if (!stored) {
        const current = (await this.list()).find(
          (skill) => skill.name === name && skill.shared === shared,
        );
        if (!current)
          throw new PacHttpError(404, "not_found", PacHttpError.text`No skill ${name}.`);
        return current;
      }
      // The parked folder comes back whole; a skill turned off before folders were parked has
      // only the SKILL.md saved here.
      const added = await this.ov(
        async () =>
          (await this.options.store.restoreSkill?.(name, root)) ??
          this.options.store.putSkill(name, {
            data: stored.content,
            target_uri: root,
            wait: true,
          }),
      );
      this.db.run("DELETE FROM skill_disabled WHERE name = ? AND shared = ?", name, shared ? 1 : 0);
      return {
        name,
        ...(stored.description ? { description: stored.description } : {}),
        root,
        shared,
        ...(added?.uri ? { uri: added.uri } : {}),
        enabled: true,
      };
    }
    if (stored) {
      return {
        name,
        ...(stored.description ? { description: stored.description } : {}),
        root,
        shared,
        enabled: false,
      };
    }
    const current = (await this.list()).find(
      (skill) => skill.name === name && skill.shared === shared && skill.enabled !== false,
    );
    if (!current) throw new PacHttpError(404, "not_found", PacHttpError.text`No skill ${name}.`);
    const content = await this.skillContent(current);
    this.db.run(
      "INSERT INTO skill_disabled (name, shared, description, content, disabled_at) VALUES (?, ?, ?, ?, ?)",
      name,
      shared ? 1 : 0,
      current.description ?? null,
      content,
      this.iso(),
    );
    try {
      await this.ov(async () => {
        if (!(await this.options.store.parkSkill?.(name, root)))
          await this.options.store.deleteSkill(name, root);
      });
    } catch (error) {
      this.db.run("DELETE FROM skill_disabled WHERE name = ? AND shared = ?", name, shared ? 1 : 0);
      throw error;
    }
    return { ...current, enabled: false };
  }

  /** SKILL.md of an installed skill: from the store, else the bundled pac-skills/ copy. */
  async skillContent(skill: SkillInfo): Promise<string> {
    const uri = skill.uri ?? `${skill.root}/${skill.name}`;
    try {
      const content = await this.ov(() =>
        this.options.store.read(`${uri.replace(/\/+$/, "")}/SKILL.md`),
      );
      if (content.trim()) return content;
    } catch (error) {
      if (error instanceof PacHttpError && error.code === "memory_unavailable") throw error;
    }
    const dir = this.options.skillsDir;
    const file = dir ? NodePath.join(dir, skill.name, "SKILL.md") : undefined;
    if (file && /^[a-z0-9][a-z0-9_-]*$/i.test(skill.name) && NodeFS.existsSync(file)) {
      return NodeFS.readFileSync(file, "utf8");
    }
    throw new PacHttpError(
      409,
      "skill_unreadable",
      PacHttpError.text`Could not read ${skill.name} to keep it while off.`,
    );
  }

  /** `metadata.pac.requires: [tool, ...]` from a base skill's front matter. */
  skillRequirements(name: string): string[] {
    const dir = this.options.skillsDir;
    if (!dir) return [];
    const file = NodePath.join(dir, name, "SKILL.md");
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name) || !NodeFS.existsSync(file)) return [];
    const front = /^---\s*\n([\s\S]*?)\n---/.exec(NodeFS.readFileSync(file, "utf8"))?.[1] ?? "";
    const list = /^\s*requires\s*:\s*\[([^\]]*)\]/m.exec(front)?.[1] ?? "";
    return list
      .split(",")
      .map((item) => item.trim().replace(/^["']|["']$/g, ""))
      .filter((item) => item.length > 0);
  }

  async importSkill(input: SkillImport, options?: { createOnly?: boolean }): Promise<SkillInfo> {
    if (
      !isRecord(input) ||
      Object.hasOwn(input, "content") === Object.hasOwn(input, "git") ||
      (input.shared !== undefined && typeof input.shared !== "boolean")
    )
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Give one skill source and an optional sharing flag.",
      );
    const data = "content" in input ? input.content : input.git;
    if (
      typeof data !== "string" ||
      !data.trim() ||
      ("git" in input && !/^https:\/\/\S+$/iu.test(data.trim()))
    )
      throw new PacHttpError(400, "invalid_argument", "Give the SKILL.md content or a Git URL.");
    const declared = "content" in input ? frontMatter(data).name : undefined;
    if ("content" in input && !declared) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "SKILL.md needs front matter with name and description.",
      );
    }
    const shared = input.shared !== false;
    const target = shared ? SHARED_SKILLS : USER_SKILLS;
    // Internal pack repairs and Bot revisions intentionally replace their guide. An install never does.
    const added = await this.ov(() =>
      declared && !options?.createOnly
        ? this.options.store.putSkill(declared, { data, target_uri: target, wait: true })
        : this.options.store.addSkill({
            data,
            target_uri: target,
            wait: true,
            isReserved: (name) =>
              !!this.db.get(
                "SELECT name FROM skill_disabled WHERE name = ? AND shared = ?",
                name,
                shared ? 1 : 0,
              ),
          }),
    );
    this.changes += 1;
    const name = added?.name ?? declared ?? "skill";
    return {
      name,
      root: target,
      shared,
      ...("git" in input ? { git: data.trim() } : {}),
      ...(added?.uri ? { uri: added.uri } : {}),
      enabled: true,
    };
  }

  /** 更新: a skill installed from Git is fetched again from the same address. */
  async updateSkill(
    name: string,
    shared: boolean,
    confirm?: string,
  ): Promise<SkillInfo | { review: SkillUpdateReview }> {
    this.changes += 1;
    const update = this.options.store.updateSkill?.bind(this.options.store);
    if (!update)
      throw new PacHttpError(
        409,
        "skill_not_from_git",
        PacHttpError.text`${name} was not installed from Git.`,
      );
    const result = await this.ov(() => update(name, shared ? SHARED_SKILLS : USER_SKILLS, confirm));
    if (result?.review) return { review: result.review };
    const current = (await this.list()).find(
      (skill) => skill.name === name && skill.shared === shared,
    );
    if (!current) throw new PacHttpError(404, "not_found", PacHttpError.text`No skill ${name}.`);
    return current;
  }

  async deleteSkill(name: string, shared: boolean): Promise<void> {
    this.changes += 1;
    const off = this.db.get(
      "SELECT name FROM skill_disabled WHERE name = ? AND shared = ?",
      name,
      shared ? 1 : 0,
    );
    if (off) {
      await this.options.store.dropParkedSkill?.(name, shared ? SHARED_SKILLS : USER_SKILLS);
      this.db.run("DELETE FROM skill_disabled WHERE name = ? AND shared = ?", name, shared ? 1 : 0);
      if (shared) this.db.run("DELETE FROM skill_import WHERE name = ?", name);
      return;
    }
    await this.ov(() => this.options.store.deleteSkill(name, shared ? SHARED_SKILLS : USER_SKILLS));
    if (shared) this.db.run("DELETE FROM skill_import WHERE name = ?", name);
  }

  /** An Agent read this skill: it moves to the front of the list a new thread is shown. */
  markSkillUsed(key: string) {
    this.db.run(
      "INSERT INTO skill_use (key, used_at) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET used_at = excluded.used_at",
      key,
      this.iso(),
    );
  }

  /** Skill keys, the one read last first. */
  recentSkillKeys(): string[] {
    return this.db
      .all<{ key: string }>("SELECT key FROM skill_use ORDER BY used_at DESC, key")
      .map((row) => row.key);
  }

  /** Enabled bundled skills a local CLI can read before they are indexed. */
  builtinSkillFiles(): string[] {
    const dir = this.options.skillsDir;
    if (!dir || !NodeFS.existsSync(dir)) return [];
    const disabled = new Set(
      this.db
        .all<{ name: string }>("SELECT name FROM skill_disabled WHERE shared=1")
        .map((row) => row.name),
    );
    return NodeFS.readdirSync(dir, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          /^[a-z0-9][a-z0-9_-]*$/i.test(entry.name) &&
          !disabled.has(entry.name),
      )
      .map((entry) => NodePath.join(dir, entry.name, "SKILL.md"))
      .filter((file) => NodeFS.existsSync(file))
      .sort();
  }

  async importBuiltinSkills(): Promise<{
    imported: string[];
    unchanged: string[];
    failed: string[];
  }> {
    const out = { imported: [] as string[], unchanged: [] as string[], failed: [] as string[] };
    const dir = this.options.skillsDir;
    if (!dir || !NodeFS.existsSync(dir)) return out;
    if (!(await this.options.store.health().check()).healthy) return out;
    const listed = await this.options.store.listSkills().catch(() => ({ skills: [] }));
    const installed = new Set(
      (listed.skills ?? [])
        .filter((skill) => (skill.root_uri ?? SHARED_SKILLS) === SHARED_SKILLS)
        .map((skill) => skill.name),
    );
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = NodePath.join(dir, entry.name, "SKILL.md");
      if (!NodeFS.existsSync(file)) continue;
      const content = NodeFS.readFileSync(file, "utf8");
      const name =
        /^\s*name\s*:\s*(.+)$/m
          .exec(content)?.[1]
          ?.trim()
          .replace(/^["']|["']$/g, "") ?? entry.name;
      const hash = sha256(content);
      if (this.db.get("SELECT name FROM skill_disabled WHERE name = ? AND shared = 1", name)) {
        out.unchanged.push(name);
        continue;
      }
      const previous = this.db.get<{ hash: string }>(
        "SELECT hash FROM skill_import WHERE name = ?",
        name,
      );
      if (previous?.hash === hash && installed.has(name)) {
        out.unchanged.push(name);
        continue;
      }
      try {
        await this.options.store.putSkill(name, {
          data: content,
          target_uri: SHARED_SKILLS,
          wait: true,
        });
        this.db.run(
          `INSERT INTO skill_import (name, hash, imported_at) VALUES (?, ?, ?)
           ON CONFLICT(name) DO UPDATE SET hash = excluded.hash, imported_at = excluded.imported_at`,
          name,
          hash,
          this.iso(),
        );
        out.imported.push(name);
        this.changes += 1;
      } catch (error) {
        out.failed.push(name);
        this.options.log.warn("PAC base skill import failed", {
          skill: name,
          error: String(error),
        });
      }
    }
    return out;
  }
}
