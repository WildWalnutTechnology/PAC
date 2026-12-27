/**
 * The command-line tools CLI 工具 knows by name: their command, group, how to read the version and,
 * for tools that use an account, how to tell whether one is signed in. Everything here is pure, so
 * the readers are tested against real output. AI tools are left out on purpose (Harness CLI).
 */
import type { PacCliAuthState, PacCliToolCategory } from "@t3tools/pac-contracts";

export interface AuthReading {
  state: PacCliAuthState;
  account?: string;
  detail?: string;
}

export interface AuthCheck {
  args: string[];
  signInCommand?: string;
  read(output: string, exitCode: number | null): AuthReading;
}

export interface CatalogEntry {
  id: string;
  name: string;
  /** Command names to look for, first found wins. */
  commands: string[];
  category: PacCliToolCategory;
  /** Arguments that print the version (default `--version`). */
  versionArgs?: string[];
  auth?: AuthCheck;
}

const lines = (output: string) =>
  output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

/** The start of what a tool printed, with anything that looks like a token or key cut out. */
const short = (output: string): string | undefined => {
  const text = lines(output)
    .slice(0, 3)
    .join(" ")
    .replace(/[A-Za-z0-9_\-+/=]{20,}/gu, "…")
    .replace(/\b\d{12,}\b/gu, "…")
    .slice(0, 200);
  return text || undefined;
};

/** The check could not reach its service: that says nothing about the sign-in. */
const NETWORK =
  /ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|getaddrinfo|could not resolve|timed? ?out|network|proxy|TLS|certificate|connection (?:refused|reset|error)|dial tcp|no such host|temporarily unavailable|\b50[234]\b/iu;

/** The first JSON value in the output (tools print banners before it). */
export function firstJson(output: string): unknown {
  const start = output.search(/[[{]/u);
  if (start < 0) return undefined;
  try {
    return JSON.parse(output.slice(start));
  } catch {
    return undefined;
  }
}

const KEYCHAIN = /keychain|credential manager|secret service/iu;

const unknownFrom = (output: string): AuthReading => {
  const detail = short(output);
  return { state: "unknown", ...(detail ? { detail } : {}) };
};

/** `gh auth status` / `glab auth status`. */
export function readGitForgeStatus(output: string, exitCode: number | null): AuthReading {
  const account =
    /Logged in to \S+ (?:account|as) ([^\s(]+)/u.exec(output)?.[1] ??
    /account ([^\s(]+) \(/u.exec(output)?.[1];
  if (/token .*(?:is )?invalid|Failed to log in|expired/iu.test(output)) {
    return { state: "expired", ...(account ? { account } : {}) };
  }
  if (/Logged in to/u.test(output)) return { state: "signed-in", ...(account ? { account } : {}) };
  if (/not logged in|no accounts?|authenticate/iu.test(output)) return { state: "signed-out" };
  if (NETWORK.test(output)) return unknownFrom(output);
  if (exitCode !== 0) return { state: "signed-out" };
  return unknownFrom(output);
}

/** `aliyun configure list`: rows whose Valid column says Valid; the current profile has a "*". */
export function readAliyunProfiles(output: string): AuthReading {
  const rows = lines(output)
    .filter((line) => line.includes("|") && !/^-+/u.test(line) && !/^Profile\b/u.test(line))
    .map((line) => line.split("|").map((cell) => cell.trim()));
  const valid = rows.filter((cells) => cells[2] === "Valid");
  if (valid.length === 0) return rows.length > 0 ? { state: "expired" } : { state: "signed-out" };
  const current = valid.find((cells) => cells[0]?.endsWith("*")) ?? valid[0]!;
  return { state: "signed-in", account: current[0]!.replace(/\s*\*$/u, "") };
}

/** `aws configure list`: the access_key row is "<not set>" without credentials. */
export function readAwsConfigure(output: string, exitCode: number | null): AuthReading {
  const row = lines(output).find((line) => /^access_key\b/u.test(line));
  if (!row) return exitCode === 0 ? unknownFrom(output) : { state: "signed-out" };
  if (row.includes("<not set>")) return { state: "signed-out" };
  const profile = lines(output).find((line) => /^profile\b/u.test(line));
  const name = profile?.split(/\s+/u)[1];
  return { state: "signed-in", ...(name && name !== "<not" ? { account: name } : {}) };
}

/** `op account list --format=json`: the accounts added to 1Password CLI. */
export function readOnePasswordAccounts(output: string, exitCode: number | null): AuthReading {
  const accounts = firstJson(output);
  if (Array.isArray(accounts)) {
    const first = accounts[0] as { email?: string; url?: string } | undefined;
    return first
      ? { state: "signed-in", ...(first.email ? { account: first.email } : {}) }
      : { state: "signed-out" };
  }
  return exitCode === 0 && output.trim() === "" ? { state: "signed-out" } : unknownFrom(output);
}

/** `bw status`: {"status":"unauthenticated"|"locked"|"unlocked","userEmail":...}. */
export function readBitwardenStatus(output: string): AuthReading {
  const status = firstJson(output) as { status?: string; userEmail?: string } | undefined;
  if (!status?.status) return unknownFrom(output);
  if (status.status === "unauthenticated") return { state: "signed-out" };
  return { state: "signed-in", ...(status.userEmail ? { account: status.userEmail } : {}) };
}

/** `tailscale status --json`: BackendState and the signed-in user or tailnet. */
export function readTailscaleStatus(output: string): AuthReading {
  const status = firstJson(output) as
    | {
        BackendState?: string;
        CurrentTailnet?: { Name?: string } | null;
        Self?: { UserID?: number };
        User?: Record<string, { LoginName?: string }>;
      }
    | undefined;
  if (!status?.BackendState) return unknownFrom(output);
  if (status.BackendState === "NeedsLogin" || status.BackendState === "NoState") {
    return { state: "signed-out" };
  }
  const user =
    status.Self?.UserID !== undefined ? status.User?.[String(status.Self.UserID)] : undefined;
  const account = user?.LoginName ?? status.CurrentTailnet?.Name;
  return { state: "signed-in", ...(account ? { account } : {}) };
}

/** `asc auth status`: {"credentials":[{"name":..., "keyId":...}]}. */
export function readAscStatus(output: string): AuthReading {
  const status = firstJson(output) as
    | { credentials?: { name?: string; keyId?: string; isDefault?: boolean }[] }
    | undefined;
  if (!status || !Array.isArray(status.credentials)) return unknownFrom(output);
  const credential =
    status.credentials.find((entry) => entry.isDefault) ?? status.credentials[0] ?? null;
  if (!credential) return { state: "signed-out" };
  const account = credential.keyId ?? credential.name;
  return { state: "signed-in", ...(account ? { account } : {}) };
}

/** `gplay auth status`: {"profiles":[{"name":..., "type":...}], "env_present":bool}. */
export function readGplayStatus(output: string): AuthReading {
  const status = firstJson(output) as
    | { profile?: string; profiles?: { name?: string }[]; env_present?: boolean }
    | undefined;
  if (!status) return unknownFrom(output);
  if ((status.profiles?.length ?? 0) > 0 || status.env_present) {
    return { state: "signed-in", ...(status.profile ? { account: status.profile } : {}) };
  }
  return { state: "signed-out" };
}

/** `lark-cli auth status`: {"ok":true,...} or {"ok":false,"error":{...}}. */
export function readLarkStatus(output: string): AuthReading {
  const status = firstJson(output) as
    | {
        ok?: boolean;
        error?: { message?: string };
        data?: Record<string, unknown>;
        user?: Record<string, unknown>;
      }
    | undefined;
  if (!status || typeof status.ok !== "boolean") return unknownFrom(output);
  if (status.ok) {
    const who: Record<string, unknown> = status.data ?? status.user ?? status;
    const name = ["name", "user_name", "en_name", "email", "app_id"]
      .map((key) => who[key])
      .find((value): value is string => typeof value === "string" && value.length > 0);
    return { state: "signed-in", ...(name ? { account: name } : {}) };
  }
  const message = status.error?.message ?? "";
  if (KEYCHAIN.test(message)) return { state: "unknown", detail: message.slice(0, 200) };
  return { state: "signed-out", ...(message ? { detail: message.slice(0, 200) } : {}) };
}

/** `eas whoami`: the username (after an optional upgrade banner) or "Not logged in". */
export function readEasWhoami(output: string, exitCode: number | null): AuthReading {
  if (/not logged in|log in/iu.test(output)) return { state: "signed-out" };
  if (exitCode !== 0) return unknownFrom(output);
  const banner = /eas-cli@|upgrade|npm install|Proceeding|available/iu;
  const account = lines(output).find((line) => !banner.test(line) && !line.startsWith("★"));
  return { state: "signed-in", ...(account ? { account } : {}) };
}

/** Tools whose whoami prints the account on success and fails without one. */
function whoami(signedOut: RegExp, accountPattern?: RegExp) {
  return (output: string, exitCode: number | null): AuthReading => {
    if (signedOut.test(output)) return { state: "signed-out" };
    if (exitCode !== 0) {
      return KEYCHAIN.test(output) || NETWORK.test(output)
        ? unknownFrom(output)
        : { state: "signed-out" };
    }
    const account = accountPattern
      ? accountPattern.exec(output)?.[1]
      : lines(output).find((line) => !/^(?:\u26A0|!|\u25B2|\u203A)/u.test(line));
    return { state: "signed-in", ...(account ? { account: account.slice(0, 120) } : {}) };
  };
}

/** gcloud prints the active account, or nothing. */
export function readGcloudAccount(output: string, exitCode: number | null): AuthReading {
  const account = lines(output).find((line) => line.includes("@") || /^[\w.-]+$/u.test(line));
  if (exitCode === 0 && account) return { state: "signed-in", account };
  if (exitCode === 0) return { state: "signed-out" };
  return unknownFrom(output);
}

/** Supabase answers a project list only with an access token. */
export function readSupabaseProjects(output: string, exitCode: number | null): AuthReading {
  if (/access token not provided|supabase login|unauthorized|invalid access token/iu.test(output)) {
    return /invalid|unauthorized/iu.test(output) ? { state: "expired" } : { state: "signed-out" };
  }
  if (exitCode === 0) return { state: "signed-in" };
  return unknownFrom(output);
}

/** `mullvad account get`: the account number is a secret, so only its last four digits are kept. */
export function readMullvadAccount(output: string): AuthReading {
  if (/not logged in|no account/iu.test(output)) return { state: "signed-out" };
  const account = /Mullvad account:\s*(\S+)/iu.exec(output)?.[1];
  if (account) return { state: "signed-in", account: `•••• ${account.slice(-4)}` };
  // Never echo the output: whatever it says may carry the account number.
  return { state: "unknown" };
}

export const CLI_CATALOG: readonly CatalogEntry[] = [
  // 云服务与账号
  {
    id: "gh",
    name: "GitHub CLI",
    commands: ["gh"],
    category: "cloud",
    auth: { args: ["auth", "status"], signInCommand: "gh auth login", read: readGitForgeStatus },
  },
  {
    id: "glab",
    name: "GitLab CLI",
    commands: ["glab"],
    category: "cloud",
    auth: { args: ["auth", "status"], signInCommand: "glab auth login", read: readGitForgeStatus },
  },
  {
    id: "aliyun",
    name: "Alibaba Cloud CLI",
    commands: ["aliyun"],
    category: "cloud",
    versionArgs: ["version"],
    auth: {
      args: ["configure", "list"],
      signInCommand: "aliyun configure",
      read: (output) => readAliyunProfiles(output),
    },
  },
  {
    id: "gcloud",
    name: "Google Cloud CLI",
    commands: ["gcloud"],
    category: "cloud",
    auth: {
      args: ["auth", "list", "--filter=status:ACTIVE", "--format=value(account)"],
      signInCommand: "gcloud auth login",
      read: readGcloudAccount,
    },
  },
  {
    id: "aws",
    name: "AWS CLI",
    commands: ["aws"],
    category: "cloud",
    auth: { args: ["configure", "list"], signInCommand: "aws configure", read: readAwsConfigure },
  },
  {
    id: "az",
    name: "Azure CLI",
    commands: ["az"],
    category: "cloud",
    auth: {
      args: ["account", "show", "--query", "user.name", "-o", "tsv"],
      signInCommand: "az login",
      read: whoami(/az login|not logged in/iu),
    },
  },
  {
    id: "supabase",
    name: "Supabase CLI",
    commands: ["supabase"],
    category: "cloud",
    auth: {
      args: ["projects", "list", "-o", "json"],
      signInCommand: "supabase login",
      read: readSupabaseProjects,
    },
  },
  {
    id: "wrangler",
    name: "Cloudflare Wrangler",
    commands: ["wrangler"],
    category: "cloud",
    auth: {
      args: ["whoami"],
      signInCommand: "wrangler login",
      read: whoami(/not authenticated|not logged in/iu, /associated with the email (\S+?)\.?\s/u),
    },
  },
  {
    id: "vercel",
    name: "Vercel CLI",
    commands: ["vercel"],
    category: "cloud",
    auth: {
      args: ["whoami"],
      signInCommand: "vercel login",
      read: whoami(/no existing credentials|not logged in|vercel login/iu),
    },
  },
  {
    id: "flyctl",
    name: "Fly.io CLI",
    commands: ["flyctl", "fly"],
    category: "cloud",
    versionArgs: ["version"],
    auth: {
      args: ["auth", "whoami"],
      signInCommand: "fly auth login",
      read: whoami(/no access token|not logged in/iu),
    },
  },
  {
    id: "firebase",
    name: "Firebase CLI",
    commands: ["firebase"],
    category: "cloud",
    auth: {
      args: ["login:list"],
      signInCommand: "firebase login",
      read: whoami(/No authorized accounts/iu, /Logged in as (\S+)/u),
    },
  },
  {
    id: "doctl",
    name: "DigitalOcean CLI",
    commands: ["doctl"],
    category: "cloud",
    versionArgs: ["version"],
    auth: {
      args: ["account", "get", "--format", "Email", "--no-header"],
      signInCommand: "doctl auth init",
      read: whoami(/unable to initialize|access token is required|auth init/iu),
    },
  },
  {
    id: "heroku",
    name: "Heroku CLI",
    commands: ["heroku"],
    category: "cloud",
    auth: {
      args: ["auth:whoami"],
      signInCommand: "heroku login",
      read: whoami(/not logged in|Invalid credentials/iu),
    },
  },
  { id: "stripe", name: "Stripe CLI", commands: ["stripe"], category: "cloud" },
  {
    id: "op",
    name: "1Password CLI",
    commands: ["op"],
    category: "cloud",
    auth: {
      args: ["account", "list", "--format=json"],
      signInCommand: "op account add",
      read: readOnePasswordAccounts,
    },
  },
  {
    id: "bw",
    name: "Bitwarden CLI",
    commands: ["bw"],
    category: "cloud",
    auth: {
      args: ["status"],
      signInCommand: "bw login",
      read: (output) => readBitwardenStatus(output),
    },
  },
  {
    id: "lark-cli",
    name: "Lark / Feishu CLI",
    commands: ["lark-cli"],
    category: "cloud",
    auth: {
      args: ["auth", "status"],
      signInCommand: "lark-cli auth login",
      read: (output) => readLarkStatus(output),
    },
  },
  {
    id: "bird",
    name: "X (Twitter) CLI",
    commands: ["bird"],
    category: "cloud",
    // No sign-in check: `bird whoami` reads the browser's cookie store, which makes macOS ask
    // for the Keychain on every scan.
  },
  {
    id: "runpodctl",
    name: "RunPod CLI",
    commands: ["runpodctl"],
    category: "cloud",
    versionArgs: ["version"],
  },
  { id: "ngrok", name: "ngrok", commands: ["ngrok"], category: "cloud", versionArgs: ["version"] },

  // 移动端与发布
  { id: "fastlane", name: "fastlane", commands: ["fastlane"], category: "mobile" },
  {
    id: "asc",
    name: "App Store Connect CLI",
    commands: ["asc"],
    category: "mobile",
    auth: {
      args: ["auth", "status"],
      signInCommand: "asc auth login",
      read: (output) => readAscStatus(output),
    },
  },
  {
    id: "gplay",
    name: "Google Play CLI",
    commands: ["gplay"],
    category: "mobile",
    auth: { args: ["auth", "status"], read: (output) => readGplayStatus(output) },
  },
  {
    id: "eas",
    name: "Expo EAS CLI",
    commands: ["eas"],
    category: "mobile",
    auth: { args: ["whoami"], signInCommand: "eas login", read: readEasWhoami },
  },
  { id: "xcodegen", name: "XcodeGen", commands: ["xcodegen"], category: "mobile" },
  { id: "pod", name: "CocoaPods", commands: ["pod"], category: "mobile" },
  {
    id: "swiftlint",
    name: "SwiftLint",
    commands: ["swiftlint"],
    category: "mobile",
    versionArgs: ["version"],
  },
  { id: "swiftformat", name: "SwiftFormat", commands: ["swiftformat"], category: "mobile" },
  { id: "axe", name: "AXe (iOS Simulator)", commands: ["axe"], category: "mobile" },
  {
    id: "libimobiledevice",
    name: "libimobiledevice",
    commands: ["ideviceinfo", "idevice_id"],
    category: "mobile",
  },
  {
    id: "adb",
    name: "Android Debug Bridge",
    commands: ["adb"],
    category: "mobile",
    versionArgs: ["version"],
  },
  { id: "sdkmanager", name: "Android SDK Manager", commands: ["sdkmanager"], category: "mobile" },

  // 容器与网络
  { id: "docker", name: "Docker", commands: ["docker"], category: "container" },
  {
    id: "docker-compose",
    name: "Docker Compose",
    commands: ["docker-compose"],
    category: "container",
  },
  {
    id: "kubectl",
    name: "kubectl",
    commands: ["kubectl"],
    category: "container",
    versionArgs: ["version", "--client"],
  },
  {
    id: "helm",
    name: "Helm",
    commands: ["helm"],
    category: "container",
    versionArgs: ["version", "--short"],
  },
  {
    id: "terraform",
    name: "Terraform",
    commands: ["terraform"],
    category: "container",
    versionArgs: ["version"],
  },
  {
    id: "tailscale",
    name: "Tailscale",
    commands: ["tailscale"],
    category: "container",
    versionArgs: ["version"],
    auth: {
      args: ["status", "--json"],
      signInCommand: "tailscale up",
      read: (output) => readTailscaleStatus(output),
    },
  },
  {
    id: "mullvad",
    name: "Mullvad VPN",
    commands: ["mullvad"],
    category: "container",
    auth: {
      args: ["account", "get"],
      signInCommand: "mullvad account login",
      read: (output) => readMullvadAccount(output),
    },
  },
  { id: "mosh", name: "mosh", commands: ["mosh"], category: "container" },
  {
    id: "sshpass",
    name: "sshpass",
    commands: ["sshpass"],
    category: "container",
    versionArgs: ["-V"],
  },
  { id: "curl", name: "curl", commands: ["curl"], category: "container" },
  { id: "wget", name: "Wget", commands: ["wget"], category: "container" },
  { id: "rsync", name: "rsync", commands: ["rsync"], category: "container" },

  // 开发环境
  { id: "git", name: "Git", commands: ["git"], category: "dev" },
  { id: "node", name: "Node.js", commands: ["node"], category: "dev" },
  { id: "npm", name: "npm", commands: ["npm"], category: "dev" },
  { id: "pnpm", name: "pnpm", commands: ["pnpm"], category: "dev" },
  { id: "bun", name: "Bun", commands: ["bun"], category: "dev" },
  { id: "deno", name: "Deno", commands: ["deno"], category: "dev" },
  { id: "python3", name: "Python", commands: ["python3"], category: "dev" },
  { id: "uv", name: "uv", commands: ["uv"], category: "dev" },
  { id: "go", name: "Go", commands: ["go"], category: "dev", versionArgs: ["version"] },
  { id: "cargo", name: "Rust (cargo)", commands: ["cargo"], category: "dev" },
  { id: "java", name: "Java", commands: ["java"], category: "dev", versionArgs: ["-version"] },
  { id: "tmux", name: "tmux", commands: ["tmux"], category: "dev", versionArgs: ["-V"] },
  { id: "watchman", name: "Watchman", commands: ["watchman"], category: "dev" },
  { id: "jq", name: "jq", commands: ["jq"], category: "dev" },
  { id: "rg", name: "ripgrep", commands: ["rg"], category: "dev" },
  { id: "fd", name: "fd", commands: ["fd", "fdfind"], category: "dev" },
  { id: "sqlite3", name: "SQLite", commands: ["sqlite3"], category: "dev" },
  { id: "psql", name: "PostgreSQL client", commands: ["psql"], category: "dev" },
  {
    id: "minisign",
    name: "minisign",
    commands: ["minisign"],
    category: "dev",
    versionArgs: ["-v"],
  },
  { id: "playwright", name: "Playwright", commands: ["playwright"], category: "dev" },

  // 媒体与文件
  {
    id: "ffmpeg",
    name: "FFmpeg",
    commands: ["ffmpeg"],
    category: "media",
    versionArgs: ["-version"],
  },
  { id: "magick", name: "ImageMagick", commands: ["magick", "convert"], category: "media" },
  { id: "pandoc", name: "Pandoc", commands: ["pandoc"], category: "media" },
  { id: "unar", name: "unar", commands: ["unar"], category: "media", versionArgs: ["-v"] },
  { id: "yazi", name: "Yazi", commands: ["yazi"], category: "media" },
  { id: "nano-pdf", name: "nano-pdf", commands: ["nano-pdf"], category: "media" },

  // 系统与自动化
  {
    id: "cliclick",
    name: "cliclick",
    commands: ["cliclick"],
    category: "system",
    versionArgs: ["-V"],
  },
  { id: "blueutil", name: "blueutil", commands: ["blueutil"], category: "system" },
];

/**
 * Packages and commands that are AI tools (Agents, model runners, MCP servers): never shown here.
 * Matched against the package or command name of tools found outside the catalog.
 */
export const AI_TOOL_PATTERN =
  /claude|codex|gemini|qwen|opencode|ollama|cursor|copilot|aider|openai|anthropic|\bllm|gpt|agent|mcp|devin|droid|\bgrok|hermes|pi-coding|summarize|omlx|mlx|unsloth|langsmith|langchain|clawd|kiro|goose|crush|amp-cli|openviking|vikingbot|muse|deepseek|huggingface|comment-checker|oh-my-opencode|\bagy\b/iu;

/** Packages that are runtimes or libraries rather than tools you run (found outside the catalog). */
export const NOT_A_TOOL = new Set(["npm", "corepack", "undici", "pnpm", "yarn"]);

/** The version number in a tool's `--version` output ("go version go1.25.1" -> "1.25.1"). */
export function parseVersion(output: string): string | undefined {
  for (const line of lines(output)) {
    if (/is now available|upgrade|update available/iu.test(line)) continue;
    const match = /(?<![\w.])v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?)/u.exec(
      line.replace(/^go version go/u, "go version "),
    );
    if (match) return match[1];
  }
  return undefined;
}
