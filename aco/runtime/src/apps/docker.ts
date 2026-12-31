// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error -- Drives the docker CLI with child_process.
/**
 * Docker CLI driver (pure *Args builders, testable with a fake exec). Container pac-app-<slug>, volume
 * pac-app-<slug>-data, own network per app, `--internal` for network: none (6.9). The runtime reaches
 * an app on 127.0.0.1 publishing, its network address, or by joining its network (runtime in a container).
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  APP_FAILURES,
  appKindOf,
  isCommunityAppId,
  LINUX_APP_SHARED_DIR,
  posixLocale,
  type PacUiLocale,
  type AppManifest,
  type PacProgress,
} from "@t3tools/pac-contracts";

import { composeImages, composeServices, parseCompose, rewriteCompose } from "./compose.ts";
import { buildCommunityApp } from "./communityApp.ts";
import { readImageRelease } from "./publishedCatalog.ts";
import { hasPublishedImage, loadPublishedImage } from "./downloadImage.ts";
import type { PullImage } from "./dockerPull.ts";
import { ImageJobs } from "./imageJobs.ts";
import { createNetwork, localSubnets } from "./networkPool.ts";
import { locatePacAssetDir } from "../assets.ts";
import { buildCommand } from "../harness/buildEnvironment.ts";
import { claimDiskSpace, requireDiskSpace } from "../system/diskBudget.ts";
import { hostPlatform, isRecord } from "../util.ts";
import { containerName, dataVolumeName, networkName, requireRuntime } from "./manifest.ts";

/** One volume every "linux" app mounts at LINUX_APP_SHARED_DIR, so their programs share files. */
export const LINUX_SHARED_VOLUME = "pac-linux-shared";
/** /dev/shm for "linux" apps when the manifest does not say: desktop programs need more than 64 MB. */
export const LINUX_DEFAULT_SHM_MB = 1024;
/** Default container image for lightweight `runtime.runner: "node"` PAC apps. */
export const DEFAULT_NODE_RUNNER_IMAGE = "node:24-alpine";

export const nodeRunnerImage = () =>
  process.env.PAC_APPS_NODE_RUNNER_IMAGE?.trim() || DEFAULT_NODE_RUNNER_IMAGE;

export const isNodeRunner = (manifest: AppManifest) => manifest.runtime?.runner === "node";

export function resolvedContainerImage(
  runtime: NonNullable<AppManifest["runtime"]>,
): string | undefined {
  if (runtime.image) return runtime.image;
  if (runtime.runner === "node") return nodeRunnerImage();
  return undefined;
}

export interface BindMount {
  host: string;
  path: string;
  readonly?: boolean;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Exec = (
  args: string[],
  options?: { timeoutMs?: number; cwd?: string },
) => Promise<ExecResult>;

export const dockerExec =
  (binary = process.env.PAC_DOCKER_BIN ?? "docker"): Exec =>
  (args, options) =>
    new Promise((resolve) => {
      const command = args[0] === "build" ? buildCommand(binary, args) : { binary, args };
      NodeChildProcess.execFile(
        command.binary,
        command.args,
        {
          timeout: options?.timeoutMs ?? 120_000,
          maxBuffer: 32 * 1024 * 1024,
          ...(options?.cwd ? { cwd: options.cwd } : {}),
          env: process.env,
        },
        (error, stdout, stderr) => {
          const code =
            error === null
              ? 0
              : typeof (error as { code?: unknown }).code === "number"
                ? (error as { code: number }).code
                : 127;
          resolve({
            code,
            stdout: String(stdout),
            stderr: String(stderr) || (error && code === 127 ? String(error.message) : ""),
          });
        },
      );
    });

export interface DockerLayout {
  id: string;
  installLocale?: PacUiLocale | undefined;
  slug: string;
  manifest: AppManifest;
  /** Legacy: every app on this one network (PAC_APPS_ISOLATE=0). */
  sharedNetwork?: string | undefined;
  /** The runtime runs in this container: it joins each app's network and reaches apps by name. */
  runtimeContainer?: string | undefined;
  /** Folder the manifest came from (compose files, Dockerfile, or runner app code). */
  manifestDir?: string | undefined;
  /** Optional path to `@t3tools/pac-app-sdk` for lightweight runner apps and Dockerfile builds. */
  sdkDir?: string | undefined;
  catalogUrl?: string | undefined;
  resolveImageRelease?: (() => Promise<ReturnType<typeof readImageRelease>>) | undefined;
  /** The app's folder in the PAC data dir (generated compose file). */
  workDir?: string | undefined;
  /** Host OS of the docker daemon's containers; internal networks need Linux to be reachable from the host. */
  platform?: NodeJS.Platform | undefined;
  /** An external target resolver can reach containers without publishing a host port. */
  hasTargetResolver?: boolean;
  /** "open": own network but never --internal (the host cannot set one up). */
  networkMode?: "own" | "open" | undefined;
  /** PAC user's home on the host: `data.mounts` "~/…" paths resolve below it. */
  homeDir?: string | undefined;
  /**
   * Bind sources as the docker daemon sees them. When the runtime itself runs in a container,
   * `homeDir` is a path inside that container while bind `source=` is resolved on the host, so
   * prepareMounts translates it through the runtime container's own mounts and stores the result
   * here. Falls back to `mountBinds` + `runnerBinds` when unset.
   */
  resolvedMountBinds?: BindMount[] | undefined;
}

/** Docker could not set up a network on this host (broken or foreign iptables). */
/**
 * Where a self-built app's Dockerfile finds the app SDK (`COPY --from=sdk`): beside the catalog in
 * a packaged runtime (`pac-app-sdk/`, put there by scripts/pac/build-runtime-release.sh), or in
 * `packages/pac-app-sdk` of a repository checkout.
 */
export function appSdkDir(
  manifestDir: string,
  exists: (path: string) => boolean = NodeFS.existsSync,
): string | undefined {
  const root = NodePath.dirname(NodePath.dirname(manifestDir));
  const adjacent = [
    NodePath.join(root, "pac-app-sdk"),
    NodePath.join(root, "app-sdk"),
    NodePath.join(root, "packages", "pac-app-sdk"),
  ].find((dir) => exists(NodePath.join(dir, "package.json")));
  if (adjacent) return adjacent;
  const located = locatePacAssetDir("pac-app-sdk", { exists });
  return located && exists(NodePath.join(located, "package.json")) ? located : undefined;
}

/** `docker build` for an app folder, including the shared sources used by its Dockerfile. */
export function buildArgs(
  image: string,
  manifestDir: string,
  dockerfile: string,
  read: (path: string) => string = (path) => NodeFS.readFileSync(path, "utf8"),
  exists?: (path: string) => boolean,
): string[] {
  const args = ["build", "-t", image];
  const recipe = read(dockerfile);
  // BuildKit runs outside the CLI process. Inherit only the Go and Rayon budgets from
  // the scheduled Docker client, leaving explicit Dockerfile defaults alone.
  for (const match of recipe.matchAll(/^[ \t]*ARG[ \t]+(GOMAXPROCS|RAYON_NUM_THREADS)[ \t]*\r?$/gm))
    args.push("--build-arg", match[1]!);
  if (/--from=sdk\b/.test(recipe)) {
    const sdk = appSdkDir(manifestDir, exists);
    if (sdk) args.push("--build-context", `sdk=${sdk}`);
  }
  if (/--from=pac-window\s/.test(recipe)) {
    args.push("--build-context", `pac-window=${NodePath.join(manifestDir, "../native-window")}`);
  }
  if (/--from=pac-mindmap\s/.test(recipe)) {
    args.push("--build-context", `pac-mindmap=${NodePath.join(manifestDir, "../mindmap")}`);
  }
  return [...args, manifestDir];
}

export const isNetworkSetupError = (error: unknown) =>
  error instanceof DockerError &&
  /iptables|ip tables|DOCKER-ISOLATION|DOCKER-FORWARD|DOCKER-INTERNAL/i.test(
    error.result.stderr + error.result.stdout,
  );

export const isCompose = (layout: DockerLayout) => Boolean(layout.manifest.runtime?.compose);
export const composeProject = (slug: string) => `pac-app-${slug}`;

/** The app's own network (compose: the project's default network). */
export const appNetwork = (layout: DockerLayout) =>
  layout.sharedNetwork ??
  (isCompose(layout) ? `${composeProject(layout.slug)}_default` : networkName(layout.slug));

/** For user-created and community apps the approved network setting is a hard limit. */
export const requiresIsolation = (layout: DockerLayout) =>
  layout.manifest.needs?.network === "none" &&
  (layout.id.startsWith("custom.") || isCommunityAppId(layout.id));

export const ISOLATION_UNAVAILABLE = APP_FAILURES.isolation;

/** No egress: an --internal network. */
export const isInternal = (layout: DockerLayout) =>
  layout.sharedNetwork === undefined &&
  layout.networkMode !== "open" &&
  layout.manifest.needs?.network === "none" &&
  (layout.runtimeContainer !== undefined ||
    (layout.platform ?? hostPlatform()) === "linux" ||
    (layout.hasTargetResolver === true && requiresIsolation(layout)));

/** Publish to 127.0.0.1 only when the runtime cannot reach the container on its network. */
export const needsPublish = (layout: DockerLayout) =>
  layout.sharedNetwork === undefined &&
  layout.runtimeContainer === undefined &&
  !isInternal(layout);

/** Runtime on the host, app on an internal network: talk to the container's address. */
export const reachByAddress = (layout: DockerLayout) =>
  layout.sharedNetwork === undefined && layout.runtimeContainer === undefined && isInternal(layout);

export function volumeMounts(layout: DockerLayout): { volume: string; path: string }[] {
  const declared = layout.manifest.data?.volumes ?? [];
  if (declared.length === 0) return [{ volume: dataVolumeName(layout.slug), path: "/data" }];
  return declared.map((entry, index) => {
    if (entry.startsWith("/")) {
      const suffix =
        index === 0
          ? "data"
          : entry.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `v${index}`;
      return { volume: `pac-app-${layout.slug}-${suffix}`, path: entry };
    }
    const [name, path] = entry.split(":", 2);
    const clean = (name ?? "").replace(/[^a-zA-Z0-9_.-]+/g, "-") || `v${index}`;
    return {
      volume:
        index === 0 && !path ? dataVolumeName(layout.slug) : `pac-app-${layout.slug}-${clean}`,
      path: path ?? `/data/${clean}`,
    };
  });
}

/** `data.mounts` "~/folder:/container/path" resolved against the PAC user's home. */
export function mountBinds(layout: DockerLayout): BindMount[] {
  const home = layout.homeDir;
  if (!home) return [];
  return (layout.manifest.data?.mounts ?? []).map((entry) => {
    const sep = entry.indexOf(":");
    return {
      host: NodePath.resolve(home, entry.slice(2, sep)),
      path: entry.slice(sep + 1),
    };
  });
}

/** Read-only binds for lightweight `runtime.runner: "node"` apps (app folder + bundled pac-app-sdk). */
export function runnerBinds(layout: DockerLayout): BindMount[] {
  if (!isNodeRunner(layout.manifest) || !layout.manifestDir) return [];
  const binds: BindMount[] = [{ host: layout.manifestDir, path: "/opt/pac/app", readonly: true }];
  const sdk = layout.sdkDir ?? appSdkDir(layout.manifestDir);
  if (sdk) {
    binds.push({
      host: sdk,
      path: "/opt/pac/node_modules/@t3tools/pac-app-sdk",
      readonly: true,
    });
  }
  return binds;
}

/** Binds to pass to `docker run`: host-daemon paths once prepareMounts resolved them. */
export function effectiveBinds(layout: DockerLayout): BindMount[] {
  return layout.resolvedMountBinds ?? [...mountBinds(layout), ...runnerBinds(layout)];
}

/**
 * The runtime runs inside `runtimeContainer`: an in-runtime path like `/home/pac/文档` only exists
 * on the host below whatever volume/bind backs the container's mount covering it (e.g.
 * `/var/lib/docker/volumes/pac-cc1-home/_data`). Returns the host-side source, or null when no
 * mount covers the path.
 */
export function hostBindSource(
  containerPath: string,
  mounts: { Destination?: string; Source?: string }[],
): string | null {
  let best: { Destination: string; Source: string } | null = null;
  for (const mount of mounts) {
    const dest = mount.Destination;
    const src = mount.Source;
    if (!dest || !src) continue;
    if (
      containerPath === dest ||
      containerPath.startsWith(dest.endsWith("/") ? dest : `${dest}/`)
    ) {
      if (!best || dest.length > best.Destination.length) best = { Destination: dest, Source: src };
    }
  }
  if (!best) return null;
  const rest = containerPath.slice(best.Destination.length);
  return rest ? NodePath.join(best.Source, rest) : best.Source;
}

export function networkCreateArgs(layout: DockerLayout): string[] | undefined {
  if (layout.sharedNetwork !== undefined) return undefined;
  return [
    "network",
    "create",
    "--label",
    `pac.app=${layout.id}`,
    ...(isInternal(layout) ? ["--internal"] : []),
    networkName(layout.slug),
  ];
}

// Desktop programs share one process across all viewers. Choose its default at
// installation, without overwriting the program's own saved preferences on open.
function installEnvironment(layout: DockerLayout, env: Readonly<Record<string, string>>) {
  const locale = layout.installLocale;
  if (!locale) return env;
  switch (layout.id) {
    case "pac.vlc":
    case "pac.everything":
      return { ...env, PAC_APP_LANG: posixLocale(locale) };
    case "catalog.libreoffice":
      return { ...env, LC_ALL: posixLocale(locale) };
    case "catalog.open-webui":
      // Open WebUI looks up full language packs (e.g. pt-BR) after the viewer's saved choice.
      return { DEFAULT_LOCALE: posixLocale(locale).split(".")[0]!.replace("_", "-"), ...env };
    case "catalog.freshrss": {
      // Only the bundled image adds Swedish to FreshRSS 1.31. These flags
      // initialize a new installation and never reconfigure an existing user.
      const bundled = layout.manifest.runtime?.image?.startsWith("ghcr.io/pac/freshrss:");
      const language = locale === "zh" ? "zh-CN" : locale === "sv" && !bundled ? "en" : locale;
      const adjusted = { ...env };
      for (const name of ["FRESHRSS_INSTALL", "FRESHRSS_USER"]) {
        const flags = env[name];
        if (flags) adjusted[name] = flags.replace("--language zh-CN", "--language " + language);
      }
      return adjusted;
    }
    default:
      return env;
  }
}

export function runArgs(layout: DockerLayout, name = containerName(layout.slug)): string[] {
  const { manifest } = layout;
  const runtime = requireRuntime(manifest);
  const args = [
    "run",
    "-d",
    ...(runtime.image?.startsWith("localhost/pac-community/") ? ["--pull=never"] : []),
    "--name",
    name,
    "--label",
    `pac.app=${layout.id}`,
    "--label",
    `pac.app.version=${manifest.version}`,
    "--restart",
    "unless-stopped",
    "--network",
    appNetwork(layout),
    "--network-alias",
    containerName(layout.slug),
  ];
  if (manifest.needs?.memory_mb) {
    // 6.9: over the limit the kernel kills it and docker restarts it; the manager records that.
    args.push(
      "--memory",
      `${manifest.needs.memory_mb}m`,
      "--memory-swap",
      `${manifest.needs.memory_mb}m`,
    );
  }
  args.push("--pids-limit", "1024", "--security-opt", "no-new-privileges");
  const binds = effectiveBinds(layout);
  for (const mount of volumeMounts(layout)) args.push("-v", `${mount.volume}:${mount.path}`);
  if (binds.length > 0) {
    // Mounted folders must belong to the PAC user: the app runs as the runtime's uid/gid and its
    // data volumes are handed to it by mountPrepArgs.
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    args.push("--user", `${uid}:${gid}`);
    for (const bind of binds)
      args.push(
        "--mount",
        `type=bind,source=${bind.host},target=${bind.path}${bind.readonly ? ",readonly" : ""}`,
      );
  }
  if (appKindOf(manifest) === "linux") {
    // A desktop program: bigger /dev/shm, and the folder all Linux apps share.
    args.push("--shm-size", `${manifest.needs?.shm_mb ?? LINUX_DEFAULT_SHM_MB}m`);
    args.push("-v", `${LINUX_SHARED_VOLUME}:${LINUX_APP_SHARED_DIR}`);
  } else if (manifest.needs?.shm_mb) {
    args.push("--shm-size", `${manifest.needs.shm_mb}m`);
  }
  const nodeRunner = isNodeRunner(manifest);
  if (nodeRunner) {
    args.push("-w", "/opt/pac/app");
    args.push("-e", `PORT=${runtime.port}`);
    args.push("-e", "PAC_DATA_DIR=/data");
    args.push("-e", "PAC_APP_SDK_DIR=/opt/pac/node_modules/@t3tools/pac-app-sdk");
  }
  args.push("-e", `PAC_APP_ID=${layout.id}`);
  for (const [key, value] of Object.entries(installEnvironment(layout, runtime.env ?? {})))
    args.push("-e", `${key}=${value}`);
  if (needsPublish(layout)) args.push("-p", `127.0.0.1::${runtime.port}`);
  args.push(resolvedContainerImage(runtime)!);
  if (nodeRunner) {
    args.push("node", runtime.entry?.trim() || "server.mjs");
  }
  return args;
}

/**
 * Hands the shared folder of Linux apps to the user their program runs as (PUID:PGID, 1000 by
 * default): docker creates a new volume owned by root, where the program could not save.
 */
export function sharedFolderArgs(layout: DockerLayout): string[] | undefined {
  if (appKindOf(layout.manifest) !== "linux") return undefined;
  const runtime = requireRuntime(layout.manifest);
  const id = (value: string | undefined) => (value && /^\d{1,9}$/.test(value) ? value : "1000");
  return [
    "run",
    "--rm",
    "--network",
    "none",
    "--entrypoint",
    "chown",
    "-v",
    `${LINUX_SHARED_VOLUME}:/shared`,
    runtime.image!,
    `${id(runtime.env?.PUID)}:${id(runtime.env?.PGID)}`,
    "/shared",
  ];
}

/**
 * Apps with `data.mounts` run as the runtime's uid:gid (see runArgs). A one-shot helper hands the
 * app's data volumes to that user so the container can still write /data.
 */
export function mountPrepArgs(layout: DockerLayout): string[] | undefined {
  if (effectiveBinds(layout).length === 0) return undefined;
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const volumes = volumeMounts(layout);
  const prepImage = isNodeRunner(layout.manifest)
    ? (resolvedContainerImage(requireRuntime(layout.manifest)) ?? helperImage())
    : helperImage();
  const args = ["run", "--rm", "--network", "none"];
  for (let i = 0; i < volumes.length; i++) args.push("-v", `${volumes[i]!.volume}:/v${i}`);
  args.push(
    "--entrypoint",
    "sh",
    prepImage,
    "-c",
    `chown -R ${uid}:${gid} ${volumes.map((_, i) => `/v${i}`).join(" ")}`,
  );
  return args;
}

/** Writes the rewritten compose file into the app's work dir and returns its path. */
export function writeComposeFile(layout: DockerLayout): string {
  const source = requireRuntime(layout.manifest).compose!;
  if (!layout.manifestDir) throw new Error("A compose app needs its manifest folder.");
  const doc = parseCompose(NodeFS.readFileSync(NodePath.join(layout.manifestDir, source), "utf8"));
  const service = requireRuntime(layout.manifest).service ?? composeServices(doc)[0]!;
  // Baserow's web service is a dedicated Firefox profile. Set its initial language,
  // leaving the database, custom compose defaults and existing profiles alone.
  if (layout.id === "catalog.baserow" && layout.installLocale && isRecord(doc.services)) {
    const browser = doc.services[service];
    if (
      isRecord(browser) &&
      isRecord(browser.environment) &&
      browser.environment.LANG === "zh_CN.UTF-8"
    ) {
      browser.environment = { ...browser.environment, LANG: posixLocale(layout.installLocale) };
    }
  }
  const text = rewriteCompose(doc, {
    appId: layout.id,
    service,
    port: requireRuntime(layout.manifest).port,
    memoryMb: layout.manifest.needs?.memory_mb,
    internal: isInternal(layout),
    publish: needsPublish(layout),
    ...(layout.sharedNetwork ? { externalNetwork: layout.sharedNetwork } : {}),
  });
  const dir = layout.workDir ?? layout.manifestDir;
  NodeFS.mkdirSync(dir, { recursive: true });
  const file = NodePath.join(dir, "pac-compose.yml");
  NodeFS.writeFileSync(file, text);
  return file;
}

export function composeArgs(layout: DockerLayout, ...command: string[]): string[] {
  const dir = layout.workDir ?? layout.manifestDir;
  const args = ["compose", "-p", composeProject(layout.slug)];
  if (dir) args.push("-f", NodePath.join(dir, "pac-compose.yml"));
  return [...args, ...command];
}

/** Container that serves the web UI for compose apps (compose v2 naming). */
export const composeContainer = (layout: DockerLayout) =>
  `${composeProject(layout.slug)}-${requireRuntime(layout.manifest).service ?? "web"}-1`;

export const uiContainer = (layout: DockerLayout) =>
  isCompose(layout) ? composeContainer(layout) : containerName(layout.slug);

export class DockerError extends Error {
  readonly result: ExecResult;
  readonly args: string[];
  constructor(args: string[], result: ExecResult) {
    super(
      `docker ${args.slice(0, 3).join(" ")} failed (${result.code}): ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
    );
    this.result = result;
    this.args = args;
  }
}

export interface ContainerHealth {
  status: string;
  oomKilled: boolean;
  restartCount: number;
}

export const helperImage = () => process.env.PAC_APPS_HELPER_IMAGE?.trim() || "busybox:1.36";
export const snapshotVolume = (volume: string) => `${volume}-snapshot`;

export interface SnapshotPlan {
  appId: string;
  volumes: string[];
  image: string;
}

// Admission budget for a local pull/build. Never block starting a cached image.
function localImageStore() {
  if (
    hostPlatform() !== "linux" ||
    (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith("unix:"))
  )
    return;
  return NodeFS.existsSync("/var/lib/docker") ? "/var/lib/docker" : "/";
}

function requireImageSpace() {
  const store = localImageStore();
  if (store) requireDiskSpace(store, 512 * 1024 ** 2);
}

export class DockerDriver {
  readonly exec: Exec;
  private readonly images = new ImageJobs();
  private readonly fetchImage: typeof fetch | undefined;
  private readonly pullImage: PullImage | undefined;
  private readonly warn: (message: string, meta?: Record<string, unknown>) => void;
  constructor(
    exec: Exec,
    warn?: (message: string, meta?: Record<string, unknown>) => void,
    fetchImage?: typeof fetch,
    pullImage?: PullImage,
  ) {
    this.exec = exec;
    this.fetchImage = fetchImage;
    this.pullImage = pullImage;
    this.warn = warn ?? (() => undefined);
  }

  private async must(args: string[], timeoutMs?: number, cwd?: string): Promise<ExecResult> {
    const result = await this.exec(args, {
      ...(timeoutMs ? { timeoutMs } : {}),
      ...(cwd ? { cwd } : {}),
    });
    if (result.code !== 0) throw new DockerError(args, result);
    return result;
  }

  async available(): Promise<boolean> {
    const result = await this.exec(["version", "--format", "{{.Server.Version}}"], {
      timeoutMs: 10_000,
    });
    return result.code === 0;
  }

  private async present(image: string) {
    return (await this.exec(["image", "inspect", image], { timeoutMs: 30_000 })).code === 0;
  }

  private registryImage(
    image: string,
    onProgress: (progress: PacProgress) => void,
    fallback: "pull" | "compose",
  ) {
    const timeoutMs = 40 * 60_000;
    return this.images.run(
      image,
      "registry",
      onProgress,
      async (report) => {
        if (await this.present(image)) return;
        requireImageSpace();
        report({ phase: "downloading" });
        if (!(await this.pullImage?.(image, report, { timeoutMs }))) return "fallback";
      },
      fallback === "pull" ? () => this.must(["pull", image], timeoutMs) : undefined,
    );
  }

  /**
   * Present, pulled, or built from the app folder's Dockerfile. `onProgress` hears the download:
   * bytes and speed for an App Center image, the phase alone for `docker pull` and builds.
   */
  async ensureImage(
    layout: DockerLayout,
    onProgress: (progress: PacProgress) => void = () => {},
  ): Promise<void> {
    const image = resolvedContainerImage(requireRuntime(layout.manifest));
    if (!image) return;
    const { catalogUrl, manifestDir } = layout;
    // A missing local tag means build the source that the user checked out.
    if (image.startsWith("localhost/pac-community/")) {
      const key = JSON.stringify(["local", manifestDir]);
      return this.images.run(image, key, onProgress, async (report) => {
        if (await this.present(image)) return;
        const dockerfile = manifestDir && NodePath.join(manifestDir, "Dockerfile");
        if (!manifestDir || !dockerfile || !NodeFS.existsSync(dockerfile))
          throw new Error(`Local image and Dockerfile missing for ${layout.id}`);
        requireImageSpace();
        report({ phase: "installing" });
        await this.must(buildArgs(image, manifestDir, dockerfile), 30 * 60_000);
      });
    }
    if (isCommunityAppId(layout.id)) {
      const key = JSON.stringify(["community", catalogUrl]);
      return this.images.run(image, key, onProgress, async (report) => {
        if (await this.present(image)) return;
        requireImageSpace();
        report({ phase: "installing" });
        await buildCommunityApp(image, catalogUrl, this.exec, this.fetchImage);
      });
    }
    if (catalogUrl) {
      const pinned = manifestDir ? readImageRelease(manifestDir) : undefined;
      const release = pinned?.image === image ? pinned : await layout.resolveImageRelease?.();
      if (release && release.image === image) {
        const key = JSON.stringify([
          "archive",
          catalogUrl,
          release.sha256,
          release.size,
          release.ids.toSorted(),
        ]);
        return this.images.run(image, key, onProgress, async (report) => {
          if (await hasPublishedImage(release, this.exec)) return;
          // The expanded layers and Docker's own staging files coexist during
          // import. Keep the reservation until load finishes, across app jobs.
          const store = localImageStore();
          const releaseSpace = store
            ? claimDiskSpace(store, Math.max(512 * 1024 ** 2, release.size * 8))
            : undefined;
          try {
            await loadPublishedImage(release, catalogUrl, this.exec, this.fetchImage, report);
          } finally {
            releaseSpace?.();
          }
        });
      }
    }
    if (layout.resolveImageRelease && image.startsWith("ghcr.io/pac/")) {
      if (await this.present(image)) return;
      throw new Error(`No verified App Center archive for ${layout.id} ${layout.manifest.version}`);
    }
    const buildKey = manifestDir && JSON.stringify(["build", manifestDir]);
    const building = buildKey && this.images.join(image, buildKey, onProgress);
    if (building) return building;
    try {
      await this.registryImage(image, onProgress, "pull");
    } catch (error) {
      if (!(error instanceof DockerError) || error.args[0] !== "pull" || !manifestDir || !buildKey)
        throw error;
      const dockerfile = NodePath.join(manifestDir, "Dockerfile");
      if (!NodeFS.existsSync(dockerfile)) throw error;
      await this.images.run(image, buildKey, onProgress, async (report) => {
        report({ phase: "installing" });
        await this.must(buildArgs(image, manifestDir, dockerfile), 30 * 60_000);
      });
    }
  }

  /** Lets the runtime's own container reach the app on its network. */
  private async joinRuntime(layout: DockerLayout): Promise<void> {
    if (!layout.runtimeContainer || layout.sharedNetwork !== undefined) return;
    const connect = await this.exec([
      "network",
      "connect",
      appNetwork(layout),
      layout.runtimeContainer,
    ]);
    if (connect.code !== 0 && !/already exists|already attached/i.test(connect.stderr)) {
      throw new DockerError(["network", "connect"], connect);
    }
  }

  private readComposeImages(layout: DockerLayout): string[] {
    const source = requireRuntime(layout.manifest).compose;
    if (!source || !layout.manifestDir) return [];
    try {
      const doc = parseCompose(
        NodeFS.readFileSync(NodePath.join(layout.manifestDir, source), "utf8"),
      );
      return composeImages(doc);
    } catch {
      return [];
    }
  }

  /** Never reuse an old open network on a retry, restart or upgrade. */
  private async checkIsolation(layout: DockerLayout, allowMissing = false): Promise<void> {
    if (!requiresIsolation(layout)) return;
    if (!isInternal(layout)) throw new Error(ISOLATION_UNAVAILABLE);
    const result = await this.exec([
      "network",
      "inspect",
      "--format",
      "{{.Internal}}",
      appNetwork(layout),
    ]);
    if (result.code === 0 && result.stdout.trim() === "true") return;
    // Compose can create the network, as can start() when the container no longer exists.
    if (
      allowMissing &&
      result.code !== 0 &&
      /no such network|network .* not found/i.test(result.stderr)
    )
      return;
    throw new Error(ISOLATION_UNAVAILABLE);
  }

  async create(
    layout: DockerLayout,
    onProgress: (progress: PacProgress) => void = () => {},
  ): Promise<void> {
    if (isCompose(layout)) {
      await this.checkIsolation(layout, true);
      writeComposeFile(layout);
      if (this.pullImage) {
        const images = this.readComposeImages(layout);
        for (const image of images) {
          if (image.startsWith("-") || image.includes("$")) continue;
          try {
            await this.registryImage(image, onProgress, "compose");
          } catch (error) {
            // Compose can still resolve a platform or registry credential on its own.
            if (!(error instanceof DockerError) || error.args[0] !== "pull") throw error;
          }
        }
      }
      onProgress({ phase: "starting" });
      await this.must(
        composeArgs(layout, "up", "-d", "--remove-orphans"),
        30 * 60_000,
        layout.manifestDir,
      );
      await this.joinRuntime(layout);
      return;
    }
    if (requiresIsolation(layout) && !isInternal(layout)) throw new Error(ISOLATION_UNAVAILABLE);
    const network = networkCreateArgs(layout);
    if (network) {
      const created = await createNetwork(this.exec, network, async () => {
        if (layout.runtimeContainer || (layout.platform ?? hostPlatform()) !== "linux") return [];
        return localSubnets(this.exec, dockerExec("ip"));
      });
      if (created.code !== 0) {
        if (!/already exists/i.test(created.stderr)) throw new DockerError(network, created);
        await this.checkIsolation(layout);
      }
    }
    for (const mount of volumeMounts(layout)) {
      await this.must(["volume", "create", "--label", `pac.app=${layout.id}`, mount.volume]);
    }
    await this.ensureImage(layout, onProgress);
    onProgress({ phase: "starting" });
    await this.prepareSharedFolder(layout);
    await this.prepareMounts(layout);
    // A stale container with the same name (e.g. a failed install) is replaced.
    await this.exec(["rm", "-f", containerName(layout.slug)]);
    await this.must(runArgs(layout), 5 * 60_000);
    await this.joinRuntime(layout);
  }

  async start(layout: DockerLayout): Promise<void> {
    await this.checkIsolation(layout, true);
    if (isCompose(layout)) {
      writeComposeFile(layout);
      await this.must(composeArgs(layout, "up", "-d"), 10 * 60_000, layout.manifestDir);
      await this.joinRuntime(layout);
      return;
    }
    const result = await this.exec(["start", containerName(layout.slug)], {
      timeoutMs: 5 * 60_000,
    });
    if (result.code !== 0) {
      if (/no such container/i.test(result.stderr)) {
        await this.create(layout);
        return;
      }
      throw new DockerError(["start"], result);
    }
    await this.joinRuntime(layout);
  }

  async stop(layout: DockerLayout): Promise<void> {
    if (isCompose(layout)) {
      await this.must(composeArgs(layout, "stop"), 5 * 60_000, layout.manifestDir);
      return;
    }
    const result = await this.exec(["stop", "-t", "10", containerName(layout.slug)], {
      timeoutMs: 120_000,
    });
    if (result.code !== 0 && !/no such container/i.test(result.stderr))
      throw new DockerError(["stop"], result);
  }

  async remove(layout: DockerLayout, deleteData: boolean): Promise<void> {
    if (layout.runtimeContainer && layout.sharedNetwork === undefined) {
      await this.exec(["network", "disconnect", "-f", appNetwork(layout), layout.runtimeContainer]);
    }
    if (isCompose(layout)) {
      await this.must(
        composeArgs(layout, "down", ...(deleteData ? ["-v"] : [])),
        5 * 60_000,
        layout.manifestDir,
      );
      if (deleteData)
        for (const volume of await this.volumes(layout).catch(() => []))
          await this.exec(["volume", "rm", "-f", snapshotVolume(volume)]);
      return;
    }
    await this.exec(["rm", "-f", containerName(layout.slug)], { timeoutMs: 120_000 });
    if (layout.sharedNetwork === undefined)
      await this.exec(["network", "rm", networkName(layout.slug)]);
    if (deleteData) {
      for (const mount of volumeMounts(layout)) {
        await this.exec(["volume", "rm", "-f", mount.volume]);
        await this.exec(["volume", "rm", "-f", snapshotVolume(mount.volume)]);
      }
    }
  }

  /** "running" | "exited" | "created" | ... or undefined when there is no container. */
  /** Verify the whole Compose project. A stopped UI alone can leave a worker consuming CPU. */
  async stopStatus(layout: DockerLayout): Promise<string | undefined> {
    if (!isCompose(layout)) return this.status(layout, true);
    const result = await this.exec(
      [
        "ps",
        "-a",
        "--filter",
        `label=com.docker.compose.project=${composeProject(layout.slug)}`,
        "--format",
        "{{.State}}",
      ],
      { timeoutMs: 15_000 },
    );
    if (result.code !== 0) return undefined;
    const states = result.stdout.trim().split(/\s+/).filter(Boolean);
    if (!states.length) return "missing";
    if (states.includes("running")) return "running";
    return states.find((state) => !["exited", "created", "dead"].includes(state)) ?? "exited";
  }

  async status(layout: DockerLayout, reportMissing = false): Promise<string | undefined> {
    const result = await this.exec(["inspect", "-f", "{{.State.Status}}", uiContainer(layout)], {
      timeoutMs: 15_000,
    });
    if (result.code !== 0) {
      return reportMissing && /no such (object|container)/i.test(result.stderr)
        ? "missing"
        : undefined;
    }
    return result.stdout.trim() || undefined;
  }

  async health(layouts: readonly DockerLayout[]): Promise<Map<string, ContainerHealth>> {
    const health = new Map<string, ContainerHealth>();
    if (layouts.length === 0) return health;
    const ids = new Map(layouts.map((layout) => [uiContainer(layout), layout.id]));
    const args = [
      "inspect",
      "-f",
      "{{.Name}} {{.State.Status}} {{.State.OOMKilled}} {{.RestartCount}}",
      "--type",
      "container",
      ...ids.keys(),
    ];
    const result = await this.exec(args, { timeoutMs: 15_000 });
    // Docker omits missing containers from stdout and exits nonzero even for partial success.
    if (result.code !== 0 && !/no such (object|container)/i.test(result.stderr)) {
      throw new DockerError(args, result);
    }
    for (const line of result.stdout.split("\n")) {
      const match = /^\/?(\S+) (\S+) (true|false) (\d+)$/.exec(line.trim());
      if (!match) continue;
      const id = ids.get(match[1]!);
      if (id) {
        health.set(id, {
          status: match[2]!,
          oomKilled: match[3] === "true",
          restartCount: Number(match[4]),
        });
      }
    }
    return health;
  }

  /** host:port the container port is published on (127.0.0.1 only). */
  async publishedAddress(layout: DockerLayout): Promise<string | undefined> {
    const result = await this.exec(
      ["port", uiContainer(layout), `${requireRuntime(layout.manifest).port}/tcp`],
      { timeoutMs: 15_000 },
    );
    if (result.code !== 0) return undefined;
    const line = result.stdout
      .split("\n")
      .map((value) => value.trim())
      .find((value) => value.length > 0);
    if (!line) return undefined;
    return line.replace(/^0\.0\.0\.0:/, "127.0.0.1:").replace(/^\[::\]:/, "127.0.0.1:");
  }

  /** The container's address on its own (internal) network. */
  async networkAddress(layout: DockerLayout): Promise<string | undefined> {
    const network = appNetwork(layout);
    const result = await this.exec(
      [
        "inspect",
        "-f",
        `{{with index .NetworkSettings.Networks "${network}"}}{{.IPAddress}}{{end}}`,
        uiContainer(layout),
      ],
      { timeoutMs: 15_000 },
    );
    const address = result.code === 0 ? result.stdout.trim() : "";
    return /^[\d.]+$/.test(address) ? address : undefined;
  }

  async logs(layout: DockerLayout, tail: number): Promise<string[]> {
    const args = isCompose(layout)
      ? composeArgs(layout, "logs", "--no-color", "--tail", String(tail))
      : ["logs", "--tail", String(tail), containerName(layout.slug)];
    const result = await this.exec(args, {
      timeoutMs: 30_000,
      ...(layout.manifestDir ? { cwd: layout.manifestDir } : {}),
    });
    if (result.code !== 0) throw new DockerError(args, result);
    return `${result.stdout}${result.stderr}`
      .split("\n")
      .filter((line) => line.length > 0)
      .slice(-tail);
  }

  /** The app's data volumes. */
  async volumes(layout: DockerLayout): Promise<string[]> {
    if (!isCompose(layout)) return volumeMounts(layout).map((mount) => mount.volume);
    const result = await this.must(
      [
        "volume",
        "ls",
        "-q",
        "--filter",
        `label=com.docker.compose.project=${composeProject(layout.slug)}`,
      ],
      30_000,
    );
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }

  /** Resolve both backup and restore prerequisites while the old app is still available. */
  async prepareSnapshot(
    layout: DockerLayout,
    onProgress: (progress: PacProgress) => void,
  ): Promise<SnapshotPlan> {
    const volumes = await this.volumes(layout);
    const image = helperImage();
    if (volumes.length) await this.registryImage(image, onProgress, "pull");
    return { appId: layout.id, volumes, image };
  }

  private async copyVolume(from: string, to: string, image: string) {
    await this.must(
      [
        "run",
        "--rm",
        "--pull=never",
        "--network",
        "none",
        "-v",
        `${from}:/from:ro`,
        "-v",
        `${to}:/to`,
        image,
        "sh",
        "-c",
        "find /to -mindepth 1 -delete && cp -a /from/. /to/",
      ],
      30 * 60_000,
    );
  }

  /** Copies every data volume to <volume>-snapshot (one snapshot, the one before the last upgrade). */
  async snapshot(plan: SnapshotPlan, version: string): Promise<void> {
    for (const volume of plan.volumes) {
      await this.exec(["volume", "rm", "-f", snapshotVolume(volume)]);
      await this.must([
        "volume",
        "create",
        "--label",
        `pac.app=${plan.appId}`,
        "--label",
        `pac.snapshot.version=${version}`,
        snapshotVolume(volume),
      ]);
      await this.copyVolume(volume, snapshotVolume(volume), plan.image);
    }
  }

  async restore(plan: SnapshotPlan): Promise<void> {
    for (const volume of plan.volumes)
      await this.copyVolume(snapshotVolume(volume), volume, plan.image);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.exec(["rm", "-f", to]);
    await this.must(["rename", from, to]);
  }

  async removeContainer(name: string): Promise<void> {
    await this.exec(["rm", "-f", name], { timeoutMs: 120_000 });
  }

  async stopContainer(name: string): Promise<void> {
    const result = await this.exec(["stop", "-t", "10", name], { timeoutMs: 120_000 });
    if (result.code !== 0 && !/no such container/i.test(result.stderr))
      throw new DockerError(["stop"], result);
  }

  async startContainer(layout: DockerLayout): Promise<void> {
    await this.checkIsolation(layout);
    await this.must(["start", containerName(layout.slug)], 5 * 60_000);
  }

  /** Runs the (new) app container under its usual name; the old one has been renamed away. */
  /** Linux apps: the shared folder exists and their user can write to it. */
  private async prepareSharedFolder(layout: DockerLayout): Promise<void> {
    const args = sharedFolderArgs(layout);
    if (!args) return;
    await this.exec(["volume", "create", "--label", "pac.shared=linux", LINUX_SHARED_VOLUME]);
    // Not fatal: the program still runs, it just cannot save into the shared folder.
    await this.exec(args, { timeoutMs: 60_000 });
  }

  /**
   * Apps with data.mounts: create the host folders (as the runtime user, so a missing path in the
   * bind would be docker's error, not a root-owned surprise) and hand the data volumes to the
   * uid/gid the container will run as. Runs on install, first start, and upgrade.
   */
  private async prepareMounts(layout: DockerLayout): Promise<void> {
    const userBinds = mountBinds(layout);
    const codeBinds = runnerBinds(layout);
    const binds = [...userBinds, ...codeBinds];
    if (binds.length === 0) return;
    // mkdir still uses the in-runtime path — this process lives inside runtimeContainer.
    for (const bind of userBinds) NodeFS.mkdirSync(bind.host, { recursive: true });
    layout.resolvedMountBinds = binds;
    if (layout.runtimeContainer) {
      // Bind sources are resolved by the host daemon: translate the in-runtime paths through the
      // runtime container's own mounts. Whatever cannot be translated is skipped, not fatal.
      const inspected = await this.exec([
        "inspect",
        "--format",
        "{{json .Mounts}}",
        layout.runtimeContainer,
      ]);
      let mounts: { Destination?: string; Source?: string }[] = [];
      if (inspected.code === 0) {
        try {
          const parsed: unknown = JSON.parse(inspected.stdout);
          if (Array.isArray(parsed)) mounts = parsed;
        } catch {
          /* fall through: mounts stays empty, every bind is skipped */
        }
      }
      const resolved: BindMount[] = [];
      for (const bind of binds) {
        const source = inspected.code === 0 ? hostBindSource(bind.host, mounts) : null;
        if (source === null)
          this.warn("PAC app mount skipped: path not visible to the host docker daemon", {
            app: layout.id,
            path: bind.host,
          });
        else
          resolved.push({
            host: source,
            path: bind.path,
            ...(bind.readonly ? { readonly: true } : {}),
          });
      }
      layout.resolvedMountBinds = resolved;
    }
    if (layout.resolvedMountBinds.length === 0) return;
    const args = mountPrepArgs(layout);
    for (const mount of volumeMounts(layout))
      await this.exec(["volume", "create", "--label", `pac.app=${layout.id}`, mount.volume]);
    // Not fatal: the app still runs, /data may just be read-only for it.
    if (args) await this.exec(args, { timeoutMs: 60_000 });
  }

  async runNew(layout: DockerLayout): Promise<void> {
    await this.checkIsolation(layout);
    await this.ensureImage(layout);
    await this.prepareSharedFolder(layout);
    await this.prepareMounts(layout);
    await this.exec(["rm", "-f", containerName(layout.slug)]);
    await this.must(runArgs(layout), 5 * 60_000);
    await this.joinRuntime(layout);
  }

  async composePull(
    layout: DockerLayout,
    onProgress: (progress: PacProgress) => void = () => {},
  ): Promise<void> {
    requireImageSpace();
    writeComposeFile(layout);
    onProgress({ phase: "downloading" });
    if (this.pullImage) {
      const images = this.readComposeImages(layout);
      if (images.length > 0) {
        let allPulled = true;
        for (const image of images) {
          const ok = await this.pullImage(image, onProgress, { timeoutMs: 40 * 60_000 });
          if (!ok) {
            allPulled = false;
            break;
          }
        }
        if (allPulled) return;
      }
    }
    await this.must(composeArgs(layout, "pull"), 30 * 60_000, layout.manifestDir);
  }

  async composeUp(layout: DockerLayout): Promise<void> {
    await this.checkIsolation(layout, true);
    writeComposeFile(layout);
    await this.must(
      composeArgs(layout, "up", "-d", "--remove-orphans"),
      30 * 60_000,
      layout.manifestDir,
    );
    await this.joinRuntime(layout);
  }
}
