// oxlint-disable effecttsgo/node-builtin-import -- Skill folders on disk, outside Effect.
/**
 * 09 · 技能 as files (docs/proposals/remove-openviking.md 4.4): each skill is a folder with a
 * SKILL.md (front matter: name, description) and whatever files it ships, under
 * `~/.pac/skills/shared/` (every Agent and Bot on this computer) or `~/.pac/skills/personal/`.
 * Replaces OpenViking's skill store behind the same SkillStore seam.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { readSkillFrontmatter, readSkillHead } from "../harness-capabilities/scan.ts";
import type { SkillUpdateReview } from "@t3tools/pac-contracts";

import { PacHttpError, sha256, stableJson } from "../util.ts";
import type { SkillAddInput, SkillListResult, SkillStore } from "./store.ts";

/** Logical roots the memory service passes around (stored in skill_disabled, shown as `root`). */
export const SHARED_SKILLS = "pac://skills/shared";
export const USER_SKILLS = "pac://skills/personal";

export const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;
const GIT_TIMEOUT_MS = 120_000;

/** `name:` / `description:` from SKILL.md front matter (YAML, so folded descriptions read whole). */
export const frontMatter = readSkillFrontmatter;

/** Inside a skill cloned from Git: the address it came from, so it can be updated from there. */
const GIT_SOURCE_FILE = ".pac-git";

function skillGitSource(address: string) {
  const url = URL.parse(address);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    /[\\\s?#]/u.test(address)
  ) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Use an HTTPS Git address without credentials, query or fragment.",
    );
  }
  if (url.hostname !== "github.com") return { repository: url.href };

  // Check the original path too: URL normalizes traversal segments before exposing pathname.
  const [owner, repo, kind, branch, ...path] = url.pathname.slice(1).replace(/\/$/u, "").split("/");
  const validSegment = (part: string) =>
    /^[a-z0-9_.-]+$/iu.test(part) && !part.endsWith(".") && part.toLowerCase() !== ".git";
  if (
    /^https:\/\/github\.com(\/.*)$/iu.exec(address)?.[1] !== url.pathname ||
    !owner ||
    !validSegment(owner) ||
    !repo ||
    !validSegment(repo) ||
    (kind !== undefined &&
      (kind !== "tree" ||
        !branch ||
        !validSegment(branch) ||
        /^[.-]/u.test(branch) ||
        branch.includes("..") ||
        branch.endsWith(".lock") ||
        path.length === 0 ||
        !path.every(validSegment)))
  ) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Use a GitHub repository or its /tree/<branch>/<skill-folder> URL.",
    );
  }
  return { repository: `https://github.com/${owner}/${repo}`, branch, path };
}

const alwaysHealthy = {
  check: async () => ({ healthy: true }),
  last: () => true,
  markDown: () => undefined,
};

export class FileSkillStore implements SkillStore {
  readonly sharedDir: string;
  readonly personalDir: string;
  /** Skills turned off wait here, whole, so their scripts and templates come back with them. */
  private readonly parkedDir: string;
  private readonly git: string;

  constructor(options: { homeDir: string; git?: string }) {
    const root = NodePath.join(options.homeDir, ".pac", "skills");
    this.sharedDir = NodePath.join(root, "shared");
    this.personalDir = NodePath.join(root, "personal");
    this.parkedDir = NodePath.join(options.homeDir, ".pac", "skills-disabled");
    this.git = options.git ?? "git";
  }

  health() {
    return alwaysHealthy;
  }

  private dirOf(root: string | undefined): string {
    if (root === undefined || root === SHARED_SKILLS) return this.sharedDir;
    if (root === USER_SKILLS) return this.personalDir;
    throw new PacHttpError(400, "invalid_argument", PacHttpError.text`Unknown skill root ${root}.`);
  }

  private rootOf(dir: string) {
    return dir === this.personalDir ? USER_SKILLS : SHARED_SKILLS;
  }

  private checkName(name: string) {
    if (!SKILL_NAME.test(name))
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Skill names: letters, digits, _ and -, starting with a letter or digit, up to 64.",
      );
  }

  async listSkills(): Promise<SkillListResult> {
    const skills: NonNullable<SkillListResult["skills"]> = [];
    for (const dir of [this.sharedDir, this.personalDir]) {
      let entries: NodeFS.Dirent[];
      try {
        entries = NodeFS.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || !SKILL_NAME.test(entry.name)) continue;
        const folder = NodePath.join(dir, entry.name);
        // Only the front matter is needed here, and a SKILL.md can be long.
        const head = await readSkillHead(NodePath.join(folder, "SKILL.md"));
        if (head === undefined) continue;
        const { description } = frontMatter(head);
        const git = this.gitSource(folder);
        skills.push({
          name: entry.name,
          root_uri: this.rootOf(dir),
          uri: folder,
          ...(description ? { description } : {}),
          ...(git ? { git } : {}),
        });
      }
    }
    return { skills };
  }

  /** Writes SKILL.md for `name` (other files in the folder stay). */
  async putSkill(
    name: string,
    input: { data: unknown; target_uri?: string; wait?: boolean },
  ): Promise<{ name?: string; uri?: string }> {
    this.checkName(name);
    if (typeof input.data !== "string" || !input.data.trim())
      throw new PacHttpError(400, "invalid_argument", "SKILL.md content is empty.");
    const folder = NodePath.join(this.dirOf(input.target_uri), name);
    NodeFS.mkdirSync(folder, { recursive: true });
    const file = NodePath.join(folder, "SKILL.md");
    const temp = `${file}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temp, input.data, "utf8");
    NodeFS.renameSync(temp, file);
    return { name, uri: folder };
  }

  /** A SKILL.md (named by its front matter) or a git address (https) holding one. */
  async addSkill(input: SkillAddInput): Promise<{ name?: string; uri?: string }> {
    if (typeof input.data !== "string" || !input.data.trim())
      throw new PacHttpError(400, "invalid_argument", "Give the SKILL.md content or a Git URL.");
    const data = input.data.trim();
    const dir = this.dirOf(input.target_uri);
    if (!/^https:\/\//i.test(data)) {
      const { name } = frontMatter(data);
      if (!name)
        throw new PacHttpError(
          400,
          "invalid_argument",
          "SKILL.md needs front matter with name and description.",
        );
      this.requireNewSkill(name, dir, input.isReserved);
      return this.putSkill(name, {
        data: input.data,
        ...(input.target_uri ? { target_uri: input.target_uri } : {}),
      });
    }
    return this.cloneSkill(data, dir, { isReserved: input.isReserved });
  }

  private requireNewSkill(name: string, dir: string, isReserved: SkillAddInput["isReserved"]) {
    this.checkName(name);
    if (
      NodeFS.lstatSync(NodePath.join(dir, name), { throwIfNoEntry: false }) ||
      NodeFS.lstatSync(this.parkedFolder(name, this.rootOf(dir)), { throwIfNoEntry: false }) ||
      isReserved?.(name)
    ) {
      throw new PacHttpError(
        409,
        "skill_exists",
        PacHttpError.text`A skill named ${name} is already installed in this scope.`,
      );
    }
  }

  private gitSource(folder: string): string | undefined {
    try {
      const file = NodePath.join(folder, GIT_SOURCE_FILE);
      if (!NodeFS.lstatSync(folder).isDirectory() || !NodeFS.lstatSync(file).isFile()) return;
      return NodeFS.readFileSync(file, "utf8").trim() || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Clones the skill's Git address again. A skill is instructions an Agent follows, so what the
   * repository holds now is installed only once you have seen what changes: without `confirm`
   * naming exactly this content, the result is a review and the folder stays as it is.
   */
  async updateSkill(
    name: string,
    targetUri?: string,
    confirm?: string,
  ): Promise<{ name: string; uri: string; review?: SkillUpdateReview }> {
    this.checkName(name);
    const dir = this.dirOf(targetUri);
    const git = this.gitSource(NodePath.join(dir, name));
    if (!git)
      throw new PacHttpError(
        409,
        "skill_not_from_git",
        PacHttpError.text`${name} was not installed from Git.`,
      );
    return this.cloneSkill(git, dir, { expected: name, confirm });
  }

  /** Each file of a skill folder (not `.git`, not the address note) with a hash of its content. */
  private fileHashes(root: string): Map<string, string> {
    const files = new Map<string, string>();
    const walk = (dir: string) => {
      let entries: NodeFS.Dirent[];
      try {
        entries = NodeFS.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === ".git" || entry.name === GIT_SOURCE_FILE) continue;
        const path = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile())
          files.set(
            NodePath.relative(root, path),
            NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(path)).digest("hex"),
          );
      }
    };
    walk(root);
    return files;
  }

  private reviewUpdate(installed: string, fetched: string): SkillUpdateReview {
    const before = this.fileHashes(installed);
    const after = this.fileHashes(fetched);
    const names = (keep: (name: string) => boolean, of = after) =>
      [...of.keys()].filter(keep).sort();
    return {
      version: sha256(stableJson([Object.fromEntries(before), Object.fromEntries(after)])),
      added: names((name) => !before.has(name)),
      changed: names((name) => before.has(name) && before.get(name) !== after.get(name)),
      removed: names((name) => !after.has(name), before),
    };
  }

  /** `expected`: the skill being updated, which the repository must still hold under that name. */
  private async cloneSkill(
    url: string,
    dir: string,
    action:
      | { isReserved: SkillAddInput["isReserved"] }
      | { expected: string; confirm: string | undefined },
  ): Promise<{ name: string; uri: string; review?: SkillUpdateReview }> {
    const git = skillGitSource(url);
    const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-skill-"));
    try {
      const checkout = NodePath.join(temp, "repo");
      await new Promise<void>((resolve, reject) => {
        NodeChildProcess.execFile(
          this.git,
          [
            "clone",
            "--depth",
            "1",
            "--no-tags",
            ...(git.branch ? ["--branch", git.branch] : []),
            "--",
            git.repository,
            checkout,
          ],
          {
            timeout: GIT_TIMEOUT_MS,
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo" },
          },
          (error) =>
            error
              ? reject(
                  new PacHttpError(
                    422,
                    "git_clone_failed",
                    "Could not clone the skill. Check the repository, branch and network connection.",
                  ),
                )
              : resolve(),
        );
      });
      const source = this.findSkillFolder(checkout, git.path);
      this.checkTree(source);
      const content = NodeFS.readFileSync(NodePath.join(source, "SKILL.md"), "utf8");
      const name = frontMatter(content).name ?? NodePath.basename(source);
      this.checkName(name);
      if ("expected" in action && name !== action.expected)
        throw new PacHttpError(
          422,
          "skill_renamed",
          PacHttpError.text`That repository now holds ${name}, not ${action.expected}. Install it as a new skill.`,
        );
      const target = NodePath.join(dir, name);
      if ("expected" in action) {
        if (this.gitSource(target) !== url)
          throw new PacHttpError(
            409,
            "skill_changed",
            "The installed skill changed during the update.",
          );
        const review = this.reviewUpdate(target, source);
        if (action.confirm !== review.version) return { name, uri: target, review };
      } else {
        this.requireNewSkill(name, dir, action.isReserved);
      }
      NodeFS.mkdirSync(dir, { recursive: true });
      const staging = NodeFS.mkdtempSync(NodePath.join(dir, `.${name}-`));
      const backup = `${staging}.previous`;
      try {
        NodeFS.cpSync(source, staging, {
          recursive: true,
          filter: (from) => NodePath.basename(from) !== ".git",
        });
        NodeFS.writeFileSync(NodePath.join(staging, GIT_SOURCE_FILE), `${url}\n`, "utf8");
        if ("expected" in action) NodeFS.renameSync(target, backup);
        try {
          NodeFS.renameSync(staging, target);
        } catch (error) {
          if ("expected" in action) NodeFS.renameSync(backup, target);
          throw error;
        }
        if ("expected" in action) NodeFS.rmSync(backup, { recursive: true, force: true });
      } finally {
        NodeFS.rmSync(staging, { recursive: true, force: true });
      }
      return { name, uri: target };
    } finally {
      NodeFS.rmSync(temp, { recursive: true, force: true });
    }
  }

  /** The repository root, or its one folder (or skills/<one>) that has a SKILL.md. */
  private findSkillFolder(checkout: string, path?: readonly string[]): string {
    if (path?.length) {
      let folder = checkout;
      for (const part of path) {
        folder = NodePath.join(folder, part);
        const entry = NodeFS.lstatSync(folder, { throwIfNoEntry: false });
        if (entry?.isSymbolicLink())
          throw new PacHttpError(422, "skill_rejected", "The skill path contains a link.");
        if (!entry?.isDirectory())
          throw new PacHttpError(422, "skill_not_found", "The skill folder could not be found.");
      }
      const file = NodeFS.lstatSync(NodePath.join(folder, "SKILL.md"), { throwIfNoEntry: false });
      if (file?.isSymbolicLink())
        throw new PacHttpError(422, "skill_rejected", "SKILL.md must not be a link.");
      if (!file?.isFile())
        throw new PacHttpError(422, "skill_not_found", "No SKILL.md in that folder.");
      return folder;
    }
    if (NodeFS.existsSync(NodePath.join(checkout, "SKILL.md"))) return checkout;
    const candidates: string[] = [];
    for (const parent of [checkout, NodePath.join(checkout, "skills")]) {
      let entries: NodeFS.Dirent[] = [];
      try {
        if (!NodeFS.lstatSync(parent).isDirectory()) continue;
        entries = NodeFS.readdirSync(parent, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.name.toLowerCase() === ".git") continue;
        if (entry.isDirectory() && NodeFS.existsSync(NodePath.join(parent, entry.name, "SKILL.md")))
          candidates.push(NodePath.join(parent, entry.name));
      }
    }
    if (candidates.length === 1) return candidates[0]!;
    throw new PacHttpError(
      422,
      "skill_not_found",
      candidates.length === 0
        ? "No SKILL.md in that repository."
        : "That repository holds several skills; give the address of one.",
    );
  }

  /** No links, at most MAX_FILES files and MAX_BYTES in all. */
  private checkTree(root: string) {
    let files = 0;
    let bytes = 0;
    const walk = (dir: string) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const path = NodePath.join(dir, entry.name);
        if (entry.isSymbolicLink())
          throw new PacHttpError(
            422,
            "skill_rejected",
            PacHttpError.text`The skill contains a link (${entry.name}).`,
          );
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile()) {
          files += 1;
          bytes += NodeFS.statSync(path).size;
          if (files > MAX_FILES || bytes > MAX_BYTES)
            throw new PacHttpError(422, "skill_rejected", "The skill is too large.");
        }
      }
    };
    walk(root);
  }

  async deleteSkill(name: string, targetUri?: string): Promise<unknown> {
    this.checkName(name);
    const folder = NodePath.join(this.dirOf(targetUri), name);
    NodeFS.rmSync(folder, { recursive: true, force: true });
    return { name };
  }

  private parkedFolder(name: string, targetUri: string | undefined) {
    this.checkName(name);
    const scope = this.dirOf(targetUri) === this.personalDir ? "personal" : "shared";
    return NodePath.join(this.parkedDir, scope, name);
  }

  parkedGit(name: string, targetUri?: string) {
    return this.gitSource(this.parkedFolder(name, targetUri));
  }

  async parkSkill(name: string, targetUri?: string): Promise<boolean> {
    const parked = this.parkedFolder(name, targetUri);
    const folder = NodePath.join(this.dirOf(targetUri), name);
    if (!NodeFS.existsSync(folder)) return false;
    NodeFS.mkdirSync(NodePath.dirname(parked), { recursive: true });
    if (NodeFS.lstatSync(parked, { throwIfNoEntry: false }))
      throw new PacHttpError(
        409,
        "skill_exists",
        "A parked copy already exists. Both copies have been kept.",
      );
    NodeFS.renameSync(folder, parked);
    return true;
  }

  async restoreSkill(
    name: string,
    targetUri?: string,
  ): Promise<{ name: string; uri: string } | undefined> {
    const parked = this.parkedFolder(name, targetUri);
    const folder = NodePath.join(this.dirOf(targetUri), name);
    if (NodeFS.lstatSync(folder, { throwIfNoEntry: false }))
      throw new PacHttpError(
        409,
        "skill_exists",
        "Move the conflicting folder before restoring. Both copies have been kept.",
      );
    if (!NodeFS.existsSync(NodePath.join(parked, "SKILL.md"))) return undefined;
    NodeFS.mkdirSync(NodePath.dirname(folder), { recursive: true });
    NodeFS.renameSync(parked, folder);
    return { name, uri: folder };
  }

  async dropParkedSkill(name: string, targetUri?: string): Promise<void> {
    const parked = this.parkedFolder(name, targetUri);
    if (NodeFS.lstatSync(NodePath.join(this.dirOf(targetUri), name), { throwIfNoEntry: false }))
      throw new PacHttpError(
        409,
        "skill_exists",
        "Move the conflicting folder before deleting the disabled skill.",
      );
    NodeFS.rmSync(parked, { recursive: true, force: true });
  }

  /** Reads a file inside one of the skill folders (e.g. `<folder>/SKILL.md`). */
  async read(uri: string): Promise<string> {
    const path = NodePath.resolve(uri);
    const inside = [this.sharedDir, this.personalDir].some((dir) =>
      path.startsWith(dir + NodePath.sep),
    );
    if (!inside) throw new PacHttpError(400, "invalid_argument", "Not a skill file.");
    const real = NodeFS.realpathSync(path);
    const realInside = [this.sharedDir, this.personalDir].some((dir) => {
      try {
        return real.startsWith(NodeFS.realpathSync(dir) + NodePath.sep);
      } catch {
        return false;
      }
    });
    if (!realInside) throw new PacHttpError(400, "invalid_argument", "Not a skill file.");
    return NodeFS.readFileSync(real, "utf8");
  }
}
