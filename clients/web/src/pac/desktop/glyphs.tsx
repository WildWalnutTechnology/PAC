import {
  BookOpenIcon,
  BotIcon,
  BoxIcon,
  BrainIcon,
  CalendarIcon,
  CameraIcon,
  ChartColumnIcon,
  CloudIcon,
  CodeIcon,
  DatabaseIcon,
  ImageIcon,
  LockIcon,
  MailIcon,
  MapIcon,
  MusicIcon,
  RssIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  VideoIcon,
  ZapIcon,
  CpuIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  KeyRoundIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  MonitorIcon,
  MousePointer2Icon,
  NetworkIcon,
  NotebookIcon,
  NotebookPenIcon,
  PenToolIcon,
  ShapesIcon,
  PresentationIcon,
  HammerIcon,
  Table2Icon,
  TerminalIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";
import type { CSSProperties } from "react";
import type { LucideIcon } from "lucide-react";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { useReadyThemeImage } from "../themes/useReadyThemeImage";
import { ThemeIconImage } from "../themes/ThemeIconImage";
import { useIs3DTheme, useThemeIcon } from "../themes/themeStore";
import { canonicalDesktopAppId, type InstalledApp } from "@t3tools/pac-contracts";
import { entryKindOf, PAC_APP_IDS, type DesktopEntryKind } from "./desktop.logic";
import "./appIcon.css";

const APP_ARTWORK = import.meta.glob<string>("./app-icons/**/*.webp", {
  eager: true,
  import: "default",
  query: "?no-inline",
});

const APP_ICON_HUES: Readonly<Record<string, readonly [number, number]>> = {
  "pac.files": [230, 190],
  "pac.browser": [211, 190],
  "pac.dev-browser": [211, 190],
  "pac.terminal": [181, 157],
  "pac.app-center": [260, 304],
  "pac.docs": [211, 224],
  "pac.sheets": [150, 95],
  "pac.slides": [25, 5],
  "custom.pac-slides": [25, 5],
  "pac.paper": [328, 270],
  "pac.calendar": [41, 26],
  "pac.board": [198, 150],
  "pac.computer": [225, 203],
  "pac.network": [249, 270],
  "pac.memory": [292, 316],
  "pac.mail": [199, 226],
  "custom.pac-mail": [199, 226],
  "pac.system": [91, 165],
};

/** Glyphs of PAC's own apps, by app id. */
const APP_GLYPHS: Readonly<Record<string, LucideIcon>> = {
  "pac.settings": SettingsIcon,
  "pac.everything": SearchIcon,
  "pac.vlc": VideoIcon,
  "pac.sheets": Table2Icon,
  "pac.slides": PresentationIcon,
  "custom.pac-slides": PresentationIcon,
  "pac.docs": FileTextIcon,
  "pac.board": ShapesIcon,
  "pac.paper": PenToolIcon,
  "pac.calendar": CalendarIcon,
  "@pac/device-control": MonitorIcon,
  "@pac/project-tasks": PullRequestGlyph.pullRequest,
};

const ARTWORK_IDS = new Map([
  ["custom.pac-slides", "pac.slides"],
  ["custom.pac-mail", "pac.mail"],
  ["@pac/device-control", "pac.device-control"],
]);

// These upstream icons already include their own tile.
const FULL_BLEED_BRANDS = new Set([
  "catalog.open-design",
  "catalog.opentv",
  "catalog.excalidraw",
  "catalog.open-webui",
]);

/** Glyphs by the manifest's `ui.icon` name (catalog apps); anything else gets a box. */
const ICON_GLYPHS: Readonly<Record<string, LucideIcon>> = {
  settings: SettingsIcon,
  calendar: CalendarIcon,
  key: KeyRoundIcon,
  sheet: FileSpreadsheetIcon,
  pointer: MousePointer2Icon,
  "notebook-pen": NotebookPenIcon,
  notebook: NotebookIcon,
  "message-square": MessageSquareIcon,
  dify: WorkflowIcon,
  workflow: WorkflowIcon,
  "pen-tool": PenToolIcon,
  wrench: WrenchIcon,
  sheets: Table2Icon,
  presentation: PresentationIcon,
  board: ShapesIcon,
  // Names the admin console offers (platform/site/src/console/ui.jsx GLYPHS).
  box: BoxIcon,
  bot: BotIcon,
  brain: BrainIcon,
  code: CodeIcon,
  terminal: TerminalIcon,
  database: DatabaseIcon,
  chart: ChartColumnIcon,
  globe: GlobeIcon,
  image: ImageIcon,
  camera: CameraIcon,
  music: MusicIcon,
  video: VideoIcon,
  mail: MailIcon,
  "book-open": BookOpenIcon,
  "file-text": FileTextIcon,
  folder: FolderIcon,
  search: SearchIcon,
  map: MapIcon,
  rss: RssIcon,
  shield: ShieldIcon,
  lock: LockIcon,
  cloud: CloudIcon,
  server: ServerIcon,
  zap: ZapIcon,
};

/** An app icon set to an image (the admin console stores them under /app-center/icons/). */
const isImageIcon = (icon: string | undefined): icon is string =>
  typeof icon === "string" && /^https:\/\//.test(icon);

const KIND_GLYPHS: Readonly<Record<Exclude<DesktopEntryKind, "app">, LucideIcon>> = {
  files: FolderIcon,
  computer: MonitorIcon,
  browser: GlobeIcon,
  "dev-browser": CodeIcon,
  terminal: TerminalIcon,
  "app-center": LayoutGridIcon,
  "create-app": HammerIcon,
  network: NetworkIcon,
  memory: BrainIcon,
  mail: MailIcon,
  system: CpuIcon,
  activity: GaugeIcon,
};

function appIconHue(appId: string): number {
  let hue = 0;
  for (const character of appId) {
    hue = (hue * 31 + character.charCodeAt(0)) % 360;
  }
  return hue;
}

interface DesktopGlyphProps {
  readonly kind: DesktopEntryKind;
  readonly appId: string;
  /** The manifest's icon name, or an https image, when known. */
  readonly icon?: string | undefined;
  readonly size?: number;
  readonly artworkSize?: number;
  /** `glyph` is the linear icon of navigation. `dock` keeps the artwork and takes the theme's Dock icon. */
  readonly variant?: "artwork" | "glyph" | "dock";
  /** The Pa3 Home Screen uses brand tiles and pins some artwork across both appearances. */
  readonly phone?: boolean;
  /** A store preview must stay independent of the currently applied theme. */
  readonly previewTheme?: "default" | "3d";
  readonly className?: string;
}

/** The dev browser is the browser's icon, in any theme, with a DEV mark in its corner. */
export function DesktopGlyph(props: DesktopGlyphProps) {
  if (props.appId !== PAC_APP_IDS.devBrowser || props.variant === "glyph")
    return <AppGlyph {...props} />;
  const { className, ...icon } = props;
  return (
    <span
      aria-hidden
      data-pac-dev-icon=""
      className={cn("relative inline-grid flex-none", className)}
    >
      <AppGlyph {...icon} kind="browser" appId={PAC_APP_IDS.browser} />
      <svg data-pac-dev-mark="" viewBox="0 0 30 16">
        <rect width="30" height="16" rx="5" />
        <text x="15" y="11.6" textAnchor="middle">
          DEV
        </text>
      </svg>
    </span>
  );
}

function AppGlyph(props: DesktopGlyphProps) {
  const [broken, setBroken] = useState<string | null>(null);
  // PAC 主题商店: the active theme may redraw any app's icon.
  const appId = canonicalDesktopAppId(props.appId);
  const themed = useThemeIcon(`${props.variant === "dock" ? "dock" : "app"}.${appId}`);
  const ready = useReadyThemeImage(
    props.previewTheme ? undefined : themed?.src,
    themed?.mode === "mask",
  );
  const threeD = useIs3DTheme();
  const size = props.size ?? 20;
  const artworkSize = props.artworkSize ?? size;
  const Icon =
    props.kind === "app"
      ? (APP_GLYPHS[props.appId] ?? (props.icon ? ICON_GLYPHS[props.icon] : undefined) ?? BoxIcon)
      : KIND_GLYPHS[props.kind];
  if (ready && themed !== null) {
    return (
      <ThemeIconImage
        icon={themed}
        size={props.variant === "glyph" ? size : artworkSize}
        className={props.className}
      />
    );
  }
  if (props.variant === "glyph") {
    return <Icon aria-hidden size={size} className={props.className} />;
  }
  // Pa3 keeps a separate egress shortcut inside Utilities, alongside Network on Home.
  const artworkId =
    props.phone && props.appId === "pac.egress" ? props.appId : (ARTWORK_IDS.get(appId) ?? appId);
  const builtin = artworkId.startsWith("pac.");
  const name = builtin ? artworkId.slice(4) : artworkId;
  const artwork = builtin ? APP_ARTWORK[`./app-icons/${name}.webp`] : undefined;
  const brand = APP_ARTWORK[`./app-icons/brands/${name}.webp`];
  const external = props.kind === "app" && isImageIcon(props.icon) ? props.icon : undefined;
  const iconStyle = { "--pac-app-icon-size": `${artworkSize}px` } as CSSProperties;
  if (props.previewTheme ? props.previewTheme === "3d" : threeD) {
    const model = APP_ARTWORK[`./app-icons/skeuo/${artworkId}.webp`];
    const image = [external, brand].find((candidate) => candidate && candidate !== broken);
    return (
      <span aria-hidden className={props.className} data-pac-app-icon="3d" style={iconStyle}>
        <img
          data-pac-sculpted={model ? artworkId : "ceramic"}
          src={model ?? APP_ARTWORK["./app-icons/skeuo/ceramic.webp"]}
          alt=""
          draggable={false}
        />
        {!model &&
          (image ? (
            <img
              data-pac-app-icon-part="brand"
              src={image}
              onError={() => setBroken(image)}
              alt=""
              draggable={false}
            />
          ) : (
            <Icon color={`hsl(${appIconHue(props.appId)} 64% 43%)`} strokeWidth={2.5} />
          ))}
      </span>
    );
  }
  // The paired artwork already includes its transparent corners and directional rim.
  const pairedLight = APP_ARTWORK[`./app-icons/paired/${artworkId}.light.webp`];
  const pairedDark = APP_ARTWORK[`./app-icons/paired/${artworkId}.dark.webp`];
  const phoneBrand = props.phone && !!brand;
  const systemTile = props.phone && artworkId === "pac.system";
  const paired = Boolean(pairedLight && pairedDark && !phoneBrand);
  const staticDark =
    props.phone &&
    ["pac.slides", "pac.computer", "pac.terminal", "pac.memory", "pac.create-app"].includes(
      artworkId,
    );
  const staticLight =
    props.phone && ["pac.browser", "pac.network", "pac.files"].includes(artworkId);
  const light = paired
    ? staticDark
      ? pairedDark
      : pairedLight
    : APP_ARTWORK[`./app-icons/light/${artworkId}.webp`];
  const dark =
    systemTile || staticLight
      ? light
      : paired
        ? pairedDark
        : APP_ARTWORK[`./app-icons/dark/${artworkId}.webp`];
  if (!phoneBrand && light && dark && (systemTile || paired || !artwork)) {
    return (
      <span
        aria-hidden
        className={props.className}
        data-pac-app-icon={paired ? "artwork" : "ultraglass"}
        data-pac-paired={paired ? "" : undefined}
        style={iconStyle}
      >
        <img
          data-pac-app-icon-part="artwork"
          data-theme-art="light"
          src={light}
          alt=""
          draggable={false}
        />
        <img
          data-pac-app-icon-part="artwork"
          data-theme-art="dark"
          src={dark}
          alt=""
          draggable={false}
        />
      </span>
    );
  }
  const image = artwork ?? brand ?? external;
  if (image && image !== broken) {
    const fullBleed = artwork !== undefined || FULL_BLEED_BRANDS.has(artworkId);
    return (
      <span
        aria-hidden
        className={props.className}
        data-pac-app-icon={fullBleed ? "artwork" : brand ? "brand" : "generated"}
        style={iconStyle}
      >
        <img
          data-pac-app-icon-part={artwork ? "artwork" : "brand"}
          data-pac-brand={image === brand ? artworkId : undefined}
          src={image}
          alt=""
          draggable={false}
          onError={() => setBroken(image)}
        />
      </span>
    );
  }
  const hue = appIconHue(props.appId);
  const [leftHue, rightHue] = APP_ICON_HUES[props.appId] ?? [hue, (hue + 42) % 360];
  return (
    <span
      aria-hidden
      data-pac-app-icon="generated"
      className={props.className}
      style={
        {
          ...iconStyle,
          "--pac-app-icon-hue-left": leftHue,
          "--pac-app-icon-hue-right": rightHue,
        } as CSSProperties
      }
    >
      <span data-pac-app-icon-part="effect">
        <Icon data-pac-app-icon-part="edge" strokeWidth={1.75} />
        <Icon data-pac-app-icon-part="diffuse" strokeWidth={1.75} />
      </span>
    </span>
  );
}

/** Keep the desktop artwork at Dock scale, including catalog icons and per-Dock theme overrides. */
export function DockAppIcon(props: {
  appId: string;
  apps: readonly InstalledApp[] | undefined;
  size: number;
}) {
  const { appId, apps, size } = props;
  return (
    <DesktopGlyph
      variant="dock"
      appId={appId}
      kind={entryKindOf(appId)}
      icon={apps?.find((app) => app.id === appId)?.icon}
      size={size}
    />
  );
}

/** Translated names of the built-ins; installed apps carry their own title. */
export function useEntryTitle() {
  const gt = useGT();
  return (kind: DesktopEntryKind, title: string | null): string => {
    switch (kind) {
      case "files":
        return gt({ context: "PAC section name" })`Files`;
      case "computer":
        return gt`Agent computer`;
      case "browser":
        return gt`Remote browser`;
      case "dev-browser":
        return gt`Dev browser`;
      case "terminal":
        return gt({ context: "desktop app: a shell on the computer" })`Terminal`;
      case "app-center":
        return gt`App center`;
      case "create-app":
        return gt({ context: "PAC primary entry for creating an app" })`Create`;
      case "network":
        return gt`Network management`;
      case "memory":
        return "AIOS";
      case "mail":
        return gt`PAC Mail`;
      case "system":
        return gt`Work computer`;
      case "activity":
        return gt`Activity manager`;
      case "app":
        return title ?? "";
    }
  };
}
