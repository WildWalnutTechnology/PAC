// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Runs the computer's own CLIs and package managers outside Effect.
/**
 * Scans the computer for CLI 工具: catalog commands on PATH (plus the usual install folders), their
 * versions, Homebrew / npm / apt updates and account sign-ins. Homebrew / npm packages outside the
 * catalog and commands in the user's own bin folders (pipx, uv, cargo, go) show under "other".
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  cliInstallRecipe,
  marketCliCommand,
  marketCliPackage,
  PAC_CLI_INSTALL_CATALOG,
  type PacCliInstallPlan,
  type PacCliTool,
  type PacCliToolSource,
  type PacCliToolUpdateResult,
  type PacCliToolsReport,
  type PacCliUpdateSource,
} from "@t3tools/pac-contracts";

import {
  AI_TOOL_PATTERN,
  CLI_CATALOG,
  type CatalogEntry,
  firstJson,
  NOT_A_TOOL,
  parseVersion,
} from "./catalog.ts";

export interface RunResult {
  code: number | null;
  /** stdout and stderr together, in arrival order. */
  output: string;
  /** stdout alone, for answers that are parsed (JSON); absent from simple test runners. */
  stdout?: string;
  timedOut: boolean;
}

/** What to parse: stdout when the runner kept it apart, so a warning on stderr cannot break JSON. */
const parsed = (result: RunResult) => result.stdout ?? result.output;

export type Runner = (
  command: string,
  args: readonly string[],
  options?: { timeoutMs?: number; env?: Record<string, string> },
) => Promise<RunResult>;

const OUTPUT_LIMIT = 256 * 1024;

/** What macOS stubs print when the real tool is not installed (`/usr/bin/java` without a JDK). */
const PLACEHOLDER =
  /Unable to locate a Java Runtime|requires the command line developer tools|No developer tools were found/iu;

/** PATH for the scan: the runtime's own, then the folders tools are usually installed in. */
export function scanPath(home: string, current = process.env.PATH ?? ""): string {
  const extra = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
    NodePath.join(home, ".local/bin"),
    NodePath.join(home, "bin"),
    NodePath.join(home, ".cargo/bin"),
    NodePath.join(home, "go/bin"),
    NodePath.join(home, ".bun/bin"),
    NodePath.join(home, ".deno/bin"),
    NodePath.join(home, "Library/Android/sdk/platform-tools"),
  ];
  const parts = [...current.split(":"), ...extra].filter((part) => part.length > 0);
  return [...new Set(parts)].join(":");
}

export function createRunner(env: Record<string, string | undefined>): Runner {
  return (command, args, options = {}) =>
    new Promise((resolve) => {
      let output = "";
      let stdout = "";
      let settled = false;
      // Its own process group, so a timeout also ends what a wrapper script started (gcloud, az).
      const child = NodeChildProcess.spawn(command, [...args], {
        env: { ...env, ...options.env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        resolve({ code: null, output, stdout, timedOut: true });
      }, options.timeoutMs ?? 10_000);
      const take = (chunk: Buffer) => {
        if (output.length < OUTPUT_LIMIT) output += chunk.toString("utf8");
      };
      child.stdout.on("data", (chunk: Buffer) => {
        take(chunk);
        if (stdout.length < OUTPUT_LIMIT) stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", take);
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code: null, output: String(error), timedOut: false });
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, output, stdout, timedOut: false });
      });
    });
}

/** The first executable named `command` on PATH. */
export function findCommand(command: string, path: string): string | null {
  for (const dir of path.split(":")) {
    const candidate = NodePath.join(dir, command);
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

export interface Origin {
  source: PacCliToolSource;
  packageName?: string;
  version?: string;
  /** npm only: the prefix the package is installed under (`<prefix>/lib/node_modules`). */
  npmPrefix?: string;
}

/** Where an installed command came from, read from its resolved path. */
export function originOf(realPath: string): Origin {
  const cellar = /\/Cellar\/([^/]+)\/([^/]+)\//u.exec(realPath);
  if (cellar)
    return { source: "brew", packageName: cellar[1]!, version: withoutBrewRevision(cellar[2]!) };
  const cask = /\/Caskroom\/([^/]+)\/([^/]+)\//u.exec(realPath);
  if (cask) {
    const version = cask[2]!.split(",")[0];
    return { source: "brew-cask", packageName: cask[1]!, ...(version ? { version } : {}) };
  }
  const npm = /^(.*)\/lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(realPath);
  if (npm) {
    // corepack's pnpm / yarn shims live inside corepack; they are not the corepack package.
    if (npm[2] === "corepack" && !/\/corepack(?:\.js)?$/u.test(realPath))
      return { source: "other" };
    return { source: "npm", packageName: npm[2]!, npmPrefix: npm[1]! || "/" };
  }
  return { source: "other" };
}

/** Whether this user may change the packages under an npm prefix (false for a root-owned /usr). */
export function npmPrefixWritable(prefix: string): boolean {
  try {
    NodeFS.accessSync(NodePath.join(prefix, "lib", "node_modules"), NodeFS.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether apt's package index can be trusted for "nothing to upgrade": `apt list --upgradable`
 * never refreshes it (that needs root), and an image may ship without one.
 */
export function aptIndexProblem(listsDir = "/var/lib/apt/lists", now = Date.now()): string | null {
  let newest = 0;
  try {
    for (const name of NodeFS.readdirSync(listsDir)) {
      if (!/_(?:Packages|InRelease|Release)(?:\.\w+)?$/u.test(name)) continue;
      newest = Math.max(newest, NodeFS.statSync(NodePath.join(listsDir, name)).mtimeMs);
    }
  } catch {
    return "no package index";
  }
  if (newest === 0) return "no package index";
  const days = Math.floor((now - newest) / 86_400_000);
  return days > 14 ? `package index is ${days} days old` : null;
}

/** `brew outdated --json=v2` -> name -> newest version, for formulae and casks. */
/** "1.4.0_3" -> "1.4.0": a Homebrew revision is a rebuild, not a new version of the tool. */
export const withoutBrewRevision = (version: string) => version.replace(/_\d+$/u, "");

export function parseBrewOutdated(output: string): Map<string, string> {
  const result = new Map<string, string>();
  const data = firstJson(output) as
    | {
        formulae?: { name: string; current_version?: string }[];
        casks?: { name: string; current_version?: string }[];
      }
    | undefined;
  for (const entry of [...(data?.formulae ?? []), ...(data?.casks ?? [])]) {
    if (entry.name && entry.current_version) {
      const version = withoutBrewRevision(entry.current_version);
      result.set(entry.name, version);
      result.set(entry.name.split("/").pop()!, version);
    }
  }
  return result;
}

/** `npm outdated -g --json` -> package -> latest, only where latest differs from current. */
export function parseNpmOutdated(output: string): Map<string, string> {
  const result = new Map<string, string>();
  const data = firstJson(output);
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const [name, info] of Object.entries(
      data as Record<string, { current?: string; latest?: string }>,
    )) {
      if (info?.latest && info.latest !== info.current) result.set(name, info.latest);
    }
  }
  return result;
}

/** `apt list --upgradable` -> package -> candidate version. */
export function parseAptUpgradable(output: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of output.split("\n")) {
    const match = /^([^/\s]+)\/\S+\s+(\S+)\s+\S+\s+\[upgradable from/u.exec(line.trim());
    if (match) result.set(match[1]!, match[2]!);
  }
  return result;
}

/** `dpkg -S /usr/bin/a /usr/bin/b` -> path -> package. */
export function parseDpkgSearch(output: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of output.split("\n")) {
    const match = /^([^:\s,]+)(?::[\w-]+)?(?:, [^:]+)*: (\/\S+)$/u.exec(line.trim());
    if (match) result.set(match[2]!, match[1]!);
  }
  return result;
}

/** Runs `work` over `items`, at most `limit` at a time, keeping order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>) {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  });
  await Promise.all(lanes);
  return results;
}

const realPathOf = (path: string) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return path;
  }
};

const readPackageVersion = (realPath: string, packageName: string): string | undefined => {
  const index = realPath.indexOf(`/node_modules/${packageName}/`);
  if (index < 0) return undefined;
  const file = `${realPath.slice(0, index)}/node_modules/${packageName}/package.json`;
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as { version?: string };
    return parsed.version;
  } catch {
    return undefined;
  }
};

export interface ScanOptions {
  home?: string;
  platform?: NodeJS.Platform;
  run?: Runner;
  path?: string;
  /** Refresh package indexes first (Homebrew). */
  refresh?: boolean;
  /** Only these catalog ids / found tools (used after an update). */
  only?: (id: string) => boolean;
}

export interface Located {
  entry: CatalogEntry | null;
  id: string;
  name: string;
  command: string;
  path: string;
  realPath: string;
  origin: Origin;
}

const updateCommand = (
  origin: Origin,
  defaultNpmPrefix: string | null,
): { command: string; canRun: boolean } | null => {
  if (!origin.packageName) return null;
  if (origin.source === "brew")
    return { command: `brew upgrade ${origin.packageName}`, canRun: true };
  if (origin.source === "brew-cask") {
    return { command: `brew upgrade --cask ${origin.packageName}`, canRun: true };
  }
  if (origin.source === "npm") {
    const prefix = origin.npmPrefix;
    const canRun = prefix !== undefined && npmPrefixWritable(prefix);
    const where = prefix && prefix !== defaultNpmPrefix ? ` --prefix ${prefix}` : "";
    return {
      command: `${canRun ? "" : "sudo "}npm install -g${where} ${origin.packageName}@latest`,
      canRun,
    };
  }
  if (origin.source === "apt") {
    return { command: `sudo apt-get install --only-upgrade ${origin.packageName}`, canRun: false };
  }
  return null;
};

const catalogEntryFor = (command: string) =>
  CLI_CATALOG.find((entry) => entry.commands.includes(command)) ?? null;

/** The command a formula is known by: its own name, its name without "@21", a catalog command, else the shortest. */
export function pickCommand(formula: string, commands: readonly string[]): string | undefined {
  const base = formula.split("@")[0]!;
  const preferred = marketCliCommand({ manager: "brew", name: formula });
  return (
    commands.find((command) => command === preferred) ??
    commands.find((command) => command === formula) ??
    commands.find((command) => command === base) ??
    commands.find((command) => catalogEntryFor(command) !== null) ??
    [...commands].sort((left, right) => left.length - right.length || left.localeCompare(right))[0]
  );
}

// Host CLIs have a separate inventory. These exact market packages also
// need a receipt in the plugin list, even when their names match the filter.
const marketAgentPackages = new Set([
  "brew:agent-browser",
  "brew:ollama",
  "brew:opencode",
  "npm:@earendil-works/pi-coding-agent",
  "npm:agent-device",
]);

/**
 * Folders tools land in without Homebrew or npm: pipx / uv tool / curl installers (~/.local/bin),
 * cargo install (~/.cargo/bin), go install (~/go/bin), bun / deno globals, hand-copied scripts.
 */
export const userBinDirs = (home: string): string[] => [
  NodePath.join(home, ".local/bin"),
  NodePath.join(home, "bin"),
  NodePath.join(home, ".cargo/bin"),
  NodePath.join(home, "go/bin"),
  NodePath.join(home, ".bun/bin"),
  NodePath.join(home, ".deno/bin"),
];

/** Shims and launchers of a runtime rather than tools of their own. */
const RUNTIME_SHIMS = new Set(["env", "bunx", "npx", "pnpx", "uvx", "node", "python", "python3"]);

/** The package a pipx / uv tool command belongs to, from its resolved path. */
export function userBinPackage(realPath: string): string | undefined {
  const match = /\/(?:pipx\/venvs|uv\/tools)\/([^/]+)\//u.exec(realPath);
  return match?.[1];
}

/**
 * Commands in the user's own bin folders that nothing else lists: not in the catalog, not from a
 * Homebrew / npm package already shown, not an AI tool or MCP server, not a rustup proxy.
 */
export function findUserBinTools(
  dirs: readonly string[],
  coveredCommands: ReadonlySet<string>,
  coveredPackages: ReadonlySet<string> = new Set(),
): Located[] {
  const found = new Map<string, Located>();
  const seen = new Set<string>();
  for (const dir of dirs) {
    let names: string[];
    try {
      names = NodeFS.readdirSync(dir).sort();
    } catch {
      continue;
    }
    // rustup installs cargo, rustc, clippy, ... as hard links to itself.
    let rustupInode: number | undefined;
    try {
      rustupInode = NodeFS.statSync(NodePath.join(dir, "rustup")).ino;
    } catch {
      rustupInode = undefined;
    }
    for (const command of names) {
      if (
        command.startsWith(".") ||
        command.startsWith("_") ||
        /\.(fish|sh|bash|zsh|ps1|cmd|bat)$/u.test(command)
      )
        continue;
      if (seen.has(command) || coveredCommands.has(command) || RUNTIME_SHIMS.has(command)) continue;
      if (NOT_A_TOOL.has(command)) continue;
      const file = NodePath.join(dir, command);
      let stat: NodeFS.Stats;
      try {
        stat = NodeFS.statSync(file);
        NodeFS.accessSync(file, NodeFS.constants.X_OK);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      if (rustupInode !== undefined && stat.ino === rustupInode && command !== "rustup") continue;
      const realPath = realPathOf(file);
      const origin = originOf(realPath);
      // Links into Homebrew belong to its scan (and an AI tool's link stays hidden). A link into
      // an npm prefix of the user's own (~/.local) is listed here: `npm ls -g` only knows the
      // default prefix.
      if (origin.source === "brew" || origin.source === "brew-cask") continue;
      const reviewed =
        origin.source === "npm" &&
        origin.packageName &&
        marketAgentPackages.has("npm:" + origin.packageName) &&
        command === marketCliCommand({ manager: "npm", name: origin.packageName });
      if (!reviewed && (AI_TOOL_PATTERN.test(command) || AI_TOOL_PATTERN.test(realPath))) continue;
      if (origin.source === "npm" && NOT_A_TOOL.has(origin.packageName ?? "")) continue;
      seen.add(command);
      if (origin.source === "npm" && origin.packageName) {
        // One installation may link several commands (skills/add-skill,
        // run-p/run-s). Use the same command as the installation card.
        const name = origin.packageName;
        const id = `npm:${name}`;
        if (coveredPackages.has(id)) continue;
        if (found.has(id) && command !== marketCliCommand({ manager: "npm", name })) continue;
        found.set(id, { entry: null, id, name, command, path: file, realPath, origin });
      } else {
        const packageName = userBinPackage(realPath);
        const id = `bin:${command}`;
        found.set(id, {
          entry: null,
          id,
          name: packageName ?? command,
          command,
          path: file,
          realPath,
          origin: { source: "other", ...(packageName ? { packageName } : {}) },
        });
      }
    }
  }
  return [...found.values()];
}

async function findExtras(
  run: Runner,
  brew: string | null,
  npm: string | null,
  covered: Set<string>,
  coveredCommands: Set<string>,
  path: string,
  home: string,
  npmRoot: string | null,
): Promise<Located[]> {
  const extras: Located[] = [];
  // A catalog id names one tool: a second formula for the same command (openjdk@17 beside
  // openjdk@21) is listed under its own formula id.
  const usedIds = new Set<string>();
  if (brew) {
    // An explicitly installed tool can also be another formula's dependency. Such a
    // tool disappears from `brew leaves` even while its executable stays installed.
    const [requested, prefixResult] = await Promise.all([
      run(brew, ["list", "--formula", "--installed-on-request"], { timeoutMs: 20_000 }),
      run(brew, ["--prefix"], { timeoutMs: 10_000 }),
    ]);
    const formulas =
      requested.code === 0
        ? requested
        : await run(brew, ["leaves", "--installed-on-request"], { timeoutMs: 20_000 });
    const prefix = prefixResult.output.trim();
    for (const line of formulas.code === 0 && NodePath.isAbsolute(prefix)
      ? formulas.output.split("\n")
      : []) {
      const formula = line.trim().split("/").pop() ?? "";
      const reviewed = marketAgentPackages.has("brew:" + formula);
      if (
        !formula ||
        covered.has(`brew:${formula}`) ||
        (!reviewed && AI_TOOL_PATTERN.test(formula))
      )
        continue;
      // The formula's own command, or the first one it links.
      const optBin = NodePath.join(prefix, "opt", formula, "bin");
      let commands: string[] = [];
      try {
        commands = NodeFS.readdirSync(optBin).sort();
      } catch {
        continue; // a library, no commands
      }
      const command = pickCommand(formula, commands);
      if (
        !command ||
        coveredCommands.has(command) ||
        (AI_TOOL_PATTERN.test(command) && !(reviewed && command === formula))
      )
        continue;
      // The copy on PATH, unless PATH finds another one first (macOS's /usr/bin/java stub).
      const onPath = findCommand(command, path);
      const linked =
        onPath && realPathOf(onPath).includes(`/Cellar/${formula}/`)
          ? onPath
          : NodePath.join(optBin, command);
      const realPath = realPathOf(linked);
      if (!findCommand(command, optBin)) continue;
      const known = catalogEntryFor(command);
      const entry = known && !usedIds.has(known.id) ? known : null;
      if (entry) usedIds.add(entry.id);
      extras.push({
        entry,
        id: entry?.id ?? `brew:${formula}`,
        name: entry?.name ?? formula,
        command,
        path: linked,
        realPath,
        origin: { ...originOf(realPath), source: "brew", packageName: formula },
      });
    }
  }
  if (npm && npmRoot) {
    const listed = await run(npm, ["ls", "-g", "--depth=0", "--json"], { timeoutMs: 20_000 });
    const root = npmRoot;
    const data = firstJson(parsed(listed)) as
      | { dependencies?: Record<string, { version?: string }> }
      | undefined;
    for (const [name, info] of Object.entries(data?.dependencies ?? {})) {
      const reviewed = marketAgentPackages.has("npm:" + name);
      if (
        covered.has(`npm:${name}`) ||
        NOT_A_TOOL.has(name) ||
        (!reviewed && AI_TOOL_PATTERN.test(name))
      )
        continue;
      let bin: string | Record<string, string> | undefined;
      try {
        bin = (
          JSON.parse(NodeFS.readFileSync(NodePath.join(root, name, "package.json"), "utf8")) as {
            bin?: string | Record<string, string>;
          }
        ).bin;
      } catch {
        continue;
      }
      if (!bin) continue;
      const commands = typeof bin === "string" ? [name.split("/").pop()!] : Object.keys(bin);
      const preferred = marketCliCommand({ manager: "npm", name });
      const command =
        commands.find(
          (candidate) => candidate === preferred && (reviewed || !AI_TOOL_PATTERN.test(candidate)),
        ) ?? commands.find((candidate) => !AI_TOOL_PATTERN.test(candidate));
      if (!command || coveredCommands.has(command)) continue;
      const found = findCommand(command, path);
      if (!found || originOf(realPathOf(found)).packageName !== name) continue;
      extras.push({
        entry: null,
        id: `npm:${name}`,
        name,
        command,
        path: found,
        realPath: realPathOf(found),
        origin: {
          source: "npm",
          packageName: name,
          npmPrefix: NodePath.resolve(root, "..", ".."),
          ...(info.version ? { version: info.version } : {}),
        },
      });
    }
  }
  const shown = new Set([...coveredCommands, ...extras.map((tool) => tool.command)]);
  const packages = new Set([...covered, ...extras.map((tool) => tool.id)]);
  extras.push(...findUserBinTools(userBinDirs(home), shown, packages));
  return extras;
}

// oxlint-disable-next-line t3code/no-global-process-runtime -- Plain Node code shared by the runtime and the desktop App.
const hostPlatform = () => NodeOS.platform();

/** One full scan of the computer. */
export async function scanCliTools(options: ScanOptions = {}): Promise<PacCliToolsReport> {
  const home = options.home ?? NodeOS.homedir();
  const platform = options.platform ?? hostPlatform();
  const path = options.path ?? scanPath(home);
  const run =
    options.run ??
    createRunner({
      ...process.env,
      PATH: path,
      NO_COLOR: "1",
      TERM: "dumb",
      HOMEBREW_NO_AUTO_UPDATE: "1",
      HOMEBREW_NO_ENV_HINTS: "1",
      NO_UPDATE_NOTIFIER: "1",
      CLOUDSDK_CORE_DISABLE_PROMPTS: "1",
    });
  const only = options.only ?? (() => true);

  // 1. Where each catalog tool is.
  const located: Located[] = [];
  for (const entry of CLI_CATALOG) {
    if (!only(entry.id)) continue;
    for (const command of entry.commands) {
      const found = findCommand(command, path);
      if (!found) continue;
      const realPath = realPathOf(found);
      located.push({
        entry,
        id: entry.id,
        name: entry.name,
        command,
        path: found,
        realPath,
        origin: originOf(realPath),
      });
      break;
    }
  }

  // macOS ships stubs in /usr/bin (java, python3, git without the developer tools) that only ask
  // to install the real thing; probe those first so a real copy found later is not hidden by them.
  const probed = new Map<string, { version?: string; placeholder: boolean }>();
  await mapLimit(
    located.filter((tool) => tool.realPath.startsWith("/usr/bin/")),
    6,
    async (tool) => {
      const result = await run(tool.path, tool.entry?.versionArgs ?? ["--version"], {
        timeoutMs: 8_000,
      });
      const version = parseVersion(result.output);
      probed.set(tool.id, {
        ...(version ? { version } : {}),
        placeholder: result.code !== 0 && PLACEHOLDER.test(result.output),
      });
    },
  );
  for (let index = located.length - 1; index >= 0; index--) {
    if (probed.get(located[index]!.id)?.placeholder) located.splice(index, 1);
  }

  const brew = findCommand("brew", path);
  const npm = findCommand("npm", path);
  // `npm root -g` -> <prefix>/lib/node_modules of npm's default prefix.
  const npmRootResult = npm ? await run(npm, ["root", "-g"], { timeoutMs: 10_000 }) : null;
  const npmRoot =
    npmRootResult?.code === 0 && parsed(npmRootResult).trim().startsWith("/")
      ? parsed(npmRootResult).trim()
      : null;
  const defaultNpmPrefix = npmRoot ? NodePath.resolve(npmRoot, "..", "..") : null;
  const covered = new Set(
    located.flatMap((tool) =>
      tool.origin.packageName
        ? [
            `${tool.origin.source === "brew-cask" ? "brew" : tool.origin.source}:${tool.origin.packageName}`,
          ]
        : [],
    ),
  );
  // Commands the catalog already shows, so an extra package for the same command is not listed twice.
  const coveredCommands = new Set(located.map((tool) => tool.command));
  const extras = (
    await findExtras(run, brew, npm, covered, coveredCommands, path, home, npmRoot)
  ).filter((tool) => only(tool.id));
  const all = [...located, ...extras];

  // 2. Debian packages of the remaining system commands.
  const dpkg = platform === "linux" ? findCommand("dpkg", path) : null;
  if (dpkg) {
    const plain = all.filter((tool) => tool.origin.source === "other");
    if (plain.length > 0) {
      const result = await run(dpkg, ["-S", ...plain.map((tool) => tool.realPath)], {
        timeoutMs: 15_000,
      });
      const owners = parseDpkgSearch(result.output);
      for (const tool of plain) {
        const owner = owners.get(tool.realPath);
        if (owner) tool.origin = { source: "apt", packageName: owner };
      }
    }
  }

  // 3. Updates, from each package manager once.
  const updateSources: PacCliUpdateSource[] = [];
  const latest = {
    brew: new Map<string, string>(),
    npm: new Map<string, string>(),
    apt: new Map<string, string>(),
  };
  const checks: Promise<void>[] = [];
  if (
    brew &&
    all.some((tool) => tool.origin.source === "brew" || tool.origin.source === "brew-cask")
  ) {
    checks.push(
      (async () => {
        if (options.refresh) await run(brew, ["update", "--quiet"], { timeoutMs: 120_000 });
        const result = await run(brew, ["outdated", "--json=v2"], { timeoutMs: 60_000 });
        if (result.code === 0) {
          latest.brew = parseBrewOutdated(parsed(result));
          updateSources.push({ name: "brew", checked: true });
        } else {
          updateSources.push({
            name: "brew",
            checked: false,
            error: result.timedOut ? "timeout" : result.output.slice(0, 200),
          });
        }
      })(),
    );
  }
  // npm keeps one package tree per prefix (/usr, ~/.local, Homebrew's); each is asked on its own.
  // Keys are "<prefix>\n<package>".
  const npmPrefixes = [
    ...new Set(all.flatMap((tool) => (tool.origin.npmPrefix ? [tool.origin.npmPrefix] : []))),
  ];
  if (npm && npmPrefixes.length > 0) {
    checks.push(
      (async () => {
        // Side by side and short: without a network each would otherwise wait out its full timeout.
        const answers = await Promise.all(
          npmPrefixes.map(async (prefix) => {
            // Exits 1 when something is outdated; the JSON is what counts.
            const result = await run(npm, ["outdated", "-g", "--json", "--prefix", prefix], {
              timeoutMs: 30_000,
            });
            const text = parsed(result);
            if (result.timedOut) return { prefix, failure: "timeout", text: "" };
            if (firstJson(text) === undefined && text.trim() !== "") {
              return { prefix, failure: result.output.slice(0, 200), text: "" };
            }
            return { prefix, failure: null, text };
          }),
        );
        let failure: string | null = null;
        for (const answer of answers) {
          if (answer.failure !== null) {
            failure = answer.failure;
            continue;
          }
          for (const [name, version] of parseNpmOutdated(answer.text)) {
            latest.npm.set(`${answer.prefix}\n${name}`, version);
          }
        }
        updateSources.push(
          failure === null
            ? { name: "npm", checked: true }
            : { name: "npm", checked: false, error: failure },
        );
      })(),
    );
  }
  const apt = platform === "linux" ? findCommand("apt", path) : null;
  if (apt && all.some((tool) => tool.origin.source === "apt")) {
    checks.push(
      (async () => {
        const problem = aptIndexProblem();
        if (problem !== null) {
          updateSources.push({ name: "apt", checked: false, error: problem });
          return;
        }
        const result = await run(apt, ["list", "--upgradable"], { timeoutMs: 30_000 });
        latest.apt = parseAptUpgradable(result.output);
        updateSources.push({ name: "apt", checked: result.code === 0 });
      })(),
    );
  }

  // 4. Versions and sign-ins, a few tools at a time.
  const details = mapLimit(all, 6, async (tool) => {
    let version = tool.origin.version ?? probed.get(tool.id)?.version;
    if (tool.origin.source === "npm" && !version && tool.origin.packageName) {
      version = readPackageVersion(tool.realPath, tool.origin.packageName);
    }
    if (!version) {
      const result = await run(tool.path, tool.entry?.versionArgs ?? ["--version"], {
        timeoutMs: 8_000,
      });
      version = parseVersion(result.output);
    }
    let auth: PacCliTool["auth"];
    const check = tool.entry?.auth;
    if (check) {
      const result = await run(tool.path, check.args, { timeoutMs: 15_000 });
      const reading = result.timedOut
        ? { state: "unknown" as const, detail: "The status check did not answer in time." }
        : check.read(result.output, result.code);
      auth = { ...reading, ...(check.signInCommand ? { signInCommand: check.signInCommand } : {}) };
    }
    return { version, auth };
  });
  const [toolDetails] = await Promise.all([details, ...checks]);

  const tools: PacCliTool[] = all.map((tool, index): PacCliTool => {
    const { version, auth } = toolDetails[index]!;
    const source = tool.origin.source;
    const map =
      source === "brew" || source === "brew-cask"
        ? latest.brew
        : source === "npm"
          ? latest.npm
          : source === "apt"
            ? latest.apt
            : null;
    const key =
      source === "npm" && tool.origin.packageName
        ? `${tool.origin.npmPrefix ?? ""}\n${tool.origin.packageName}`
        : tool.origin.packageName;
    const newest = key ? map?.get(key) : undefined;
    const upgrade =
      newest && newest !== version ? updateCommand(tool.origin, defaultNpmPrefix) : null;
    return {
      id: tool.id,
      name: tool.name,
      command: tool.command,
      category: tool.entry?.category ?? "other",
      path: tool.path,
      ...(version ? { version } : {}),
      source,
      ...(tool.origin.packageName ? { packageName: tool.origin.packageName } : {}),
      ...(upgrade && newest ? { update: { latest: newest, ...upgrade } } : {}),
      ...(auth ? { auth } : {}),
    };
  });

  const available = installers(home, brew, npm);
  return {
    scannedAt: new Date().toISOString(),
    platform,
    tools,
    installPlans: installPlans(tools, platform, home, path, available),
    marketManagers: (["brew", "npm"] as const).filter((name) => available[name] !== null),
    updateSources: updateSources.sort((left, right) => left.name.localeCompare(right.name)),
  };
}

/** A missing npm prefix can be created under the user's home. Do not offer an elevated install. */
function writableDirectory(directory: string): boolean {
  try {
    NodeFS.accessSync(directory, NodeFS.constants.W_OK | NodeFS.constants.X_OK);
    return NodeFS.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function installers(home: string, brew: string | null, npm: string | null) {
  if (!NodePath.isAbsolute(home) || (process.geteuid?.() ?? 0) === 0) {
    return { brew: null, npm: null };
  }
  const prefix = NodePath.join(home, ".local");
  const npmWritable =
    writableDirectory(NodeFS.existsSync(prefix) ? prefix : home) &&
    ["bin", "lib", "lib/node_modules"].every((dir) => {
      const target = NodePath.join(prefix, dir);
      return !NodeFS.existsSync(target) || writableDirectory(target);
    });
  return {
    brew:
      brew && NodePath.isAbsolute(brew) && writableDirectory(NodePath.dirname(brew)) ? brew : null,
    npm: npm && NodePath.isAbsolute(npm) && npmWritable ? npm : null,
  };
}

// An interrupted install can leave an empty directory. Only retry in place
// when there are no files to replace. Leave linked or unreadable packages alone.
function npmPackageExists(home: string, name: string | undefined): boolean {
  if (!name) return false;
  const path = NodePath.join(home, ".local/lib/node_modules", name);
  try {
    const entry = NodeFS.lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return false;
    return !entry.isDirectory() || NodeFS.readdirSync(path).length > 0;
  } catch {
    return true;
  }
}

function installPlans(
  tools: PacCliTool[],
  platform: string,
  home: string,
  path: string,
  available: ReturnType<typeof installers>,
) {
  const plans: Record<string, PacCliInstallPlan> = {};
  const apt = platform === "linux" && findCommand("apt-get", path);
  const installed = new Set(tools.flatMap((tool) => [tool.id, tool.command]));
  for (const item of PAC_CLI_INSTALL_CATALOG) {
    const { id } = item;
    if (installed.has(id) || npmPackageExists(home, item.npm)) continue;
    const recipe = cliInstallRecipe(id, platform);
    if (!recipe || (recipe[0] === "sudo" && !apt)) continue;
    plans[id] = {
      command: recipe.join(" "),
      canRun: recipe[0] !== "sudo" && available[recipe[0]] !== null,
    };
  }
  return plans;
}

/** Recheck PATH and manager access immediately before execution, even for a fresh cached scan. */
export async function installCliTool(
  id: string,
  options: Pick<ScanOptions, "home" | "path" | "platform" | "run"> = {},
): Promise<PacCliToolUpdateResult> {
  const home = options.home ?? NodeOS.homedir();
  const path = options.path ?? scanPath(home);
  const platform = options.platform ?? hostPlatform();
  const prefix = NodePath.join(home, ".local");
  const recipe = cliInstallRecipe(id, platform, prefix);
  const pkg = marketCliPackage(id);
  const npmPackage =
    pkg?.manager === "npm" ? pkg.name : PAC_CLI_INSTALL_CATALOG.find((item) => item.id === id)?.npm;
  const entry = pkg
    ? { name: pkg.name, commands: [marketCliCommand(pkg)] }
    : CLI_CATALOG.find((item) => item.id === id);
  if (!entry || !recipe || recipe[0] === "sudo") {
    return { ok: false, output: "This tool cannot be installed from PAC." };
  }
  const [manager, ...args] = recipe;
  const executable = installers(home, findCommand("brew", path), findCommand("npm", path))[manager];
  if (!executable) {
    return { ok: false, output: `A writable ${manager} installation is required.` };
  }
  if (entry.commands.some((command) => findCommand(command, path))) {
    return { ok: false, output: `${entry.name} is already installed. Check for updates instead.` };
  }
  if (npmPackageExists(home, npmPackage)) {
    return {
      ok: false,
      installFailure: "package-present",
      output: "The npm package directory is in use but its command is missing. Check npm and PATH.",
    };
  }
  const run =
    options.run ??
    createRunner({
      HOME: home,
      PATH: path
        .split(":")
        .filter((dir) => NodePath.isAbsolute(dir))
        .join(":"),
      TMPDIR: process.env.TMPDIR,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      HTTP_PROXY: process.env.HTTP_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      NO_COLOR: "1",
      TERM: "dumb",
      HOMEBREW_NO_AUTO_UPDATE: "1",
      HOMEBREW_NO_INSTALL_UPGRADE: "1",
      HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: "1",
      HOMEBREW_NO_INSTALL_CLEANUP: "1",
    });
  const result = await run(executable, args, { timeoutMs: 600_000 });
  if (result.timedOut)
    return { ok: false, installFailure: "timeout", output: `${manager} timed out after 10 minutes.` };
  if (result.code === 0) return { ok: true, output: "" };
  // A package manager's diagnostic may contain authenticated URLs or registry credentials.
  const installFailure = /EACCES|EPERM|permission denied|not writable/iu.test(result.output)
    ? "permission"
    : /ENOTFOUND|ETIMEDOUT|ECONN|fetch failed|could not resolve|certificate/iu.test(result.output)
      ? "network"
      : "manager";
  const reason = {
    permission: "Permission denied.",
    network: "Check the network connection.",
    manager: `Exit code: ${result.code ?? "unknown"}.`,
  }[installFailure];
  return { ok: false, installFailure, output: `${manager} could not install ${entry.name}. ${reason}` };
}

/** Runs the tool's upgrade (Homebrew / npm only). */
export async function upgradeCliTool(
  tool: PacCliTool,
  options: { home?: string; run?: Runner } = {},
): Promise<{ ok: boolean; output: string }> {
  const home = options.home ?? NodeOS.homedir();
  const path = scanPath(home);
  const run =
    options.run ??
    createRunner({
      ...process.env,
      PATH: path,
      NO_COLOR: "1",
      TERM: "dumb",
      HOMEBREW_NO_ENV_HINTS: "1",
    });
  if (!tool.update?.canRun || !tool.packageName) {
    return { ok: false, output: "This tool cannot be updated from PAC." };
  }
  const npmPrefix = originOf(realPathOf(tool.path)).npmPrefix;
  const result =
    tool.source === "npm"
      ? await run(
          findCommand("npm", path) ?? "npm",
          [
            "install",
            "-g",
            ...(npmPrefix ? ["--prefix", npmPrefix] : []),
            `${tool.packageName}@latest`,
          ],
          { timeoutMs: 600_000 },
        )
      : await run(
          findCommand("brew", path) ?? "brew",
          tool.source === "brew-cask"
            ? ["upgrade", "--cask", tool.packageName]
            : ["upgrade", tool.packageName],
          { timeoutMs: 600_000 },
        );
  const output = result.timedOut ? `${result.output}\n(timed out after 10 minutes)` : result.output;
  return { ok: result.code === 0, output: output.trim().slice(-4_000) };
}
