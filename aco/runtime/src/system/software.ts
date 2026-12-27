// oxlint-disable effecttsgo/node-builtin-import -- The image's native desktop software manager runs outside Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

import type {
  PacSoftwareApp,
  PacSoftwareOperation,
  PacSoftwareReport,
  PacSoftwareRequest,
} from "@t3tools/pac-contracts";

import { dispatchPaused, trackDispatch } from "../maintenance/dispatch.ts";
import { hostPlatform, isRecord, PacHttpError, randomId } from "../util.ts";

const MANAGER = "/opt/pac/desktop-apps/manager.py";
const SHORTCUTS = "/usr/local/bin/pac-software";
const SUDO = "/usr/bin/sudo";
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9]{1,64}$/.test(value);

type SoftwareCommand = (
  command: string,
  args: string[],
  onPhase?: (phase: "downloading" | "installing") => void,
) => Promise<string | null>;

// Only the change itself runs under sudo, with the exact argv allowed by 83-pac-desktop-apps.
const run: SoftwareCommand = async (command, args, onPhase) => {
  if (hostPlatform() !== "linux") return null;
  let user: NodeOS.UserInfo<string>;
  try {
    user = NodeOS.userInfo();
  } catch {
    // A systemd DynamicUser can have no passwd entry on a minimal host.
    // Without a verified pac account the image's package manager is unavailable.
    return null;
  }
  if (user.uid === 0 || user.username !== "pac") return null;
  const env = { HOME: user.homedir, LC_ALL: "C.UTF-8", PATH: "/usr/local/bin:/usr/bin:/bin" };
  if (command !== SUDO) {
    return new Promise((resolve, reject) => {
      NodeChildProcess.execFile(
        command,
        args,
        { env, timeout: 35_000, maxBuffer: 128 * 1024 },
        (error, stdout) => {
          if (error?.code === "ENOENT") resolve(null);
          else if (error) reject(error);
          else resolve(stdout);
        },
      );
    });
  }

  return new Promise((resolve, reject) => {
    // APT and the portable manager own their timeouts. Never truncate a long install at a log limit.
    const child = NodeChildProcess.spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (!onPhase) return;
      for (const line of chunk.toString().split("\n")) {
        if (/^(Downloading |Get:\d+ )/.test(line)) onPhase("downloading");
        if (/^(Verified |Unpacking |Setting up )/.test(line)) onPhase("installing");
      }
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve("") : reject(new Error("Software change failed.")),
    );
  });
};

function parseCatalog(raw: string): PacSoftwareApp[] {
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows) || !rows.length) throw new Error("Missing software catalog.");
  const seen = new Set<string>();
  return rows.map((row: unknown) => {
    if (
      !isRecord(row) ||
      !validId(row.id) ||
      seen.has(row.id) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      typeof row.required !== "boolean" ||
      typeof row.installed !== "boolean" ||
      typeof row.bytes !== "number" ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0
    )
      throw new Error("Invalid software catalog.");
    seen.add(row.id);
    const { id, name, installed, required, bytes } = row;
    return { id, name, installed, required, bytes };
  });
}

export class DesktopSoftware {
  private readonly run: SoftwareCommand;
  private operation: PacSoftwareOperation | undefined;
  private before: PacSoftwareApp[] = [];
  private work: Promise<void> | undefined;
  private closing = false;

  constructor(command: SoftwareCommand = run) {
    this.run = command;
  }

  get busy() {
    return this.work !== undefined;
  }

  private async catalog() {
    try {
      const output = await this.run(MANAGER, ["list"]);
      return output === null ? null : parseCatalog(output);
    } catch {
      throw new PacHttpError(503, "software_catalog_failed", "Could not read desktop software.");
    }
  }

  async report(): Promise<PacSoftwareReport> {
    const operation = this.operation;
    // Polling during a package transaction must not query a partially changed dpkg database.
    const apps = operation?.status === "running" ? this.before : await this.catalog();
    if (!apps) return { available: false, apps: [] };
    return { available: true, apps, ...(operation && { operation }) };
  }

  async start(dataDir: string, body: unknown): Promise<PacSoftwareOperation> {
    if (
      !isRecord(body) ||
      Object.keys(body).length !== 2 ||
      !validId(body.id) ||
      (body.action !== "install" && body.action !== "remove")
    ) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Choose a desktop app and install or remove.",
      );
    }
    if (this.work || this.closing)
      throw new PacHttpError(409, "software_busy", "A software change is in progress.");

    const accepted = Promise.withResolvers<PacSoftwareOperation>();
    this.work = this.change(dataDir, { id: body.id, action: body.action }, accepted.resolve)
      .catch(accepted.reject)
      .finally(() => {
        this.work = undefined;
      });
    return accepted.promise;
  }

  private async change(
    dataDir: string,
    request: PacSoftwareRequest,
    accept: (operation: PacSoftwareOperation) => void,
  ) {
    const apps = await this.catalog();
    if (!apps)
      throw new PacHttpError(409, "software_unavailable", "Desktop software is unavailable.");
    const app = apps.find((entry) => entry.id === request.id);
    if (!app || app.required) {
      throw new PacHttpError(400, "invalid_argument", "Only optional catalog apps can be changed.");
    }
    const installing = request.action === "install";
    if (app.installed === installing) {
      throw new PacHttpError(
        409,
        "software_changed",
        "The software list changed. Refresh it first.",
      );
    }
    if (this.closing || dispatchPaused(dataDir)) {
      throw new PacHttpError(409, "update_in_progress", "ACO maintenance is in progress.");
    }
    const operation = { ...request, operationId: randomId() };
    const release = trackDispatch(dataDir, "apps");
    const progress = (phase: NonNullable<PacSoftwareOperation["phase"]>) => {
      this.operation = { ...operation, status: "running", phase };
      return this.operation;
    };
    this.before = apps;
    accept(progress(installing ? "installing" : "removing"));
    try {
      const changed = await this.run(
        SUDO,
        ["-n", MANAGER, request.action, app.id],
        installing ? progress : undefined,
      ).then(
        (result) => result !== null,
        () => false,
      );
      progress("verifying");
      const fresh = await this.catalog().catch(() => null);
      const verified = fresh?.find((entry) => entry.id === app.id)?.installed === installing;
      progress("syncing");
      const synced = await this.run(SHORTCUTS, ["--sync"]).then(
        (result) => result !== null,
        () => false,
      );
      if (!changed || !verified) {
        this.operation = {
          ...operation,
          status: "failed",
          error: changed ? "verification_failed" : "change_failed",
        };
      } else {
        this.operation = { ...operation, status: "done", ...(!synced && { error: "sync_failed" }) };
      }
    } finally {
      this.before = [];
      release();
    }
  }

  async drain() {
    this.closing = true;
    await this.work;
    this.closing = false;
  }
}
