import { directRepository, type Repository } from "./extensionCatalog.logic";

/** Request public repository data without sending account credentials or the ACO URL. */
export function fetchPublicGitHub(url: URL, signal: AbortSignal, raw = false) {
  if (url.origin !== "https://api.github.com" || url.username || url.password) {
    throw new Error("Invalid GitHub endpoint");
  }
  return fetch(url, {
    ...(raw ? { headers: { Accept: "application/vnd.github.raw+json" } } : {}),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
}

export function repositoryApiUrl(repo: Repository) {
  if (directRepository(repo.title)?.title !== repo.title) throw new Error("Invalid repository");
  return new URL("https://api.github.com/repos/" + repo.title);
}

export function defaultGitBranch(repo: Repository, metadata: unknown) {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !("full_name" in metadata) ||
    typeof metadata.full_name !== "string" ||
    metadata.full_name.toLowerCase() !== repo.title.toLowerCase() ||
    !("private" in metadata) ||
    metadata.private !== false ||
    ("archived" in metadata && metadata.archived) ||
    ("disabled" in metadata && metadata.disabled) ||
    !("default_branch" in metadata) ||
    typeof metadata.default_branch !== "string"
  )
    return undefined;
  return validBranch(metadata.default_branch) ? metadata.default_branch : undefined;
}

function validBranch(branch: string) {
  return (
    /^[a-z\d_][a-z\d_.-]{0,254}$/i.test(branch) &&
    !branch.includes("..") &&
    !branch.endsWith(".") &&
    !branch.endsWith(".lock")
  );
}

export interface SkillFolder {
  readonly path: string;
  readonly git: string;
  readonly file: string;
  readonly branch: string;
  readonly config?: string;
}

/** Only normal SKILL.md files in paths ACO can import. Reconstruct every link from validated segments. */
export function readSkillTree(repo: Repository, branch: string, data: unknown) {
  if (
    !validBranch(branch) ||
    directRepository(repo.title)?.title !== repo.title ||
    !data ||
    typeof data !== "object" ||
    !("tree" in data) ||
    !Array.isArray(data.tree)
  ) {
    throw new Error("Invalid Git tree");
  }
  const configs = new Set<string>();
  for (const item of data.tree.slice(0, 100_000) as unknown[]) {
    if (
      item &&
      typeof item === "object" &&
      "type" in item &&
      item.type === "blob" &&
      "mode" in item &&
      item.mode === "100644" &&
      "path" in item &&
      typeof item.path === "string" &&
      item.path.endsWith(".mcp.json")
    )
      configs.add(item.path);
  }
  const folders: SkillFolder[] = [];
  const seen = new Set<string>();
  const base = "https://github.com/" + repo.title;
  let partial = ("truncated" in data && data.truncated === true) || data.tree.length > 100_000;
  for (const item of data.tree.slice(0, 100_000) as unknown[]) {
    if (
      !item ||
      typeof item !== "object" ||
      !("path" in item) ||
      typeof item.path !== "string" ||
      !/(?:^|\/)SKILL\.md$/u.test(item.path) ||
      seen.has(item.path)
    )
      continue;
    const parts = item.path.split("/").slice(0, -1);
    if (
      !("type" in item) ||
      item.type !== "blob" ||
      !("mode" in item) ||
      (item.mode !== "100644" && item.mode !== "100755") ||
      item.path.length > 1024 ||
      !parts.every(
        (part) =>
          /^[a-z\d_.-]+$/i.test(part) && !part.endsWith(".") && part.toLowerCase() !== ".git",
      )
    ) {
      partial = true;
      continue;
    }
    seen.add(item.path);
    const path = parts.join("/");
    const config = [...parts, ""]
      .map((_, index) => [...parts.slice(0, index), ".mcp.json"].join("/"))
      .reverse()
      .find((file) => configs.has(file));
    folders.push({
      branch,
      ...(config ? { config } : {}),
      path: path || "SKILL.md",
      git: path ? base + "/tree/" + branch + "/" + path : base,
      file: base + "/blob/" + branch + "/" + item.path,
    });
  }
  return { folders, partial };
}
