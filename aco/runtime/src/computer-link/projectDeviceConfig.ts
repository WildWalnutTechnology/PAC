// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- plain TypeScript config store outside the Effect runtime.
/**
 * Project-level multi-device workspace & build topology store.
 * Persists PacProjectDeviceConfig under `${dataDir}/computer-link-project-configs.json`
 * and automatically synthesizes a `device-primary` config for legacy `.pac-link.json` folders.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  PacLinkedDevice,
  PacProjectDeviceConfig,
  PacProjectDeviceConfigInput,
  PacProjectDeviceTarget,
} from "@t3tools/pac-contracts";

import { DEVICE_MARKER, PROJECT_MARKER } from "./render.ts";

interface StoreFile {
  version: 1;
  configs: Record<string, PacProjectDeviceConfig>;
}

const STORE_FILENAME = "computer-link-project-configs.json";

export class ProjectDeviceConfigStore {
  private readonly filePath: string;
  private configs = new Map<string, PacProjectDeviceConfig>();

  constructor(dataDir: string) {
    this.filePath = NodePath.join(dataDir, STORE_FILENAME);
    this.load();
  }

  private load(): void {
    try {
      const raw = NodeFS.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreFile>;
      if (parsed && typeof parsed.configs === "object" && parsed.configs !== null) {
        for (const [id, cfg] of Object.entries(parsed.configs)) {
          if (cfg && typeof cfg.projectId === "string" && Array.isArray(cfg.targets)) {
            this.configs.set(id, cfg);
          }
        }
      }
    } catch {
      // Missing or unreadable file on first start is normal.
    }
  }

  private save(): void {
    const dir = NodePath.dirname(this.filePath);
    NodeFS.mkdirSync(dir, { recursive: true });
    const payload: StoreFile = {
      version: 1,
      configs: Object.fromEntries(this.configs.entries()),
    };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    NodeFS.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    NodeFS.renameSync(tmp, this.filePath);
  }

  list(): PacProjectDeviceConfig[] {
    return Array.from(this.configs.values());
  }

  get(projectId: string): PacProjectDeviceConfig | null {
    return this.configs.get(projectId) ?? null;
  }

  findByWorkspaceRoot(workspaceRoot: string): PacProjectDeviceConfig | null {
    const norm = NodePath.resolve(workspaceRoot);
    for (const cfg of this.configs.values()) {
      if (cfg.workspaceRoot && NodePath.resolve(cfg.workspaceRoot) === norm) {
        return cfg;
      }
    }
    return null;
  }

  upsert(projectId: string, input: PacProjectDeviceConfigInput): PacProjectDeviceConfig {
    // Older device settings panels only edit build targets. An explicit [] unlinks all sources.
    const sources = input.sources ?? this.get(projectId)?.sources;
    const next: PacProjectDeviceConfig = {
      ...input,
      ...(sources && { sources }),
      projectId,
      targets: input.targets.map((t) => ({
        ...t,
        id: t.id.trim() || t.deviceSlug,
        deviceSlug: t.deviceSlug.trim(),
        roles: t.roles.length > 0 ? Array.from(new Set(t.roles)) : ["build"],
      })),
      updatedAt: new Date().toISOString(),
    };
    this.configs.set(projectId, next);
    this.save();
    return next;
  }

  remove(projectId: string): boolean {
    const deleted = this.configs.delete(projectId);
    if (deleted) this.save();
    return deleted;
  }

  /** Resolve topology: explicit projectId config, then workspaceRoot config, then legacy link inference. */
  resolveForProject(
    projectId: string | undefined,
    workspaceRoot: string | undefined,
    knownDevices: readonly PacLinkedDevice[],
  ): PacProjectDeviceConfig | null {
    if (projectId) {
      const exact = this.get(projectId);
      if (exact) return exact;
    }
    if (workspaceRoot) {
      const byRoot = this.findByWorkspaceRoot(workspaceRoot);
      if (byRoot) return byRoot;

      const inferred = inferLegacyLinkedProjectConfig(
        projectId ?? workspaceRoot,
        workspaceRoot,
        knownDevices,
      );
      if (inferred) return inferred;
    }
    return null;
  }
}

/** Detect a legacy `~/computers/<slug>/<project>` link folder and synthesize a `device-primary` config. */
export function inferLegacyLinkedProjectConfig(
  projectId: string,
  workspaceRoot: string,
  knownDevices: readonly PacLinkedDevice[],
): PacProjectDeviceConfig | null {
  try {
    const linkPath = NodePath.join(workspaceRoot, PROJECT_MARKER);
    const devPath = NodePath.join(NodePath.dirname(workspaceRoot), DEVICE_MARKER);
    if (!NodeFS.existsSync(linkPath) || !NodeFS.existsSync(devPath)) return null;
    const linkJson = JSON.parse(NodeFS.readFileSync(linkPath, "utf8")) as { remotePath?: string };
    const devJson = JSON.parse(NodeFS.readFileSync(devPath, "utf8")) as {
      slug?: string;
      id?: string;
    };
    if (!linkJson.remotePath || !devJson.slug) return null;

    const matched = knownDevices.find((d) => d.slug === devJson.slug);
    const primaryTarget: PacProjectDeviceTarget = {
      id: devJson.slug,
      deviceSlug: devJson.slug,
      os: matched?.os ?? "darwin",
      roles: ["workspace", "build", "test"],
      remoteRoot: linkJson.remotePath,
    };
    return {
      projectId,
      workspaceRoot,
      workspaceMode: "device-primary",
      primaryTargetId: primaryTarget.id,
      defaultBuildTargetId: primaryTarget.id,
      targets: [primaryTarget],
    };
  } catch {
    return null;
  }
}
