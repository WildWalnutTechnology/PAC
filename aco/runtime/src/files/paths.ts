// oxlint-disable effecttsgo/node-builtin-import -- The file service works on the real disk with node:fs.
/**
 * Home-relative paths. Every input is checked lexically (no `..` above home)
 * and again after resolving symlinks of the deepest existing ancestor.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { PacHttpError } from "../util.ts";

export const outsideHome = (input: string) =>
  new PacHttpError(
    403,
    "outside_home",
    PacHttpError.text`Path is outside the home directory: ${input}`,
  );

export interface ResolvedPath {
  /** posix, relative to home, "" for home itself */
  rel: string;
  /** absolute path on disk (not symlink-resolved) */
  abs: string;
}

export class HomePaths {
  readonly home: string;
  readonly realHome: string;

  constructor(homeDir: string) {
    this.home = NodePath.resolve(homeDir);
    this.realHome = NodeFS.realpathSync(this.home);
  }

  /** Lexical normalisation to a home-relative posix path. Throws outside_home. */
  normalize(input: string | null | undefined): string {
    const raw = (input ?? "").replaceAll("\\", "/").trim();
    if (raw.includes("\0")) throw outsideHome(raw);
    let rel: string;
    if (raw.startsWith("/")) {
      const fromHome =
        this.relativeIfInside(this.home, raw) ?? this.relativeIfInside(this.realHome, raw);
      if (fromHome === undefined) throw outsideHome(raw);
      rel = fromHome;
    } else if (raw === "~" || raw.startsWith("~/")) {
      rel = raw.slice(1).replace(/^\/+/, "");
    } else {
      rel = raw;
    }
    const normalized = NodePath.posix.normalize(rel === "" ? "." : rel);
    if (normalized === "..") throw outsideHome(raw);
    if (normalized.startsWith("../")) throw outsideHome(raw);
    if (normalized === ".") return "";
    return normalized.replace(/\/+$/, "");
  }

  private relativeIfInside(base: string, absolute: string): string | undefined {
    const relative = NodePath.relative(base, NodePath.resolve(absolute));
    if (relative === "") return "";
    if (relative.startsWith("..") || NodePath.isAbsolute(relative)) return undefined;
    return relative.split(NodePath.sep).join("/");
  }

  absolute(rel: string): string {
    return rel === "" ? this.home : NodePath.join(this.home, ...rel.split("/"));
  }

  /** Normalises and verifies that the real location stays inside home. */
  async resolve(
    input: string | null | undefined,
    check?: (path: string) => void,
  ): Promise<ResolvedPath> {
    const rel = this.normalize(input);
    const abs = this.absolute(rel);
    check?.(abs);
    await this.assertInside(abs, input ?? "", check);
    return { rel, abs };
  }

  resolveSync(input: string | null | undefined): ResolvedPath {
    const rel = this.normalize(input);
    const abs = this.absolute(rel);
    this.assertInsideSync(abs, input ?? "");
    return { rel, abs };
  }

  isInsideReal(real: string): boolean {
    return (
      real === this.realHome ||
      real.startsWith(
        this.realHome.endsWith(NodePath.sep) ? this.realHome : this.realHome + NodePath.sep,
      )
    );
  }

  private async assertInside(
    abs: string,
    input: string,
    check?: (path: string) => void,
  ): Promise<void> {
    let current = abs;
    // Walk up to the deepest existing ancestor, then compare its real path.
    for (;;) {
      try {
        const real = await NodeFS.promises.realpath(current);
        if (!this.isInsideReal(real)) throw outsideHome(input);
        // A restore can recreate a missing file under an existing symlink.
        check?.(NodePath.resolve(real, NodePath.relative(current, abs)));
        return;
      } catch (error) {
        if (error instanceof PacHttpError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
        // A dangling symlink: its target is what counts.
        try {
          const link = await NodeFS.promises.readlink(current);
          if (check) throw new PacHttpError(403, "forbidden", "Cannot verify a dangling symlink.");
          const target = NodePath.resolve(NodePath.dirname(current), link);
          if (!this.isInsideReal(target) && !this.isInsideLexical(target)) throw outsideHome(input);
        } catch (linkError) {
          if (linkError instanceof PacHttpError) throw linkError;
        }
        const parent = NodePath.dirname(current);
        if (parent === current) throw outsideHome(input);
        current = parent;
      }
    }
  }

  private assertInsideSync(abs: string, input: string): void {
    let current = abs;
    for (;;) {
      try {
        const real = NodeFS.realpathSync(current);
        if (!this.isInsideReal(real)) throw outsideHome(input);
        return;
      } catch (error) {
        if (error instanceof PacHttpError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
        const parent = NodePath.dirname(current);
        if (parent === current) throw outsideHome(input);
        current = parent;
      }
    }
  }

  private isInsideLexical(target: string): boolean {
    return this.relativeIfInside(this.home, target) !== undefined;
  }

  /** Home-relative posix path for an absolute path, or undefined outside home. */
  toRel(absolute: string): string | undefined {
    return (
      this.relativeIfInside(this.home, absolute) ?? this.relativeIfInside(this.realHome, absolute)
    );
  }
}

const MIME: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/x-typescript",
  tsx: "text/x-typescript",
  jsx: "text/javascript",
  py: "text/x-python",
  go: "text/x-go",
  rs: "text/x-rust",
  sh: "text/x-shellscript",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  heic: "image/heic",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  tgz: "application/gzip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
};

export function mimeFor(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return MIME[name.slice(dot + 1).toLowerCase()];
}

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "go",
  "rs",
  "sh",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "rb",
  "php",
  "swift",
  "sql",
  "toml",
  "ini",
  "conf",
  "log",
  "env",
  "tex",
  "rst",
  "org",
  "vue",
  "svelte",
  "lua",
  "r",
  "scala",
  "cs",
  "dart",
  "zig",
  "ex",
  "exs",
  "erl",
  "hs",
  "ml",
  "clj",
]);

export function isTextName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** "a.txt" -> "a (1).txt", "a (1).txt" -> "a (2).txt" ... first name that does not exist. */
export async function availableName(directory: string, name: string): Promise<string> {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  const base = stem.replace(/ \(\d+\)$/, "");
  for (let index = 1; index < 10_000; index++) {
    const candidate = `${base} (${index})${ext}`;
    try {
      await NodeFS.promises.lstat(NodePath.join(directory, candidate));
    } catch {
      return candidate;
    }
  }
  throw new PacHttpError(409, "conflict", PacHttpError.text`No free name for ${name}.`);
}
