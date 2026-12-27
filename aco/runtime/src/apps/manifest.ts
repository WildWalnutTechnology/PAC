// oxlint-disable effecttsgo/node-builtin-import -- App manifests are read from disk.
/**
 * 06 · 6.6 应用清单: parse (JSON or YAML) and validate an AppManifest, plus
 * the names derived from an app id (slug, container, network, tool prefix).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  APP_KINDS,
  appTitleAliases,
  type AppManifest,
  type CustomAppInstallInput,
} from "@t3tools/pac-contracts";
import { parse as parseYaml } from "yaml";

import { isRecord, parseDurationMs, sha256 } from "../util.ts";

export type ManifestResult = { ok: true; manifest: AppManifest } | { ok: false; errors: string[] };

const ID = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const APPROVALS = new Set(["never", "by-policy", "always"]);
const ACTION_TOKEN = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/;
const VERSION_MODES = new Set(["none", "optional", "required", "agent-required"]);
const ACTION_KEYS = new Set([
  "object",
  "version",
  "versionFields",
  "preview",
  "receipt",
  "undo",
  "userOnly",
]);
const actionTokens = (list: unknown) =>
  Array.isArray(list) &&
  list.length <= 32 &&
  list.every((key) => typeof key === "string" && ACTION_TOKEN.test(key)) &&
  new Set(list).size === list.length;

function validAction(
  name: string,
  action: unknown,
  permissions: Record<string, unknown>,
  mcp: unknown,
) {
  if (!isRecord(action) || !isRecord(mcp)) return false;
  const declared = (tool: string) =>
    Object.hasOwn(permissions, tool) &&
    (mcp.tools === undefined || (Array.isArray(mcp.tools) && mcp.tools.includes(tool)));
  const references = (tool: unknown, effect: "read" | "write") => {
    if (tool === false) return true;
    if (typeof tool !== "string" || !ACTION_TOKEN.test(tool) || !declared(tool)) return false;
    const target = permissions[tool];
    return isRecord(target) && target.effect === effect;
  };
  return (
    declared(name) &&
    Object.keys(action).every((key) => ACTION_KEYS.has(key)) &&
    typeof action.object === "string" &&
    ACTION_TOKEN.test(action.object) &&
    typeof action.version === "string" &&
    VERSION_MODES.has(action.version) &&
    (action.version === "none"
      ? action.versionFields === undefined
      : Array.isArray(action.versionFields) &&
        action.versionFields.length > 0 &&
        actionTokens(action.versionFields)) &&
    references(action.preview, "read") &&
    references(action.undo, "write") &&
    actionTokens(action.receipt) &&
    (action.userOnly === undefined || typeof action.userOnly === "boolean")
  );
}

export function validateManifest(input: unknown): ManifestResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["manifest must be an object"] };
  const id = input.id;
  if (typeof id !== "string" || !ID.test(id))
    errors.push("id must match [a-z0-9][a-z0-9._-]* (max 63)");
  const version = input.version;
  if (typeof version !== "string" || version.trim() === "")
    errors.push("version must be a non-empty string");
  if (
    input.minAcoVersion !== undefined &&
    (typeof input.minAcoVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(input.minAcoVersion))
  )
    errors.push("minAcoVersion must be an ACO version such as 0.5.18");
  if (
    input.appApi !== undefined &&
    (!Number.isInteger(input.appApi) || (input.appApi as number) < 1)
  )
    errors.push("appApi must be a positive integer");
  if (
    input.provides !== undefined &&
    (!Array.isArray(input.provides) ||
      input.provides.some(
        (item) => typeof item !== "string" || !/^[a-z][a-z0-9-]*\.v\d+$/.test(item),
      ))
  )
    errors.push('provides must be a list of capabilities such as "agenda.v1"');
  if (
    input.opens !== undefined &&
    (!Array.isArray(input.opens) ||
      input.opens.some((item) => typeof item !== "string" || !/^\.[a-z0-9]{1,15}$/.test(item)))
  )
    errors.push('opens must be a list of lowercase file extensions such as ".xlsx"');

  if (input.ui !== undefined) {
    if (!isRecord(input.ui)) errors.push("ui must be an object");
    else {
      if (typeof input.ui.title !== "string" || input.ui.title.trim() === "")
        errors.push("ui.title is required");
      if (input.ui.icon !== undefined && typeof input.ui.icon !== "string")
        errors.push("ui.icon must be a string");
      if (
        input.ui.entry !== undefined &&
        (typeof input.ui.entry !== "string" || !input.ui.entry.startsWith("/"))
      ) {
        errors.push("ui.entry must be a path starting with /");
      }
      if (input.ui.singleWindow !== undefined && typeof input.ui.singleWindow !== "boolean")
        errors.push("ui.singleWindow must be true or false");
      if (input.ui.guests !== undefined && typeof input.ui.guests !== "boolean")
        errors.push("ui.guests must be true or false");
      if (
        input.ui.aliases !== undefined &&
        (!Array.isArray(input.ui.aliases) ||
          input.ui.aliases.some((item) => typeof item !== "string" || item.trim() === ""))
      ) {
        errors.push("ui.aliases must be a list of non-empty strings");
      }
    }
  }

  const kind = input.kind;
  if (kind !== undefined && !(APP_KINDS as readonly unknown[]).includes(kind))
    errors.push(`kind must be one of ${APP_KINDS.join(", ")}`);
  const isLink = kind === "link";
  if (isLink) {
    if (!isRecord(input.link) || typeof input.link.url !== "string" || !isHttpsUrl(input.link.url))
      errors.push("link.url must be an https address for a link app");
    if (input.runtime !== undefined) errors.push("a link app has no runtime");
    if (input.mcp !== undefined) errors.push("a link app has no mcp endpoint");
    if (!isRecord(input.ui)) errors.push("a link app needs ui.title");
  } else if (input.link !== undefined) {
    errors.push("link is only for kind link");
  }

  const runtime = input.runtime;
  if (isLink) {
    // nothing runs on the computer
  } else if (!isRecord(runtime)) errors.push("runtime is required");
  else {
    const hasImage = typeof runtime.image === "string" && runtime.image.trim() !== "";
    const hasCompose = typeof runtime.compose === "string" && runtime.compose.trim() !== "";
    const hasRunner = runtime.runner !== undefined;
    if (!hasImage && !hasCompose && !hasRunner)
      errors.push("runtime.image, runtime.compose, or runtime.runner is required");
    if (runtime.image !== undefined && !hasImage)
      errors.push("runtime.image must be a non-empty string");
    if (hasImage && /\s/.test(runtime.image as string))
      errors.push("runtime.image must not contain spaces");
    if (hasRunner) {
      if (runtime.runner !== "node") errors.push('runtime.runner must be "node"');
      if (hasCompose) errors.push("runtime.runner cannot be combined with runtime.compose");
      if (kind === "linux") errors.push("a linux app cannot use runtime.runner");
    }
    if (runtime.entry !== undefined) {
      if (typeof runtime.entry !== "string" || runtime.entry.trim() === "") {
        errors.push("runtime.entry must be a non-empty relative path");
      } else {
        const entry = runtime.entry.trim();
        if (NodePath.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) {
          errors.push("runtime.entry must be a relative path inside the app folder");
        }
      }
    }
    if (kind === "linux" && hasCompose)
      errors.push("a linux app runs one image (runtime.image), not a compose file");
    if (hasCompose) {
      const compose = runtime.compose as string;
      if (NodePath.isAbsolute(compose) || compose.split(/[\\/]/).includes("..")) {
        errors.push("runtime.compose must be a relative path inside the app folder");
      }
      if (runtime.service !== undefined && typeof runtime.service !== "string")
        errors.push("runtime.service must be a string");
    }
    if (
      !Number.isInteger(runtime.port) ||
      (runtime.port as number) < 1 ||
      (runtime.port as number) > 65535
    ) {
      errors.push("runtime.port must be an integer port");
    }
    if (
      runtime.health !== undefined &&
      (typeof runtime.health !== "string" || !runtime.health.startsWith("/"))
    ) {
      errors.push("runtime.health must be a path starting with /");
    }
    if (runtime.env !== undefined) {
      if (
        !isRecord(runtime.env) ||
        Object.values(runtime.env).some((value) => typeof value !== "string")
      ) {
        errors.push("runtime.env must map names to strings");
      } else if (Object.keys(runtime.env).some((key) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) {
        errors.push("runtime.env names must be valid environment variable names");
      }
    }
  }

  if (input.mcp !== undefined) {
    if (!isRecord(input.mcp)) errors.push("mcp must be an object");
    else {
      if (typeof input.mcp.endpoint !== "string" || !input.mcp.endpoint.startsWith("/")) {
        errors.push("mcp.endpoint must be a path starting with /");
      }
      if (
        input.mcp.tools !== undefined &&
        (!Array.isArray(input.mcp.tools) ||
          input.mcp.tools.some((tool) => typeof tool !== "string"))
      ) {
        errors.push("mcp.tools must be a list of tool names");
      }
    }
  }

  if (input.data !== undefined) {
    if (!isRecord(input.data)) errors.push("data must be an object");
    else {
      for (const key of ["volumes", "mounts"] as const) {
        const list = input.data[key];
        if (
          list !== undefined &&
          (!Array.isArray(list) || list.some((item) => typeof item !== "string"))
        ) {
          errors.push(`data.${key} must be a list of strings`);
        }
      }
      const mounts = Array.isArray(input.data.mounts) ? (input.data.mounts as string[]) : [];
      const hasCompose =
        isRecord(input.runtime) &&
        typeof input.runtime.compose === "string" &&
        input.runtime.compose.trim() !== "";
      const volumePaths = new Set(
        (Array.isArray(input.data.volumes) ? (input.data.volumes as string[]) : [])
          .map((entry) => (entry.startsWith("/") ? entry : (entry.split(":", 2)[1] ?? "")))
          .filter((path) => path !== ""),
      );
      if (mounts.length > 0 && hasCompose)
        errors.push("data.mounts is only for single-image apps (runtime.image), not compose");
      for (const mount of mounts.filter((item) => typeof item === "string")) {
        const sep = mount.indexOf(":");
        const host = sep === -1 ? mount : mount.slice(0, sep);
        const container = sep === -1 ? "" : mount.slice(sep + 1);
        if (!host.startsWith("~/") || host === "~/" || host === "~") {
          errors.push(`data.mounts "${mount}" must look like "~/<folder>:/<container path>"`);
        } else {
          const segments = host.slice(2).split("/");
          if (
            segments.some(
              (segment) => segment === "" || segment === ".." || segment.startsWith("."),
            )
          )
            errors.push(
              `data.mounts "${mount}" host path must not contain empty, "..", or hidden segments`,
            );
        }
        if (!NodePath.posix.isAbsolute(container))
          errors.push(`data.mounts "${mount}" container path must be absolute`);
        else if (container === "/")
          errors.push(`data.mounts "${mount}" container path must not be /`);
        else if (volumePaths.has(container))
          errors.push(`data.mounts "${mount}" collides with a data.volumes path`);
      }
    }
  }

  if (input.needs !== undefined) {
    if (!isRecord(input.needs)) errors.push("needs must be an object");
    else {
      const needs = input.needs;
      if (
        needs.memory_mb !== undefined &&
        (!Number.isInteger(needs.memory_mb) || (needs.memory_mb as number) < 16)
      ) {
        errors.push("needs.memory_mb must be an integer >= 16");
      }
      if (needs.network !== undefined && needs.network !== "none" && needs.network !== "egress") {
        errors.push("needs.network must be none or egress");
      }
      if (
        needs.shm_mb !== undefined &&
        (!Number.isInteger(needs.shm_mb) ||
          (needs.shm_mb as number) < 64 ||
          (needs.shm_mb as number) > 8192)
      ) {
        errors.push("needs.shm_mb must be an integer between 64 and 8192");
      }
      if (
        needs.idle_stop !== undefined &&
        (typeof needs.idle_stop !== "string" || parseDurationMs(needs.idle_stop) === undefined)
      ) {
        errors.push("needs.idle_stop must be a duration like 30m");
      }
    }
  }

  if (input.permissions !== undefined) {
    if (!isRecord(input.permissions)) errors.push("permissions must be an object");
    else {
      for (const [name, permission] of Object.entries(input.permissions)) {
        if (
          !isRecord(permission) ||
          (permission.effect !== "read" && permission.effect !== "write")
        ) {
          errors.push(`permissions.${name}.effect must be read or write`);
        } else if (
          permission.approval !== undefined &&
          !APPROVALS.has(permission.approval as string)
        ) {
          errors.push(`permissions.${name}.approval must be never, by-policy or always`);
        } else if (
          permission.action !== undefined &&
          !validAction(name, permission.action, input.permissions, input.mcp)
        ) {
          errors.push(
            `permissions.${name}.action must describe the object, versions, receipt and declared preview/undo tools`,
          );
        }
      }
    }
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, manifest: input as unknown as AppManifest };
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** The app ↔ ACO contract version a manifest needs (absent = 1). */
export const appApiOf = (manifest: Pick<AppManifest, "appApi">): number => manifest.appApi ?? 1;

/**
 * Apps installed before their manifests declared `provides` / `opens`. The stored manifest of an
 * installation is the one it was installed from, so these stay until those versions are gone.
 */
const LEGACY_DECLARATIONS: Record<string, Pick<AppManifest, "provides" | "opens">> = {
  "pac.calendar": { provides: ["agenda.v1"] },
  "pac.sheets": { opens: [".xls", ".xlsx", ".csv", ".tsv", ".ods", ".numbers"] },
  "pac.docs": { opens: [".doc", ".docx", ".md", ".markdown", ".txt", ".rtf", ".odt"] },
  "pac.paper": { opens: [".fig", ".sketch", ".paper", ".pen"] },
};

export function appProvides(manifest: Pick<AppManifest, "id" | "provides">): string[] {
  return manifest.provides ?? LEGACY_DECLARATIONS[manifest.id]?.provides ?? [];
}

export function appOpens(manifest: Pick<AppManifest, "id" | "opens">): string[] {
  return manifest.opens ?? LEGACY_DECLARATIONS[manifest.id]?.opens ?? [];
}

const LEGACY_ALIASES: Record<string, readonly string[]> = {
  "pac.paper": ["设计", "画布", "原型", "UI设计", "海报", "页面设计"],
  "pac.board": ["流程图", "架构图", "思维导图", "草图", "Excalidraw"],
  "pac.docs": ["文章", "报告", "Markdown", "富文本"],
  "pac.sheets": ["电子表格", "Excel", "数据表", "统计表"],
  "pac.slides": ["Deck"],
  "custom.pac-slides": ["Deck"],
  "pac.calendar": ["PAC Calendar", "日历", "日程", "会议"],
};

export function appAliases(manifest: Pick<AppManifest, "id" | "ui">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [
    ...(manifest.ui?.aliases ?? []),
    ...appTitleAliases(manifest.id),
    ...(LEGACY_ALIASES[manifest.id] ?? []),
  ]) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    out.push(trimmed);
  }
  return out;
}

/** The container part of a manifest; a "link" app has none. */
export function requireRuntime(manifest: AppManifest): NonNullable<AppManifest["runtime"]> {
  if (!manifest.runtime) throw new Error(`${manifest.id} is a link app and has no container.`);
  return manifest.runtime;
}

/** Parses manifest text: JSON when it looks like JSON, YAML otherwise. */
export function parseManifestText(text: string, fileName = "manifest"): ManifestResult {
  let value: unknown;
  try {
    value =
      /\.json$/i.test(fileName) || text.trimStart().startsWith("{")
        ? JSON.parse(text)
        : parseYaml(text);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `cannot parse ${fileName}: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  return validateManifest(value);
}

export const MANIFEST_FILE_NAMES = [
  "pac-app.json",
  "pac-app.yaml",
  "pac-app.yml",
  "manifest.yaml",
  "manifest.yml",
  "manifest.json",
];

export function readManifestDir(
  directory: string,
): (ManifestResult & { file?: string }) | undefined {
  for (const name of MANIFEST_FILE_NAMES) {
    const file = NodePath.join(directory, name);
    let text: string;
    try {
      text = NodeFS.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    return { ...parseManifestText(text, name), file };
  }
  return undefined;
}

/** "pac.sheets" -> "pac-sheets"; used for hostnames, containers, networks, volumes. */
export function appSlug(id: string): string {
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  return slug || "app";
}

export function customAppIds(name: string) {
  // Older installs used only the ASCII part of the title, or "app" if it was empty.
  const legacy = `custom.${appSlug(name)}`;
  const normalized = name.normalize("NFC");
  // Leave room for "custom-" and the digest inside the 50-character Docker slug.
  const stem = appSlug(normalized).slice(0, 26).replace(/-+$/, "");
  const distinct = `custom.${stem}-${sha256(normalized).slice(0, 16)}`;
  const preferred =
    legacy.length <= 50 && /^[\x20-\x7e]+$/.test(name) && /[a-z0-9]/i.test(name)
      ? legacy
      : distinct;
  return { legacy, distinct, preferred };
}

export const containerName = (slug: string) => `pac-app-${slug}`;
export const dataVolumeName = (slug: string) => `pac-app-${slug}-data`;
export const networkName = (slug: string) => `pac-app-${slug}`;

/** Tool prefix: "pac.sheets" -> "sheets", "custom.my-db" -> "my_db". */
export function toolPrefix(id: string): string {
  const withoutPac = id.replace(/^pac\./, "").replace(/^custom\./, "");
  return (
    withoutPac
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "app"
  );
}

/** PAC tool name for an app's MCP tool: pac_<app>_<tool>. */
export const appToolName = (appId: string, tool: string) =>
  `pac_${toolPrefix(appId)}_${tool
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")}`;

/** Minimal (or MCP-enabled) manifest for a custom service: {name, image|compose, port, ...}. */
export function customManifest(input: CustomAppInstallInput): AppManifest {
  const id = customAppIds(input.name).preferred;
  return {
    id,
    version: "custom",
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ui: {
      title: input.name,
      entry: "/",
      ...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
      ...(input.aliases && input.aliases.length > 0 ? { aliases: input.aliases } : {}),
      ...(input.singleWindow === true ? { singleWindow: true } : {}),
    },
    runtime: {
      ...(input.image ? { image: input.image } : {}),
      ...(input.compose
        ? { compose: input.compose, ...(input.service ? { service: input.service } : {}) }
        : {}),
      port: input.port,
      ...(input.health?.trim() ? { health: input.health.trim() } : {}),
      ...(input.env ? { env: input.env } : {}),
    },
    ...(input.mcp ? { mcp: input.mcp } : {}),
    ...(input.volumes && input.volumes.length > 0 ? { data: { volumes: input.volumes } } : {}),
    needs: {
      ...(input.memoryMb ? { memory_mb: input.memoryMb } : { memory_mb: 1024 }),
      network: input.network ?? "egress",
    },
  };
}
