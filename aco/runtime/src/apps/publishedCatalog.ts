// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- App distribution runs outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { AppManifest } from "@t3tools/pac-contracts";

import { isRecord, PacHttpError } from "../util.ts";
import { DEFAULT_APP_CATALOG_URL, loadCatalog, loadCollections } from "./catalog.ts";
import { parseCompose } from "./compose.ts";

const DIGEST = /^[0-9a-f]{64}$/;
const NAME = "[a-z0-9][a-z0-9._-]{0,62}";
const ENTRY = new RegExp(
  `^(?:(?:tools/|catalog/)?${NAME}/pac-app\\.(json|ya?ml)|catalog/${NAME}\\.(json|ya?ml))$`,
);
const FILE = new RegExp(
  `^(?:(?:tools/|catalog/)?${NAME}/(?:pac-(?:app|image)\\.json|pac-app\\.ya?ml|docker-compose\\.ya?ml)|catalog/${NAME}\\.(json|ya?ml))$`,
);
const LIMIT = 4 * 1024 * 1024;

export function readImageRelease(dir: string) {
  const file = NodePath.join(dir, "pac-image.json");
  if (!NodeFS.existsSync(file)) return undefined;
  const image: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  if (
    !isRecord(image) ||
    typeof image.sha256 !== "string" ||
    !DIGEST.test(image.sha256) ||
    typeof image.image !== "string" ||
    !/^[a-z0-9][^\s]*$/.test(image.image) ||
    !Array.isArray(image.ids) ||
    !image.ids.length ||
    !image.ids.every(
      (id): id is string => typeof id === "string" && /^sha256:[0-9a-f]{64}$/.test(id),
    ) ||
    typeof image.size !== "number" ||
    !Number.isSafeInteger(image.size) ||
    image.size <= 0
  ) {
    throw new Error("Invalid App Center image descriptor");
  }
  return { sha256: image.sha256, size: image.size, image: image.image, ids: image.ids };
}

/** Catalog snapshots outlive runtime upgrades. Installed Compose apps keep their exact snapshot. */
export class PublishedCatalog {
  private readonly root: string;
  private active: string | undefined;
  private nextCheck = 0;
  stale = false;
  private pending: Promise<void> | undefined;

  readonly url: string;
  private readonly get: typeof fetch;

  constructor(dataDir: string, url: string, get: typeof fetch = fetch) {
    this.url = url;
    this.get = get;
    this.root = NodePath.join(dataDir, "app-catalog");
    NodeFS.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const pointer = NodePath.join(this.root, "current");
    if (NodeFS.existsSync(pointer)) {
      const name = NodeFS.readFileSync(pointer, "utf8").trim();
      if (DIGEST.test(name) && NodeFS.existsSync(NodePath.join(this.root, name)))
        this.active = name;
    }
  }

  get dir() {
    if (!this.active)
      throw new PacHttpError(503, "catalog_unavailable", "The App Center catalog is unavailable.");
    return NodePath.join(this.root, this.active);
  }

  refresh(force = false): Promise<void> {
    if (this.pending) return this.pending;
    if (!force && this.active && Date.now() < this.nextCheck) return Promise.resolve();
    this.pending = this.download()
      .then(() => {
        this.stale = false;
        this.nextCheck = Date.now() + 60_000;
      })
      .catch((cause: unknown) => {
        this.stale = true;
        if (!this.active)
          throw new PacHttpError(
            503,
            "catalog_unavailable",
            PacHttpError.text`Could not load the App Center catalog: ${String(cause)}`,
          );
        this.nextCheck = Date.now() + 10_000;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }

  // The PAC tags on bundled third-party apps are local Docker names. Their source
  // is the verified archive, even if the installed row predates this snapshot.
  requiresArchive(source: string, image: string) {
    return (
      source === "pac" ||
      (source === "catalog" &&
        this.url === DEFAULT_APP_CATALOG_URL &&
        image.startsWith("ghcr.io/pac/"))
    );
  }

  async findImageRelease(manifest: AppManifest): Promise<ReturnType<typeof readImageRelease>> {
    const image = manifest.runtime?.image;
    if (!image) return undefined;
    await this.refresh();
    const current = this.dir;
    const snapshots = NodeFS.readdirSync(this.root, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && DIGEST.test(entry.name) && entry.name !== this.active,
      )
      .map((entry) => NodePath.join(this.root, entry.name));

    // Legacy rows can still point at a pruned bundled catalog. Keep their installed version.
    for (const dir of [current, ...snapshots]) {
      const entry: ReturnType<typeof loadCatalog>[number] | undefined = loadCatalog(dir).find(
        (candidate) =>
          this.requiresArchive(candidate.source, image) &&
          candidate.manifest.id === manifest.id &&
          candidate.manifest.version === manifest.version &&
          candidate.manifest.runtime?.image === image,
      );
      const release: ReturnType<typeof readImageRelease> = entry
        ? readImageRelease(entry.dir)
        : undefined;
      if (release?.image === image) return release;
    }
  }

  private async download() {
    const res = await this.get(this.url, {
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
    });
    if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
    if (!res.body || Number(res.headers.get("content-length")) > LIMIT)
      throw new Error("Invalid catalog size");
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMIT) {
        await reader.cancel();
        throw new Error("Catalog exceeds size limit");
      }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const hash = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    if (this.active === hash) return;
    const dir = NodePath.join(this.root, hash);
    if (!NodeFS.existsSync(dir)) {
      const catalog: unknown = JSON.parse(bytes.toString("utf8"));
      if (!isRecord(catalog) || catalog.schema !== 1 || !isRecord(catalog.files))
        throw new Error("Invalid catalog format");
      const stage = NodeFS.mkdtempSync(NodePath.join(this.root, ".new-"));
      try {
        let manifests = 0;
        for (const [name, body] of Object.entries(catalog.files)) {
          if (!FILE.test(name) || typeof body !== "string") throw new Error("Invalid catalog file");
          if (ENTRY.test(name) && name !== "catalog/collections.json") manifests++;
          const path = NodePath.join(stage, name);
          NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
          NodeFS.writeFileSync(path, body, { flag: "wx" });
        }
        const entries = loadCatalog(stage);
        if (entries.length === 0 || entries.length !== manifests)
          throw new Error("Invalid or duplicate catalog manifest");
        loadCollections(stage);
        for (const entry of entries) {
          const rt = entry.manifest.runtime;
          if (rt?.compose)
            parseCompose(NodeFS.readFileSync(NodePath.join(entry.dir, rt.compose), "utf8"));
          if (
            rt?.image &&
            this.requiresArchive(entry.source, rt.image) &&
            readImageRelease(entry.dir)?.image !== rt.image
          ) {
            throw new Error(`Missing immutable image for ${entry.manifest.id}`);
          }
        }
        NodeFS.renameSync(stage, dir);
      } finally {
        NodeFS.rmSync(stage, { recursive: true, force: true });
      }
    }
    const pointer = NodePath.join(this.root, `current-${NodeCrypto.randomUUID()}`);
    NodeFS.writeFileSync(pointer, hash);
    NodeFS.renameSync(pointer, NodePath.join(this.root, "current"));
    this.active = hash;
  }
}
