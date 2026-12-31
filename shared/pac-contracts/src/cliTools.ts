/**
 * CLI 工具 (设置 · 能力与工作流): the ordinary command-line tools on a computer (gh, ffmpeg, docker,
 * aliyun, ...), not the AI Agent CLIs (those are Harness CLI). Which are installed, which have an
 * update, and which need a sign-in.
 */

export const CLI_TOOLS = {
  /**
   * GET ?refresh=1 -> PacCliToolsReport. Answers from a scan at most 10 minutes old; refresh=1
   * scans again and also refreshes the Homebrew index first.
   */
  list: "/pac/cli-tools",
  /** POST, no body. A built-in ID or a market package ID on a supported computer. */
  install: (id: string) => `/pac/cli-tools/${encodeURIComponent(id)}/install`,
  /** POST -> PacCliToolUpdateResult: runs the tool's Homebrew / npm upgrade on the computer. */
  update: (id: string) => `/pac/cli-tools/${encodeURIComponent(id)}/update`,
} as const;

/** The first runtime release (system version) that answers `CLI_TOOLS.list`. */
export const CLI_TOOLS_MIN_RUNTIME = "0.5.8";

export interface PacCliInstallPlan {
  command: string;
  /** Only the computer can confirm whether it can run this without elevation. */
  canRun: boolean;
}

interface CliPackages {
  readonly brew?: string;
  readonly apt?: string;
  readonly npm?: string;
}

function cli(id: string, name: string, repo: string, packages: CliPackages) {
  return { id, name, repo, command: id, ...packages };
}

/** Built-in IDs keep their exact package mapping, including manual apt instructions. */
export const PAC_CLI_INSTALL_CATALOG = [
  cli("gh", "GitHub CLI", "cli/cli", { brew: "gh", apt: "gh" }),
  cli("git", "Git", "git/git", { brew: "git", apt: "git" }),
  cli("rg", "ripgrep", "BurntSushi/ripgrep", { brew: "ripgrep", apt: "ripgrep" }),
  cli("jq", "jq", "jqlang/jq", { brew: "jq", apt: "jq" }),
  cli("fd", "fd", "sharkdp/fd", { brew: "fd", apt: "fd-find" }),
  cli("uv", "uv", "astral-sh/uv", { brew: "uv" }),
  cli("pnpm", "pnpm", "pnpm/pnpm", { npm: "pnpm" }),
  cli("vercel", "Vercel CLI", "vercel/vercel", { npm: "vercel" }),
  cli("wrangler", "Cloudflare Wrangler", "cloudflare/workers-sdk", { npm: "wrangler" }),
  cli("ffmpeg", "FFmpeg", "FFmpeg/FFmpeg", { brew: "ffmpeg", apt: "ffmpeg" }),
  cli("kubectl", "kubectl", "kubernetes/kubectl", { brew: "kubernetes-cli" }),
  cli("helm", "Helm", "helm/helm", { brew: "helm" }),
  cli("tmux", "tmux", "tmux/tmux", { brew: "tmux", apt: "tmux" }),
  cli("curl", "curl", "curl/curl", { brew: "curl", apt: "curl" }),
  cli("pandoc", "Pandoc", "jgm/pandoc", { brew: "pandoc", apt: "pandoc" }),
  cli("magick", "ImageMagick", "ImageMagick/ImageMagick", {
    brew: "imagemagick",
    apt: "imagemagick",
  }),
  cli("yazi", "Yazi", "sxyazi/yazi", { brew: "yazi" }),
  cli("playwright", "Playwright", "microsoft/playwright", { npm: "playwright" }),
  cli("docker", "Docker", "docker/cli", { brew: "docker" }),
  cli("docker-compose", "Docker Compose", "docker/compose", {
    brew: "docker-compose",
    apt: "docker-compose",
  }),
  cli("firebase", "Firebase CLI", "firebase/firebase-tools", { npm: "firebase-tools" }),
  cli("eas", "Expo EAS CLI", "expo/eas-cli", { npm: "eas-cli" }),
  cli("aws", "AWS CLI", "aws/aws-cli", { brew: "awscli", apt: "awscli" }),
  cli("go", "Go", "golang/go", { brew: "go", apt: "golang-go" }),
  cli("deno", "Deno", "denoland/deno", { brew: "deno" }),
  cli("bun", "Bun", "oven-sh/bun", { brew: "bun" }),
  cli("node", "Node.js", "nodejs/node", { brew: "node", apt: "nodejs" }),
  cli("cargo", "Rust (cargo)", "rust-lang/cargo", { brew: "rust", apt: "cargo" }),
  cli("sqlite3", "SQLite", "sqlite/sqlite", { brew: "sqlite", apt: "sqlite3" }),
  cli("psql", "PostgreSQL client", "postgres/postgres", {
    brew: "libpq",
    apt: "postgresql-client",
  }),
  cli("doctl", "DigitalOcean CLI", "digitalocean/doctl", { brew: "doctl" }),
  cli("swiftformat", "SwiftFormat", "nicklockwood/SwiftFormat", { brew: "swiftformat" }),
  cli("swiftlint", "SwiftLint", "realm/SwiftLint", { brew: "swiftlint" }),
  cli("xcodegen", "XcodeGen", "yonaskolb/XcodeGen", { brew: "xcodegen" }),
  cli("pod", "CocoaPods", "CocoaPods/CocoaPods", { brew: "cocoapods" }),
  cli("fastlane", "fastlane", "fastlane/fastlane", { brew: "fastlane" }),
  cli("minisign", "minisign", "jedisct1/minisign", { brew: "minisign", apt: "minisign" }),
  cli("bw", "Bitwarden CLI", "bitwarden/clients", { brew: "bitwarden-cli" }),
  cli("aliyun", "Alibaba Cloud CLI", "aliyun/aliyun-cli", { brew: "aliyun-cli" }),
  cli("stripe", "Stripe CLI", "stripe/stripe-cli", { brew: "stripe-cli" }),
  cli("supabase", "Supabase CLI", "supabase/cli", { brew: "supabase" }),
] as const;

export type MarketManager = "npm" | "brew";

/** Match the scanner's package IDs. Never accept package specs, taps, paths, flags or URLs. */
export function marketCliPackage(id: string) {
  if (id.length > 220 || /\s/u.test(id)) return undefined;
  const name = id.slice(id.indexOf(":") + 1);
  if (id.startsWith("npm:") && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(name))
    return { manager: "npm" as const, name };
  if (id.startsWith("brew:") && /^[a-z0-9][a-z0-9.+_-]*(?:@[0-9]+(?:\.[0-9]+)*)?$/u.test(name))
    return { manager: "brew" as const, name };
  return undefined;
}

// Executables that differ from their package name. Do not take a shell command
// from the discovery feed. The same mapping drives collision checks and rescans.
const marketExecutables = new Map([
  ["brew:aria2", "aria2c"],
  ["brew:bottom", "btm"],
  ["brew:difftastic", "difft"],
  ["brew:dua-cli", "dua"],
  ["brew:git-delta", "delta"],
  ["brew:go-task", "task"],
  ["brew:gnupg", "gpg"],
  ["brew:gogcli", "gog"],
  ["brew:helix", "hx"],
  ["brew:httpie", "http"],
  ["brew:mermaid-cli", "mmdc"],
  ["brew:miller", "mlr"],
  ["brew:neovim", "nvim"],
  ["brew:nushell", "nu"],
  ["brew:opentofu", "tofu"],
  ["brew:ripgrep-all", "rga"],
  ["brew:tealdeer", "tldr"],
  ["brew:tree-sitter-cli", "tree-sitter"],
  ["npm:@commitlint/cli", "commitlint"],
  ["npm:@earendil-works/pi-coding-agent", "pi"],
  ["npm:@lingui/cli", "lingui"],
  ["npm:@napi-rs/cli", "napi"],
  ["npm:@nestjs/cli", "nest"],
  ["npm:@wdio/cli", "wdio"],
  ["npm:expo-modules-cli", "expo-modules"],
  ["npm:markdownlint-cli", "markdownlint"],
  ["npm:md-to-pdf", "md2pdf"],
  ["npm:npm-run-all", "run-p"],
  ["npm:remark-cli", "remark"],
  ["npm:uglify-js", "uglifyjs"],
]);

export function marketCliCommand(
  pkg: { manager: MarketManager; name: string },
  displayName?: string,
) {
  return (
    PAC_CLI_INSTALL_CATALOG.find((item) => item[pkg.manager] === pkg.name)?.command ??
    marketExecutables.get(pkg.manager + ":" + pkg.name) ??
    (displayName && /^[a-z\d][\w.-]*$/iu.test(displayName)
      ? displayName
      : pkg.name.split("/").pop()!)
  );
}

const macOnlyFormulae = new Set(["mas", "xcodegen", "xcodes"]);

export function macOnlyCli(id: string) {
  const pkg = marketCliPackage(id);
  const name = pkg
    ? pkg.manager === "brew"
      ? pkg.name
      : undefined
    : PAC_CLI_INSTALL_CATALOG.find((entry) => entry.id === id)?.brew;
  return !!name && macOnlyFormulae.has(name);
}

/** The display command and the runtime argv come from the same recipe, never from each other. */
export function cliInstallRecipe(id: string, platform: string, npmPrefix = "~/.local") {
  const pkg = marketCliPackage(id);
  const item: CliPackages | undefined = pkg
    ? { [pkg.manager]: pkg.name }
    : PAC_CLI_INSTALL_CATALOG.find((entry) => entry.id === id);
  if (!item || (platform !== "darwin" && platform !== "linux")) return undefined;
  if (item.npm) {
    return [
      "npm",
      "install",
      "-g",
      "--prefix",
      npmPrefix,
      "--ignore-scripts",
      "--no-force",
      "--registry=https://registry.npmjs.org/",
      item.npm,
    ] as const;
  }
  if (platform === "linux" && macOnlyCli(id)) return undefined;
  if ((platform === "darwin" || pkg) && item.brew) {
    return ["brew", "install", "--formula", `homebrew/core/${item.brew}`] as const;
  }
  if (platform === "linux" && item.apt) {
    return ["sudo", "apt-get", "install", item.apt] as const;
  }
  return undefined;
}

/** For older computers that cannot tell the app which installs they support. */
export function cliInstallPlan(id: string, platform: string): PacCliInstallPlan | undefined {
  const recipe = cliInstallRecipe(id, platform);
  return recipe ? { command: recipe.join(" "), canRun: false } : undefined;
}

export const PAC_CLI_TOOL_CATEGORIES = [
  "cloud",
  "mobile",
  "container",
  "dev",
  "media",
  "system",
  "other",
] as const;
export type PacCliToolCategory = (typeof PAC_CLI_TOOL_CATEGORIES)[number];

/** Where the installed copy came from; decides how it is updated. */
export type PacCliToolSource = "brew" | "brew-cask" | "npm" | "apt" | "other";

/**
 * signed-in: the tool holds a working account; signed-out: it has none; expired: it has one whose
 * token no longer works; unknown: the check could not tell (e.g. the keychain was locked).
 */
export type PacCliAuthState = "signed-in" | "signed-out" | "expired" | "unknown";

export interface PacCliToolAuth {
  state: PacCliAuthState;
  /** The account, profile or context it is signed in with, when the tool says. */
  account?: string;
  /** The command that signs in, to run in a terminal on the computer. */
  signInCommand?: string;
  /** What the check printed when it could not tell, shortened. */
  detail?: string;
}

export interface PacCliToolUpdate {
  latest: string;
  /** The upgrade command, e.g. `brew upgrade gh`. */
  command: string;
  /** false when the upgrade needs root (apt): the App shows the command instead of a button. */
  canRun: boolean;
}

export interface PacCliTool {
  /** Catalog id (`gh`), or `<source>:<package>` for a tool found outside the catalog. */
  id: string;
  name: string;
  /** The command you type. */
  command: string;
  category: PacCliToolCategory;
  /** Resolved location of the command. */
  path: string;
  version?: string;
  source: PacCliToolSource;
  /** Homebrew formula / cask, npm package or apt package. */
  packageName?: string;
  /** Present when a newer version is available. */
  update?: PacCliToolUpdate;
  /** Present only for tools that use an account. */
  auth?: PacCliToolAuth;
}

export interface PacCliUpdateSource {
  name: "brew" | "npm" | "apt";
  /** false: the package manager is missing or its check failed (see `error`). */
  checked: boolean;
  error?: string;
}

export interface PacCliToolsReport {
  scannedAt: string;
  /** node's `process.platform` of the computer. */
  platform: string;
  tools: PacCliTool[];
  /** Absent on older computers. Only missing tools with known installation instructions. */
  installPlans?: Record<string, PacCliInstallPlan>;
  /** Present only when this ACO understands package IDs. No elevation required. */
  marketManagers?: MarketManager[];
  updateSources: PacCliUpdateSource[];
}

export interface PacCliToolUpdateResult {
  ok: boolean;
  /** Optional so older computers and existing update responses remain compatible. */
  installFailure?: "package-present" | "permission" | "network" | "timeout" | "manager" | "missing-command";
  /** The upgrade's output or a credential-free installation diagnostic. */
  output: string;
  /** The tool as scanned after the operation, if present. */
  tool?: PacCliTool;
}
