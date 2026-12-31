// oxlint-disable effecttsgo/node-builtin-import -- Writes the Agent 电脑 session's config files.
/**
 * 07 · 7.2 外观: the WhiteSur look of the Agent 电脑 (GTK and icon theme, xfwm4 frames, a Tint2
 * dock with 浏览器 / 终端 / 文件, a star trail wallpaper). The themes are baked into the image by
 * platform/image/bootstrap.sh; everything here is config written under the session folder, so the pac
 * user's own ~/.config is never touched. Missing themes fall back to Adwaita (7.3 step 3).
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { locatePacAssetDir } from "../assets.ts";

/** Must match APPEARANCE_VERSION, GTK_THEME and ICON_THEME in platform/image/bootstrap.sh. */
export const APPEARANCE_VERSION = "whitesur-2";
export const GTK_THEME = "WhiteSur-Light-solid";
export const ICON_THEME = "WhiteSur";
const FONT = "Noto Sans CJK SC";

/** Where the image put the themes (PAC_COMPUTER_THEME_DIR overrides). */
export function themeRoot(): string {
  return (
    process.env.PAC_COMPUTER_THEME_DIR?.trim() ||
    NodePath.join(
      NodeOS.homedir(),
      ".t3",
      "userdata",
      "desktop-session",
      "data",
      APPEARANCE_VERSION,
    )
  );
}

/** The baked themes, or null when the image has none (then the session uses Adwaita). */
export function installedTheme(
  root = themeRoot(),
  exists: (path: string) => boolean = NodeFS.existsSync,
): string | null {
  return exists(NodePath.join(root, "ready")) &&
    exists(NodePath.join(root, "themes", GTK_THEME, "gtk-3.0", "gtk.css"))
    ? root
    : null;
}

export interface AppearanceLayout {
  readonly configHome: string;
  readonly dataHome: string;
  readonly desktopDir: string;
  readonly wallpaper: string;
}

export const appearanceLayout = (sessionDir: string): AppearanceLayout => ({
  configHome: NodePath.join(sessionDir, "config"),
  dataHome: NodePath.join(sessionDir, "data"),
  desktopDir: NodePath.join(sessionDir, "Desktop"),
  wallpaper: NodePath.join(sessionDir, "wallpapers", "default.svg"),
});

/** Environment of every process in the session. */
export function appearanceEnv(
  layout: AppearanceLayout,
  theme: string | null,
): Record<string, string> {
  const dataDirs = [layout.dataHome, ...(theme ? [theme] : []), "/usr/local/share", "/usr/share"];
  return {
    XDG_CONFIG_HOME: layout.configHome,
    XDG_DATA_HOME: layout.dataHome,
    XDG_DATA_DIRS: dataDirs.join(":"),
    XDG_CURRENT_DESKTOP: "XFCE",
    GTK_THEME: theme ? GTK_THEME : "Adwaita",
    GTK2_RC_FILES: NodePath.join(layout.configHome, "gtk-2.0", "gtkrc"),
    // GTK otherwise waits on an accessibility bus nobody runs here.
    NO_AT_BRIDGE: "1",
  };
}

export interface AppearanceFile {
  readonly path: string;
  readonly content: string;
  readonly executable?: boolean;
}

/** Older managed disks override the initial picture before a Bot viewer can sync a choice. */
export function desktopAssets(
  folder = locatePacAssetDir("pac-desktop"),
  exists: (path: string) => boolean = NodeFS.existsSync,
) {
  const starry = folder && NodePath.join(folder, "starry.jpg");
  const adapter = folder && NodePath.join(folder, "pcmanfm");
  const managed = "/opt/pac/desktop-apps/wallpapers/starry.jpg";
  const installed = exists(managed) ? managed : undefined;
  return {
    wallpaper: starry && exists(starry) ? starry : installed,
    // Only replace PAC's own adapter. Minimal installations keep the system file manager.
    pcmanfm:
      installed && adapter && exists(adapter) && exists("/usr/local/bin/pcmanfm")
        ? adapter
        : "pcmanfm",
  };
}

/** Use the Chrome package's own pixels even if the desktop theme overrides its icon. */
export function chromeIcon(exists: (path: string) => boolean): string {
  for (const size of [256, 128, 64]) {
    const logo = `/opt/google/chrome/product_logo_${size}.png`;
    if (exists(logo)) return logo;
    const system = `/usr/share/icons/hicolor/${size}x${size}/apps/google-chrome.png`;
    if (exists(system)) return system;
  }
  return "google-chrome";
}

/** Fallback for minimal installations without the artwork. */
export const WALLPAPER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="base" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1c2033"/>
      <stop offset="0.55" stop-color="#241f36"/>
      <stop offset="1" stop-color="#3a2337"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.78" cy="0.85" r="0.6">
      <stop offset="0" stop-color="#6b3a5c" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#6b3a5c" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#base)"/>
  <rect width="1920" height="1080" fill="url(#glow)"/>
</svg>
`;

// Phosphor Icons (MIT): terminal; the folder is drawn for PAC.
const TERMINAL_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="#505761"><path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40Zm-91,94.25-40,32a8,8,0,1,1-10-12.5L107.19,128,75,102.25a8,8,0,1,1,10-12.5l40,32a8,8,0,0,1,0,12.5ZM176,168H136a8,8,0,0,1,0-16h40a8,8,0,0,1,0,16Z"/></svg>`;
const FOLDER_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="back" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5aa6f0"/><stop offset="1" stop-color="#3a86dc"/></linearGradient>
    <linearGradient id="front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fd0ff"/><stop offset="1" stop-color="#4ea2ee"/></linearGradient>
  </defs>
  <path fill="url(#back)" d="M28 50a14 14 0 0 1 14-14h54c5 0 9 2 12 6l10 12h96a14 14 0 0 1 14 14v148H28z"/>
  <rect x="24" y="72" width="208" height="158" rx="14" fill="url(#front)"/>
</svg>`;
const ICON_LICENSE = `Terminal icon: Phosphor Icons, MIT License, Copyright (c) 2023 Phosphor Icons.
https://github.com/phosphor-icons/core/blob/main/LICENSE
`;

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const desktopEntry = (entry: {
  readonly name: string;
  readonly exec: string;
  readonly icon: string;
  readonly windowClass: string;
}) => `[Desktop Entry]
Type=Application
Version=1.0
Name=${entry.name}
Exec=${entry.exec}
Icon=${entry.icon}
StartupWMClass=${entry.windowClass}
Terminal=false
StartupNotify=false
`;

/** Launcher-only dock at the bottom centre, below windows, no strut (maximised windows cover it). */
const tint2rc = (launchers: ReadonlyArray<string>) => `rounded = 18
border_width = 1
border_color = #ffffff 60
background_color = #ffffff 24
background_color_hover = #ffffff 24
border_color_hover = #ffffff 60
background_color_pressed = #ffffff 24
border_color_pressed = #ffffff 60
panel_items = L
panel_size = 100% 78
panel_shrink = 1
panel_margin = 0 12
panel_padding = 11 8 0
panel_background_id = 1
panel_position = bottom center horizontal
panel_layer = bottom
panel_dock = 0
autohide = 0
strut_policy = none
wm_menu = 0
mouse_effects = 0
launcher_background_id = 0
launcher_icon_background_id = 0
launcher_padding = 0 0 10
launcher_icon_size = 56
${launchers.map((path) => `launcher_item_app = ${path}`).join("\n")}
`;

const xfwmConfig = (theme: string, compositing: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfwm4" version="1.0"><property name="general" type="empty">
<property name="theme" type="string" value="${theme}"/>
<property name="button_layout" type="string" value="CHM|"/>
<property name="title_font" type="string" value="${FONT} 10"/>
<property name="placement_mode" type="string" value="center"/>
<property name="placement_ratio" type="int" value="100"/>
<property name="use_compositing" type="bool" value="${compositing}"/>
<property name="show_frame_shadow" type="bool" value="true"/>
<property name="show_dock_shadow" type="bool" value="false"/>
<property name="workspace_count" type="int" value="1"/>
</property></channel>`;

/** Every config file of the session's look. */
export function appearanceFiles(input: {
  readonly layout: AppearanceLayout;
  readonly theme: string | null;
  /** Chrome with the session's flags, so a launch from the dock joins the running browser. */
  readonly chromeCommand: ReadonlyArray<string>;
  readonly chromeIcon?: string;
  readonly wallpaper?: string | undefined;
  /** Where 文件 opens. */
  readonly home: string;
  readonly fileManager: "nemo" | "pcmanfm";
  readonly terminal: boolean;
  readonly softwareManager?: boolean;
  /** picom draws shadows and rounded corners; without it xfwm4 composites itself. */
  readonly picom: boolean;
}): AppearanceFile[] {
  const { layout } = input;
  const gtkTheme = input.theme ? GTK_THEME : "Adwaita";
  const iconTheme = input.theme ? ICON_THEME : "Adwaita";
  const icons = NodePath.join(layout.dataHome, "pac-icons");
  const chromeLauncher = NodePath.join(layout.dataHome, "pac-chrome.sh");
  const launcher = (name: string) => NodePath.join(layout.desktopDir, `${name}.desktop`);
  const launchers = ["chrome", ...(input.terminal ? ["terminal"] : []), "files"].map(launcher);
  if (input.softwareManager) launchers.push("/usr/local/share/applications/pac-software.desktop");
  return [
    { path: layout.wallpaper, content: WALLPAPER_SVG },
    { path: NodePath.join(icons, "terminal.svg"), content: TERMINAL_ICON },
    { path: NodePath.join(icons, "folder.svg"), content: FOLDER_ICON },
    { path: NodePath.join(icons, "LICENSE"), content: ICON_LICENSE },
    {
      path: chromeLauncher,
      // The first no-argument launch already opens the restored window. Further clicks or URLs
      // join that verified profile via Chrome's normal command-line forwarding.
      content: `#!/bin/sh
state=$(curl -q --fail --silent --show-error --noproxy '*' --max-time 30 --unix-socket "$XDG_RUNTIME_DIR/web.sock" -X POST http://localhost/) || exit 1
if [ "$state" = started ] && [ "$#" -eq 0 ]; then exit 0; fi
exec ${input.chromeCommand.map(shellQuote).join(" ")} "$@"
`,
      executable: true,
    },
    {
      path: launcher("chrome"),
      content: desktopEntry({
        name: "浏览器",
        exec: `${chromeLauncher} %U`,
        icon: input.chromeIcon ?? "google-chrome",
        windowClass: "AgentComputerBrowser",
      }),
      executable: true,
    },
    ...(input.terminal
      ? [
          {
            path: launcher("terminal"),
            content: desktopEntry({
              name: "终端",
              exec: "xfce4-terminal",
              icon: NodePath.join(icons, "terminal.svg"),
              windowClass: "Xfce4-terminal",
            }),
            executable: true,
          },
        ]
      : []),
    {
      path: launcher("files"),
      content: desktopEntry({
        name: "文件",
        exec: `${input.fileManager === "nemo" ? "nemo --no-desktop" : "pcmanfm"} ${shellQuote(input.home)}`,
        icon: NodePath.join(icons, "folder.svg"),
        windowClass: input.fileManager === "nemo" ? "Nemo" : "Pcmanfm",
      }),
      executable: true,
    },
    // The software manager owns shared shortcuts. Keep the session-specific dock entries separate.
    ...(input.softwareManager
      ? []
      : [{ path: NodePath.join(`${layout.desktopDir}-empty`, ".keep"), content: "" }]),
    {
      path: NodePath.join(layout.configHome, "user-dirs.dirs"),
      content: input.softwareManager
        ? 'XDG_DESKTOP_DIR="$HOME/应用程序"\n'
        : `XDG_DESKTOP_DIR="${layout.desktopDir}-empty"\n`,
    },
    {
      path: NodePath.join(layout.configHome, "gtk-2.0", "gtkrc"),
      content: `gtk-theme-name="${gtkTheme}"\ngtk-icon-theme-name="${iconTheme}"\ngtk-font-name="${FONT} 10"\n`,
    },
    {
      path: NodePath.join(layout.configHome, "gtk-3.0", "settings.ini"),
      content: `[Settings]\ngtk-theme-name=${gtkTheme}\ngtk-icon-theme-name=${iconTheme}\ngtk-font-name=${FONT} 10\ngtk-decoration-layout=close,minimize,maximize:\n`,
    },
    {
      path: NodePath.join(layout.configHome, "xfce4", "xfconf", "xfce-perchannel-xml", "xfwm4.xml"),
      content: xfwmConfig(gtkTheme, !input.picom),
    },
    {
      path: NodePath.join(layout.configHome, "libfm", "libfm.conf"),
      content: "[config]\nquick_exec=1\nsingle_click=0\n",
    },
    {
      path: NodePath.join(layout.configHome, "pcmanfm", "default", "desktop-items-0.conf"),
      content: `[*]\nwallpaper_mode=crop\nwallpaper_common=1\nwallpaper=${input.wallpaper ?? layout.wallpaper}\ndesktop_bg=#1c2033\ndesktop_fg=#ffffff\ndesktop_shadow=#000000\ndesktop_font=${FONT} 10\nshow_wm_menu=0\nshow_documents=0\nshow_trash=0\nshow_mounts=0\n`,
    },
    {
      path: NodePath.join(layout.configHome, "picom.conf"),
      content: `backend = "xrender";
corner-radius = 12;
rounded-corners-exclude = [ "window_type = 'dock'", "window_type = 'desktop'", "_NET_WM_STATE@:32a *= '_NET_WM_STATE_FULLSCREEN'" ];
shadow = true;
shadow-radius = 12;
shadow-opacity = 0.18;
shadow-offset-x = -5;
shadow-offset-y = -5;
shadow-exclude = [ "window_type = 'dock'", "window_type = 'desktop'" ];
`,
    },
    { path: NodePath.join(layout.configHome, "tint2", "tint2rc"), content: tint2rc(launchers) },
  ];
}

/** Writes the files; a failure here leaves the basic look and is only logged (7.3 step 3). */
export function writeAppearance(files: ReadonlyArray<AppearanceFile>): void {
  for (const file of files) {
    NodeFS.mkdirSync(NodePath.dirname(file.path), { recursive: true });
    NodeFS.writeFileSync(file.path, file.content, { mode: file.executable ? 0o755 : 0o644 });
  }
}
