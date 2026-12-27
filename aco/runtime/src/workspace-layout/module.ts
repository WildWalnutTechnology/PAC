// oxlint-disable effecttsgo/node-builtin-import -- Keeps one small JSON file with node:fs outside Effect.
/** 工作区布局: each account's arrangement of this computer's workspaces, shared by its devices. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  WORKSPACE_LAYOUT,
  type WorkspaceLayout,
  type WorkspaceLayoutState,
  type WorkspaceTreeLayout,
} from "@t3tools/pac-contracts";

import { json, type PacModule } from "../module.ts";
import { isRecord, PacHttpError, readJson } from "../util.ts";

export const WORKSPACE_LAYOUT_FILE = "workspace-layout.json";
const MAX_LAYOUT_CHARS = 2_000_000;

const invalid = (message: string) => new PacHttpError(400, "invalid_request", message);

function strings(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw invalid(`${name} must be a list of strings.`);
  return value as string[];
}

function record<T>(value: unknown, name: string, read: (item: unknown) => T): Record<string, T> {
  if (!isRecord(value)) throw invalid(`${name} must be an object.`);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, read(item)]));
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw invalid(`${name} must be a string.`);
  return value;
}

export function parseWorkspaceLayout(value: unknown): WorkspaceLayout {
  if (!isRecord(value)) throw invalid("layout must be an object.");
  if (!Array.isArray(value.categories)) throw invalid("categories must be a list.");
  return {
    order: strings(value.order, "order"),
    categories: value.categories.map((item: unknown) => {
      if (!isRecord(item)) throw invalid("A category must be an object.");
      return {
        id: text(item.id, "category.id"),
        name: text(item.name, "category.name"),
        keys: strings(item.keys, "category.keys"),
      };
    }),
    assignments: record(value.assignments, "assignments", (item) => text(item, "assignment")),
    trees: record(value.trees, "trees", (item): WorkspaceTreeLayout => {
      if (!isRecord(item)) throw invalid("A tree must be an object.");
      return {
        order: strings(item.order, "tree.order"),
        parents: record(item.parents, "tree.parents", (id) => text(id, "parent")),
        owners: record(item.owners, "tree.owners", (id) => text(id, "owner")),
      };
    }),
  };
}

const EMPTY: WorkspaceLayoutState = { revision: null, layout: null };

/** Reads and writes are synchronous, so a revision check and its write cannot interleave. */
export class WorkspaceLayoutStore {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = NodePath.join(dataDir, WORKSPACE_LAYOUT_FILE);
  }

  private load(): Map<string, WorkspaceLayoutState> {
    let raw: string;
    try {
      raw = NodeFS.readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw error;
    }
    // A damaged file fails the request. Answering "empty" would let a device overwrite it.
    return new Map(Object.entries(JSON.parse(raw) as Record<string, WorkspaceLayoutState>));
  }

  read(user: string): WorkspaceLayoutState {
    return this.load().get(user) ?? EMPTY;
  }

  write(
    user: string,
    baseRevision: string | null,
    layout: WorkspaceLayout,
  ): { stale: boolean; state: WorkspaceLayoutState } {
    const all = this.load();
    const current = all.get(user) ?? EMPTY;
    if (current.revision !== baseRevision) return { stale: true, state: current };
    const state = { revision: NodeCrypto.randomUUID(), layout };
    all.set(user, state);
    NodeFS.mkdirSync(NodePath.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, JSON.stringify(Object.fromEntries(all)), { mode: 0o600 });
    NodeFS.renameSync(temporary, this.file);
    return { stale: false, state };
  }
}

function userOf(url: URL): string {
  const user = url.searchParams.get("user");
  if (!user || user.length > 320) throw invalid("user is required.");
  return user;
}

export function createWorkspaceLayoutModule(): PacModule {
  let store: WorkspaceLayoutStore | undefined;
  const requireStore = () => {
    if (!store) throw new PacHttpError(503, "not_ready", "Workspace layout is not running.");
    return store;
  };
  return {
    name: "workspace-layout",
    async start(ctx) {
      store = new WorkspaceLayoutStore(ctx.dataDir);
    },
    async stop() {
      store = undefined;
    },
    routes: () => [
      {
        method: "GET",
        path: WORKSPACE_LAYOUT.layout,
        handle: async (_request, { url }) => json(requireStore().read(userOf(url))),
      },
      {
        method: "PUT",
        path: WORKSPACE_LAYOUT.layout,
        handle: async (request, { url }) => {
          const user = userOf(url);
          const body = await readJson(request);
          if (!isRecord(body)) throw invalid("Body must be an object.");
          const base = body.baseRevision === null ? null : text(body.baseRevision, "baseRevision");
          const layout = parseWorkspaceLayout(body.layout);
          if (JSON.stringify(layout).length > MAX_LAYOUT_CHARS)
            throw new PacHttpError(413, "too_large", "The layout is too large.");
          const { stale, state } = requireStore().write(user, base, layout);
          if (stale)
            throw new PacHttpError(409, "stale_layout", "Another device changed the layout.");
          return json(state);
        },
      },
    ],
  };
}

export const workspaceLayoutModule = createWorkspaceLayoutModule();
