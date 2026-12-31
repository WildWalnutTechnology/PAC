// oxlint-disable effecttsgo/node-builtin-import -- This build step shells out to the Go toolchain.
/**
 * Configure a distinct name, application ID, link scheme, device service and update feed
 * so PAC can coexist with the upstream and earlier PAC apps.
 * `PAC_PRODUCT=0` builds the upstream app unchanged.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import desktopLanguages from "../native/gt.config.json" with { type: "json" };
import { readPacDesktopVersion } from "./desktop-version.ts";

export const PAC_DESKTOP_APP_ID = "com.personalagentcomputer.pac";
// The updater, native service and staging hooks look up Pac.app, Pac.exe and pac/Pac.
export const PAC_DESKTOP_PRODUCT_NAME = "Pac";
const PAC_DISPLAY_NAME = "PAC";
export const PAC_DESKTOP_LINUX_EXECUTABLE_NAME = "pac";
const PAC_DESKTOP_AUTHOR = { name: "PAC", email: "support@pac.computer" };
export const PAC_DESKTOP_MAINTAINER = `${PAC_DESKTOP_AUTHOR.name} <${PAC_DESKTOP_AUTHOR.email}>`;
export const PAC_DESKTOP_SYNOPSIS = "Personal Agent Computer desktop app";
export const PAC_DESKTOP_DMG_BACKGROUND_SVG = "clients/scripts/assets/dmg-background-pac.svg";
export const PAC_DESKTOP_NSIS_INCLUDE = "clients/scripts/assets/installer-pac.nsh";
export const PAC_DESKTOP_STAGED_NSIS_INCLUDE = "apps/desktop/resources/installer-pac.nsh";
/** One icon for every channel, rendered by clients/scripts/export-pac-icons.mjs. */
export const PAC_DESKTOP_ICON_ASSETS = {
  macIconPng: "t3/assets/pac/pac-macos-1024.png",
  linuxIconPng: "t3/assets/pac/pac-universal-1024.png",
  windowsIconIco: "t3/assets/pac/pac-windows.ico",
} as const;
/**
 * Each platform and architecture has its own feed on R2 (`pac-runtime/pac-app-<os>-<arch>/`),
 * packaged by the desktop artifact builder.
 */
export const pacUpdateFeedUrl = (
  platform: PacDesktopBuildInput["platform"],
  arch: "arm64" | "x64",
): string => `https://www.pac.computer/runtime/pac-app-${platform}-${arch}/`;

/** Packaged builds claim only `pac`; `pac-dev` belongs to the dev App (clients/native/scripts/electron-launcher.mjs). */
export const PAC_DESKTOP_SCHEMES = ["pac"] as const;

/**
 * Upper bound on files in PAC's Windows win-unpacked payload. Upstream allows 80. With pac-node.exe
 * and PAC's added dependencies the 0.1.22 build had 111, and 0.1.29 had 145 (77 of them in
 * resources/server-compile-cache). The bound still catches a node_modules tree left unpacked,
 * which adds thousands; the error names the largest directories.
 */
export const PAC_WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT = 192;

const GO_OS = { mac: "darwin", linux: "linux", win: "windows" } as const;
const GO_ARCH = { arm64: "arm64", x64: "amd64" } as const;

export interface PacDesktopBuildInput {
  readonly platform: keyof typeof GO_OS;
  readonly arch: string;
  readonly version: string;
  readonly repoRoot: string;
  /** The machine the build runs on. */
  readonly hostPlatform: NodeJS.Platform;
}

export const isPacDesktopBuild = (): boolean => process.env.PAC_PRODUCT !== "0";

/** Only upstream builds without an explicit version fall back to the source version. */
export function desktopBuildVersion(repoRoot: string, explicitVersion: string | undefined) {
  return explicitVersion ?? (isPacDesktopBuild() ? readPacDesktopVersion(repoRoot) : undefined);
}

const PAC_MAC_DEVICE_RESOURCE = "pac/Pac";
const PAC_MAC_DEVICE_SIGNING_ID = process.env.PAC_MAC_TRIAL === "1"
  ? `${PAC_DESKTOP_APP_ID}.trial.device`
  : `${PAC_DESKTOP_APP_ID}.device`;
const PAC_MAC_SCREEN_HELPER = "Helpers/pac-screen-volc";
const PAC_MAC_SCREEN_SIGNING_ID = `${PAC_DESKTOP_APP_ID}.screen-volc`;

/** Electron signs every Mach-O again. Without an explicit identifier it uses the filename. */
export function pacMacFileSignOptions<T extends { additionalArguments?: string[] }>(
  app: string,
  file: string,
  options: T,
) {
  const relative = NodePath.posix.relative(NodePath.posix.resolve(app, "Contents"), file);
  const identifier =
    relative === `Resources/${PAC_MAC_DEVICE_RESOURCE}`
      ? PAC_MAC_DEVICE_SIGNING_ID
      : relative === PAC_MAC_SCREEN_HELPER
        ? PAC_MAC_SCREEN_SIGNING_ID
        : undefined;
  if (!identifier) return options;
  return {
    ...options,
    additionalArguments: [...(options.additionalArguments ?? []), "--identifier", identifier],
  };
}

/** Install only the H.264 helper's dependencies, before Electron signs the bundle. */
export function stagePacMacRtc(appOutDir: string, sdk = process.env.PAC_VOLC_MACOS_SDK?.trim()) {
  if (!sdk || !isPacDesktopBuild()) return;
  const contents = NodePath.join(appOutDir, `${PAC_DESKTOP_PRODUCT_NAME}.app`, "Contents");
  const device = NodePath.join(contents, "Resources", PAC_MAC_DEVICE_RESOURCE);
  const archs = (path: string) =>
    NodeChildProcess.execFileSync("xcrun", ["lipo", "-archs", path], { encoding: "utf8" }).trim();
  if (archs(device) !== "arm64") return;
  const helper = NodePath.join(contents, PAC_MAC_SCREEN_HELPER);
  NodeFS.mkdirSync(NodePath.dirname(helper), { recursive: true });
  NodeChildProcess.execFileSync(
    "xcrun",
    [
      "clang",
      "-arch",
      "arm64",
      "-mmacosx-version-min=12.0",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-fobjc-arc",
      "-fblocks",
      "-isystem",
      NodePath.join(sdk, "VolcEngineRTC.framework/Headers/objc"),
      "-F",
      sdk,
      "-framework",
      "AppKit",
      "-framework",
      "VolcEngineRTC",
      "-Wl,-rpath,@executable_path/../Frameworks",
      NodePath.resolve(
        import.meta.dirname,
        "../../shared/pac-node/internal/screenrtc/native/volc.m",
      ),
      "-o",
      helper,
    ],
    { stdio: "inherit" },
  );
  const sign = (path: string, args: string[] = []) => {
    NodeChildProcess.execFileSync("codesign", ["--force", "--sign", "-", ...args, path]);
    NodeChildProcess.execFileSync("codesign", ["--verify", "--strict", path]);
  };
  for (const name of [
    "VolcEngineRTC.framework",
    "RTCFFmpeg.framework",
    "libbytenn.dylib",
    "libbytevc0.dylib",
  ]) {
    const dest = NodePath.join(contents, "Frameworks", name);
    NodeFS.cpSync(NodePath.join(sdk, name), dest, {
      recursive: true,
      verbatimSymlinks: true,
      // Screen sharing uses encoded video only. Exclude the camera effects and
      // audio models, retaining the vendor's privacy manifest and Info.plist.
      filter: (path) =>
        !["Headers", "Modules", "_CodeSignature", "basic_beauty", "AUDIO_MODEL"].includes(
          NodePath.basename(path),
        ),
    });
    const binary = NodeFS.realpathSync(
      name.endsWith(".framework")
        ? NodePath.join(dest, NodePath.basename(name, ".framework"))
        : dest,
    );
    const frameworks = NodeFS.realpathSync(NodePath.dirname(dest));
    if (!binary.startsWith(frameworks + NodePath.sep)) {
      throw new Error(`Expected a self-contained RTC framework: ${name}`);
    }
    if (archs(binary) !== "arm64") {
      NodeChildProcess.execFileSync("xcrun", ["lipo", binary, "-thin", "arm64", "-output", binary]);
    }
    NodeFS.chmodSync(binary, 0o755);
    sign(dest);
  }
  sign(helper, ["--identifier", PAC_MAC_SCREEN_SIGNING_ID]);
}

/**
 * How pac-node is compiled for a target. macOS needs cgo (屏幕与键鼠 calls CoreGraphics), which
 * only a Mac host can compile; built elsewhere the macOS binary answers "built without screen
 * support". Linux and Windows stay static.
 */
export const pacNodeCgo = (goOs: string, host: NodeJS.Platform): "0" | "1" =>
  goOs === "darwin" && host === "darwin" ? "1" : "0";

export function pacNodeBuildEnv(
  goOs: string,
  goArch: string,
  host: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const cgo = pacNodeCgo(goOs, host);
  const base = { ...env, GOOS: goOs, GOARCH: goArch, CGO_ENABLED: cgo };
  if (cgo === "0") return base;
  // Match the standalone node. cgo flags also put the deployment target in Go's build cache key.
  const minimum = env.MACOSX_DEPLOYMENT_TARGET || "12.0";
  const flag = `-mmacosx-version-min=${minimum}`;
  return {
    ...base,
    MACOSX_DEPLOYMENT_TARGET: minimum,
    CGO_CFLAGS: `${env.CGO_CFLAGS || "-O2 -g"} ${flag}`,
    CGO_LDFLAGS: `${env.CGO_LDFLAGS || "-O2 -g"} ${flag}`,
  };
}

/** The Mac helper gets the same identifier in local builds and in the final signed bundle. */
export function buildPacNode(input: PacDesktopBuildInput): string {
  const goArch = GO_ARCH[input.arch as keyof typeof GO_ARCH];
  if (goArch === undefined) {
    throw new Error(`pac-node has no build for the ${input.arch} desktop architecture.`);
  }
  const goOs = GO_OS[input.platform];
  // pac-node lives under shared/pac-node at the PAC repository root (`input.repoRoot`).
  const pacNodeDir = NodePath.join(input.repoRoot, "shared", "pac-node");
  const output = NodePath.join(
    pacNodeDir,
    "dist",
    goOs === "darwin"
      ? NodePath.join(`darwin-${goArch}`, PAC_DESKTOP_PRODUCT_NAME)
      : `pac-node-${goOs}-${goArch}${goOs === "windows" ? ".exe" : ""}`,
  );
  const versionPackage = "github.com/wuzihuang/pac/pac-node/internal/version";
  const ldflags = [`-s -w -X ${versionPackage}.Version=${input.version}`];
  // OpenSSH and Task Scheduler can launch this helper without Electron's spawn options.
  if (goOs === "windows") ldflags.push("-H=windowsgui");
  if (goOs === "darwin")
    ldflags.push(`-X ${versionPackage}.CommandName=${PAC_DESKTOP_PRODUCT_NAME}`);
  NodeChildProcess.execFileSync(
    "go",
    ["build", "-ldflags", ldflags.join(" "), "-o", output, "./cmd/pac-node"],
    {
      cwd: pacNodeDir,
      stdio: "inherit",
      env: pacNodeBuildEnv(goOs, goArch, input.hostPlatform, process.env),
    },
  );
  if (!NodeFS.existsSync(output)) throw new Error(`go build did not produce ${output}.`);
  if (goOs === "windows") {
    // PE optional header, Subsystem = IMAGE_SUBSYSTEM_WINDOWS_GUI.
    const header = Buffer.alloc(1024);
    const fd = NodeFS.openSync(output, "r");
    try {
      NodeFS.readSync(fd, header);
    } finally {
      NodeFS.closeSync(fd);
    }
    const pe = header.readUInt32LE(0x3c);
    if (header.readUInt32LE(pe) !== 0x4550 || header.readUInt16LE(pe + 24 + 68) !== 2) {
      throw new Error("The bundled Windows pac-node must not open a console.");
    }
  }
  if (goOs === "darwin" && input.hostPlatform === "darwin") {
    NodeChildProcess.execFileSync(
      "codesign",
      [
        "--force",
        "--sign",
        process.env.PAC_NODE_CODESIGN_IDENTITY?.trim() || "-",
        "--identifier",
        PAC_MAC_DEVICE_SIGNING_ID,
        output,
      ],
      { stdio: "inherit" },
    );
  }
  return output;
}

/**
 * Copies the BOTS page's app into the bundled client (see clients/native/src/pac/bundledBotUi.ts).
 * `PAC_OPENMAUSBOT_UI` takes a build made elsewhere; else it is built from the submodule. False
 * without either: the App then loads the app from each computer, as before.
 */
export function stagePacBotUi(repoRoot: string, clientDir: string): boolean {
  const target = NodePath.join(clientDir, "pac-omb-ui", "assets");
  const prebuilt = process.env.PAC_OPENMAUSBOT_UI?.trim();
  let source = prebuilt;
  if (!source) {
    if (!NodeFS.existsSync(NodePath.join(repoRoot, "clients/openmausbot/upstream/package.json"))) {
      return false;
    }
    source = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-bot-ui-"));
    NodeChildProcess.execFileSync(
      "bash",
      [NodePath.join(repoRoot, "clients/openmausbot/build-ui.sh"), source],
      {
        stdio: "inherit",
      },
    );
  }
  if (!NodeFS.existsSync(NodePath.join(source, "pac-build.json"))) {
    throw new Error(`${source} is not a PAC build of the Bot app (no pac-build.json).`);
  }
  if (prebuilt) {
    NodeChildProcess.execFileSync(
      process.execPath,
      [NodePath.join(import.meta.dirname, "../openmausbot/check-ui.mjs"), source],
      { stdio: "pipe" },
    );
  }
  NodeFS.rmSync(target, { recursive: true, force: true });
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
  NodeFS.cpSync(NodePath.join(source, "assets"), target, { recursive: true });
  // An older ACO page can have just one stylesheet slot. Its desktop override
  // needs every style from this build, in order, before it can swap the JS too.
  let html = NodeFS.readFileSync(NodePath.join(source, "index.html"), "utf8");
  const stylesheet = /<link\b[^>]*rel="stylesheet"[^>]*href="\.\/assets\/([\w.-]+\.css)"[^>]*>/g;
  const styles = [...html.matchAll(stylesheet)];
  if (styles.length > 1) {
    const css = styles
      .map((match) => NodeFS.readFileSync(NodePath.join(target, match[1]!), "utf8"))
      .join("\n");
    const hash = NodeCrypto.createHash("sha256").update(css).digest("hex").slice(0, 16);
    const name = `index-${hash}.css`;
    NodeFS.writeFileSync(NodePath.join(target, name), css);
    html = html.replace(stylesheet, (tag, file, offset) =>
      offset === styles[0]!.index ? tag.replace(file, name) : "",
    );
  }
  NodeFS.writeFileSync(NodePath.join(target, "..", "index.html"), html);
  return true;
}

const renameProduct = (value: unknown): unknown =>
  typeof value === "string" ? value.replaceAll("T3 Code", PAC_DISPLAY_NAME) : value;

export function applyPacDesktopProduct(
  buildConfig: Record<string, unknown>,
  input: {
    readonly platform: PacDesktopBuildInput["platform"];
    readonly repoRoot: string;
    readonly pacNodePath: string;
    readonly updateArch?: "arm64" | "x64" | undefined;
  },
): Record<string, unknown> {
  const windowsRtc =
    input.platform === "win" && input.updateArch === "x64"
      ? process.env.PAC_WINDOWS_RTC_DIR
      : undefined;
  const preview = process.env.PAC_MAC_PREVIEW === "1";
  const trial = process.env.PAC_MAC_TRIAL === "1";
  const previewSha = process.env.GITHUB_SHA ?? "";
  if (
    trial &&
    (preview ||
      input.platform !== "mac" ||
      input.updateArch !== undefined ||
      process.env.ARCH !== "arm64" ||
      process.env.GITHUB_ACTIONS !== "true" ||
      process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      !/^refs\/heads\/(feat|fix|ci|chore|refactor)\//.test(process.env.GITHUB_REF ?? "") ||
      !/^[a-f0-9]{40}$/.test(previewSha))
  ) {
    throw new Error("Mac trials require a manual, non-publishing ARM64 feature build.");
  }
  if (
    preview &&
    (input.platform !== "mac" ||
      input.updateArch !== "arm64" ||
      process.env.GITHUB_REF !== "refs/heads/main" ||
      !/^[a-f0-9]{40}$/.test(previewSha))
  ) {
    throw new Error("Mac previews require a signed arm64 build from main.");
  }
  const displayName = trial ? "PAC Trial" : preview ? "PAC Preview" : PAC_DISPLAY_NAME;
  const protocols = [
    { name: displayName, schemes: trial ? ["pac-trial"] : preview ? ["pac-dev"] : [...PAC_DESKTOP_SCHEMES] },
  ];
  const metadata = buildConfig.extraMetadata;
  const next: Record<string, unknown> = {
    ...buildConfig,
    // Chromium uses region-qualified resource names for English and Simplified Chinese.
    electronLanguages: [desktopLanguages.defaultLocale, ...desktopLanguages.locales].map((locale) =>
      locale === "en" ? "en-US" : locale === "zh" ? "zh-CN" : locale,
    ),
    appId: trial ? `${PAC_DESKTOP_APP_ID}.trial` : preview ? `${PAC_DESKTOP_APP_ID}.preview` : PAC_DESKTOP_APP_ID,
    productName: displayName,
    executableName:
      input.platform === "linux" ? PAC_DESKTOP_LINUX_EXECUTABLE_NAME : PAC_DESKTOP_PRODUCT_NAME,
    extraMetadata: {
      ...(typeof metadata === "object" && metadata !== null ? metadata : {}),
      description: PAC_DESKTOP_SYNOPSIS,
      homepage: "https://www.pac.computer",
      author: PAC_DESKTOP_AUTHOR,
      // Electron also uses the packaged productName for Keychain on macOS.
      productName: displayName,
    },
    artifactName: "Pac-${version}-${arch}.${ext}",
    publish: input.updateArch
      ? {
          provider: "generic",
          // Keep the ZIP manifest for validation without pointing previews at a live update feed.
          url: preview
            ? "https://preview.invalid/"
            : pacUpdateFeedUrl(input.platform, input.updateArch),
          channel: "latest",
          useMultipleRangeRequest: false,
        }
      : null,
    ...(input.platform === "mac" && input.updateArch ? { forceCodeSigning: true } : {}),
    extraResources: [
      ...((buildConfig.extraResources as ReadonlyArray<unknown> | undefined) ?? []),
      {
        from: input.pacNodePath,
        to:
          input.platform === "mac"
            ? PAC_MAC_DEVICE_RESOURCE
            : `pac/pac-node${input.platform === "win" ? ".exe" : ""}`,
      },
      ...(windowsRtc ? [{ from: windowsRtc, to: "pac/rtc" }] : []),
      // Include the scripts and templates resolved relative to SKILL.md.
      {
        from: NodePath.join(input.repoRoot, "aco", "skills", "pac-create-app"),
        to: "pac/skills/pac-create-app",
      },
      ...(input.platform === "linux"
        ? []
        : [
            {
              from: NodePath.join(
                input.repoRoot,
                "aco",
                "skills",
                "pac-remote-computer",
                "SKILL.md",
              ),
              to: "pac/skills/pac-remote-computer/SKILL.md",
            },
          ]),
      ...(input.platform === "mac" && !trial
        ? [
            {
              from: NodePath.join(input.repoRoot, "clients", "native", "resources", "mac-locales"),
              to: ".",
              filter: ["*.lproj/InfoPlist.strings"],
            },
          ]
        : []),
    ],
  };
  if (typeof buildConfig.mac === "object" && buildConfig.mac !== null) {
    const mac = buildConfig.mac as Record<string, unknown>;
    // Not a browser: no http/https handler and no web page document type.
    const { CFBundleDocumentTypes: _documents, ...extendInfo } = (mac.extendInfo ?? {}) as Record<
      string,
      unknown
    >;
    next.mac = {
      ...mac,
      ...(trial ? { identity: "-" } : {}),
      protocols,
      extendInfo: {
        ...Object.fromEntries(
          Object.entries(extendInfo).map(([key, value]) => [key, renameProduct(value)]),
        ),
        NSAudioCaptureUsageDescription: "PAC uses system audio to animate the chat timeline.",
        CFBundleDisplayName: displayName,
        ...(trial ? { PACTrialSHA: previewSha } : {}),
        ...(preview ? { PACPreviewSHA: previewSha } : {}),
      },
    };
  }
  if (typeof buildConfig.dmg === "object" && buildConfig.dmg !== null) {
    const dmg = buildConfig.dmg as Record<string, unknown>;
    next.dmg = { ...dmg, title: `${displayName} Installer` };
  }
  if (typeof buildConfig.linux === "object" && buildConfig.linux !== null) {
    const linux = buildConfig.linux as Record<string, unknown>;
    const linuxDesktop =
      typeof linux.desktop === "object" && linux.desktop !== null
        ? (linux.desktop as Record<string, unknown>)
        : {};
    const linuxEntry =
      typeof linuxDesktop.entry === "object" && linuxDesktop.entry !== null
        ? (linuxDesktop.entry as Record<string, unknown>)
        : {};
    // The PAC feed serves one AppImage per architecture; a .deb is not published and fails to pack.
    const target = Array.isArray(linux.target)
      ? linux.target.filter((name) => name !== "deb")
      : linux.target;
    next.linux = {
      ...linux,
      target,
      executableName: PAC_DESKTOP_LINUX_EXECUTABLE_NAME,
      synopsis: PAC_DESKTOP_SYNOPSIS,
      maintainer: PAC_DESKTOP_MAINTAINER,
      protocols,
      desktop: {
        ...linuxDesktop,
        entry: {
          ...linuxEntry,
          Name: displayName,
          StartupWMClass: PAC_DESKTOP_APP_ID,
        },
      },
    };
    delete next.deb;
  }
  if (input.platform === "win") {
    // On Windows electron-builder reads `protocols` for Appx only. The NSIS installer registers no
    // scheme, so the App registers `pac://` itself when it starts (PacDesktop.ts).
    next.protocols = protocols;
    if (typeof buildConfig.nsis === "object" && buildConfig.nsis !== null) {
      next.nsis = {
        ...(buildConfig.nsis as Record<string, unknown>),
        shortcutName: displayName,
        include: PAC_DESKTOP_STAGED_NSIS_INCLUDE,
      };
    }
  }
  // Every installer on the feed is a new file; an unversioned AppImage would be overwritten in place.
  if (input.platform === "linux") {
    next.appImage = {
      ...(buildConfig.appImage as Record<string, unknown> | undefined),
      artifactName: "Pac-${version}-${arch}.${ext}",
    };
  }
  return next;
}
