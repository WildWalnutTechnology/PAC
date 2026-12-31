// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Local skill directories, outside Effect.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import type { SkillInfo } from "@t3tools/pac-contracts";
import * as NodePath from "node:path";
import {
  scanHarnessSkills,
  skillRoots,
  type HarnessScanOptions,
} from "../harness-capabilities/scan.ts";
import { PacHttpError } from "../util.ts";
import { frontMatter, SKILL_NAME } from "./fileStore.ts";
import type { PacTool } from "../module.ts";
import type { SkillService } from "./service.ts";

const stat = (file: string) => NodeFS.lstatSync(file, { throwIfNoEntry: false });
const pointsAt = (file: string, target: string) =>
  stat(file)?.isSymbolicLink() &&
  NodePath.resolve(NodePath.dirname(file), NodeFS.readlinkSync(file)) === target;

function checkBundle(dir: string, name: string) {
  const identity = NodeFS.lstatSync(dir);
  const digest = NodeCrypto.createHash("sha256").update(
    JSON.stringify([dir, identity.dev, identity.ino]),
  );
  let count = 0;
  let size = 0;
  function visit(folder: string, depth: number) {
    if (depth > 16) throw new PacHttpError(400, "invalid_argument", "Skill folder too deep.");
    for (const entry of NodeFS.readdirSync(folder).sort()) {
      const file = NodePath.join(folder, entry);
      const info = NodeFS.lstatSync(file);
      size += info.size;
      if (++count > 500 || size > 20 * 1024 * 1024)
        throw new PacHttpError(400, "invalid_argument", "Skill bundle too large.");
      if (
        entry.startsWith(".") ||
        /\.(pem|key|p12)$/i.test(entry) ||
        (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))
      )
        throw new PacHttpError(
          400,
          "invalid_argument",
          "Remove hidden files, keys, links and special files before sharing.",
        );
      digest.update(JSON.stringify([NodePath.relative(dir, file), info.mode, info.size]));
      if (info.isDirectory()) visit(file, depth + 1);
      else digest.update(NodeFS.readFileSync(file));
    }
  }
  visit(dir, 0);
  const file = NodePath.join(dir, "SKILL.md");
  if (!stat(file)?.isFile()) throw new PacHttpError(400, "invalid_argument", "Missing SKILL.md.");
  const meta = frontMatter(NodeFS.readFileSync(file, "utf8"));
  if (meta.name !== name || !meta.description)
    throw new PacHttpError(
      400,
      "invalid_argument",
      "SKILL.md needs a matching name and a description.",
    );
  return { revision: digest.digest("hex"), entries: count };
}

export class SkillRegistry {
  readonly shared: string;
  readonly roots: ReturnType<typeof skillRoots>;
  readonly options: HarnessScanOptions;
  constructor(opts: HarnessScanOptions) {
    this.options = opts;
    this.shared = NodePath.join(opts.home, ".pac", "skills", "shared");
    this.roots = skillRoots(opts);
  }

  // Do not create configuration homes for clients that have never run.
  private available(root: string) {
    return (
      NodePath.isAbsolute(root) &&
      (NodePath.basename(NodePath.dirname(root)) === ".agents" ||
        stat(NodePath.dirname(root))?.isDirectory()) &&
      !stat(root)?.isSymbolicLink()
    );
  }

  /** Watch known stores. Newly installed Agents and replaced roots are picked up on the next sweep. */
  watch(service: SkillService, warn: () => void) {
    const watchers = new Map<string, NodeFS.FSWatcher>();
    let pending: NodeJS.Timeout | undefined;
    let running = false;
    let closed = false;
    const refresh = async () => {
      if (closed || running) return;
      running = true;
      try {
        NodeFS.mkdirSync(this.shared, { recursive: true });
        for (const root of [this.shared, ...this.roots.map(([dir]) => dir)]) {
          if (watchers.has(root)) continue;
          try {
            if (!stat(root)?.isDirectory()) continue;
            const watcher = NodeFS.watch(root, { persistent: false }, () => {
              if (closed) return;
              service.invalidateCatalog();
              if (pending) clearTimeout(pending);
              pending = setTimeout(() => void refresh(), 500);
              pending.unref();
            });
            watcher.on("error", () => watcher.close());
            watcher.on("close", () => watchers.delete(root));
            watchers.set(root, watcher);
          } catch {
            /* Polling remains available on filesystems without native watches. */
          }
        }
        await this.sync(service);
      } catch {
        if (!closed) warn();
      } finally {
        running = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    timer.unref();
    return () => {
      closed = true;
      clearInterval(timer);
      if (pending) clearTimeout(pending);
      for (const watcher of watchers.values()) watcher.close();
    };
  }

  /** Only exact links to our shared directory may be removed. Never replace another installation. */
  reconcile(skills: readonly SkillInfo[], apply: boolean) {
    const disabled = new Set(skills.filter((s) => s.shared && !s.enabled).map((s) => s.name));
    const names = new Set(
      skills
        .filter((s) => s.enabled && s.shared && !s.builtin && !disabled.has(s.name))
        .map((s) => s.name),
    );
    const linked: string[] = [];
    const conflicts: string[] = [];
    for (const name of disabled)
      if (SKILL_NAME.test(name) && stat(NodePath.join(this.shared, name)))
        conflicts.push("disabled:" + name);
    const unavailable: string[] = [];
    const rootIssues: Record<string, string> = {};
    const missing: string[] = [];
    for (const [root, { source }] of this.roots) {
      try {
        if (stat(root)?.isSymbolicLink()) {
          if (!NodeFS.existsSync(root)) {
            rootIssues[source] = "unresolved-link";
            unavailable.push(source);
          } else if (NodeFS.realpathSync.native(root) === NodeFS.realpathSync.native(this.shared)) {
            for (const name of names) linked.push(source + ":" + name);
          } else {
            rootIssues[source] = "external-link";
            unavailable.push(source);
          }
          continue;
        }
        if (!this.available(root)) continue;
        if (apply && names.size) NodeFS.mkdirSync(root, { recursive: true });
        if (stat(root)) {
          for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
            if (!entry.isSymbolicLink() || !SKILL_NAME.test(entry.name) || names.has(entry.name))
              continue;
            const file = NodePath.join(root, entry.name);
            const target = NodePath.join(this.shared, entry.name);
            if (apply && (disabled.has(entry.name) || !stat(target)) && pointsAt(file, target))
              NodeFS.unlinkSync(file);
          }
        }
        for (const name of names) {
          if (!SKILL_NAME.test(name)) continue;
          const target = NodePath.join(this.shared, name);
          if (!stat(target)?.isDirectory() || !stat(NodePath.join(target, "SKILL.md"))?.isFile())
            continue;
          const file = NodePath.join(root, name);
          const key = source + ":" + name;
          if (!stat(file) && apply) {
            try {
              NodeFS.symlinkSync(target, file, "dir");
            } catch {
              if (!stat(file)) {
                missing.push(key);
                continue;
              }
            }
          }
          if (!stat(file)) missing.push(key);
          else if (
            pointsAt(file, target) ||
            (NodeFS.existsSync(file) &&
              NodeFS.realpathSync.native(file) === NodeFS.realpathSync.native(target))
          )
            linked.push(key);
          else conflicts.push(key);
        }
      } catch {
        rootIssues[source] = "unreadable";
        unavailable.push(source);
      }
    }
    return { linked, missing, conflicts, unavailable, rootIssues };
  }

  async execute(service: SkillService, args: Record<string, unknown>) {
    if (!args || typeof args !== "object")
      throw new PacHttpError(400, "invalid_argument", "Missing skill operation.");
    switch (args.action) {
      case "doctor": {
        const report = await this.sync(service, false);
        const native = await scanHarnessSkills(this.options);
        return {
          ...report,
          local: native.skills.flatMap((skill) =>
            skill.origins
              .filter((origin) => origin.scope === "user" && !origin.disabled && !origin.project)
              .map((origin) => ({ name: skill.name, source: origin.source, file: origin.file })),
          ),
        };
      }
      case "sync":
        return this.sync(service);
      case "review":
      case "publish":
        if (
          typeof args.source === "string" &&
          typeof args.name === "string" &&
          typeof args.file === "string"
        ) {
          if (args.action === "review") return this.review(args.source, args.name, args.file);
          if (typeof args.revision === "string")
            return this.publish(service, args.source, args.name, args.file, args.revision);
        }
        break;
      case "create": {
        if (typeof args.content !== "string") break;
        const meta = frontMatter(args.content);
        if (
          !meta.description ||
          !meta.name ||
          !SKILL_NAME.test(meta.name) ||
          service
            .builtinSkillFiles()
            .some((file) => NodePath.basename(NodePath.dirname(file)) === meta.name)
        )
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Provide a new skill name and description.",
          );
        // A create request authorizes only the submitted bytes. Never infer consent
        // from a name, a folder event or metadata supplied by an extension.
        if (typeof args.file === "string") {
          const match = this.roots.find(([root]) => NodePath.join(root, meta.name!) === args.file);
          if (match) {
            const source = match[1].source;
            const reviewed = this.review(source, meta.name, args.file);
            if (
              reviewed.entries !== 1 ||
              NodeFS.readFileSync(NodePath.join(args.file, "SKILL.md"), "utf8") !== args.content
            )
              throw new PacHttpError(
                409,
                "skill_changed",
                "Review the entire local bundle before publishing.",
              );
            return this.publish(service, source, meta.name, args.file, reviewed.revision);
          }
        }
        const skill = await service.importSkill(
          { content: args.content, shared: true },
          { createOnly: true },
        );
        return { name: skill.name, ...(await this.sync(service)) };
      }
    }
    throw new PacHttpError(400, "invalid_argument", "Invalid skill operation.");
  }

  tools(service: () => SkillService): PacTool[] {
    return (
      [
        [
          "create",
          "Create an AIOS skill from SKILL.md with name and description. Include file (exact native folder) to adopt a matching single-file skill. For bundles use review and publish.",
          ["content"],
        ],
        [
          "review",
          "Review the exact source, name and file from pac_skills_doctor before sharing. Returns a revision bound to the full folder.",
          ["name", "source", "file"],
        ],
        [
          "publish",
          "Move a reviewed local skill folder into AIOS for every Agent and Bot on this computer. Use only for a user-approved skill without private data.",
          ["name", "source", "file", "revision"],
        ],
        [
          "sync",
          "Repair missing native links for shared AIOS skills. Never overwrites other installations.",
          [],
        ],
        [
          "doctor",
          "List native user skills to review for sharing, AIOS links, missing links and conflicts. Does not change files.",
          [],
        ],
      ] as const
    ).map(([action, description, fields]): PacTool => ({
      name: "pac_skills_" + action,
      description,
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(
          [...fields, ...(action === "create" ? ["file"] : [])].map((field) => [
            field,
            { type: "string" },
          ]),
        ),
        required: [...fields],
        additionalProperties: false,
      },
      readOnly: action === "doctor" || action === "review",
      ...(action === "doctor" || action === "review" ? {} : { approval: "always" }),
      handler: async (args, caller) => {
        if (caller.kind === "bot" || caller.botId || caller.homeBotId)
          throw new PacHttpError(403, "forbidden", "Bots cannot administer shared skills.");
        return this.execute(service(), { ...args, action });
      },
    }));
  }

  async sync(service: SkillService, apply = true) {
    const skills = await service.list();
    return this.reconcile(skills, apply);
  }

  private review(source: string, name: string, file: string) {
    const root = this.roots.find(([, origin]) => origin.source === source)?.[0];
    if (!root || !this.available(root) || !SKILL_NAME.test(name))
      throw new PacHttpError(400, "invalid_argument", "Unknown skill or source.");
    const original = NodePath.join(root, name);
    if (file !== original || !stat(original)?.isDirectory())
      throw new PacHttpError(
        409,
        "skill_changed",
        "Select a real local directory whose name matches SKILL.md.",
      );
    return { source, name, file, ...checkBundle(original, name) };
  }

  private async publish(
    service: SkillService,
    source: string,
    name: string,
    original: string,
    revision: string,
  ) {
    if (!SKILL_NAME.test(name))
      throw new PacHttpError(400, "invalid_argument", "Invalid skill name.");
    const target = NodePath.join(this.shared, name);
    const reserved =
      (await service.list()).some((s) => s.name === name && s.shared) ||
      service
        .builtinSkillFiles()
        .some((file) => NodePath.basename(NodePath.dirname(file)) === name);
    if (reserved || stat(target))
      throw new PacHttpError(409, "skill_exists", "Skill already installed.");
    if (this.review(source, name, original).revision !== revision)
      throw new PacHttpError(
        409,
        "skill_changed",
        "The folder changed. Review the new content before publishing.",
      );
    NodeFS.mkdirSync(this.shared, { recursive: true });
    if (!stat(this.shared)?.isDirectory())
      throw new PacHttpError(409, "invalid_argument", "Invalid shared directory.");
    NodeFS.renameSync(original, target);
    try {
      NodeFS.symlinkSync(target, original, "dir");
    } catch (error) {
      if (!stat(original)) NodeFS.renameSync(target, original);
      throw error;
    }
    service.invalidateCatalog();
    return { name, ...(await this.sync(service)) };
  }
}
