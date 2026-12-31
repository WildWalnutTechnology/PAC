// oxlint-disable-next-line effecttsgo/node-builtin-import -- Read-only macOS display metadata, outside the renderer sandbox.
import * as NodeChildProcess from "node:child_process";
import * as Schema from "effect/Schema";
import type { Display } from "electron";

const ScreenGeometry = Schema.Struct({
  id: Schema.Int,
  width: Schema.Number,
  height: Schema.Number,
  top: Schema.Number,
  menu: Schema.Number,
  left: Schema.Number,
  right: Schema.Number,
});
const decodeScreens = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ScreenGeometry)),
);

export interface NotchHardware {
  readonly model: string;
  readonly screens: ReadonlyArray<typeof ScreenGeometry.Type>;
}

// NSScreen and Electron both use logical points. Query per display, including
// external monitors, without reading the camera or requesting Accessibility.
const screenScript = `
ObjC.import("AppKit");
const screens = $.NSScreen.screens;
const rows = [];
for (let i = 0; i < screens.count; i++) {
  const screen = screens.objectAtIndex(i);
  const frame = screen.frame;
  const visible = screen.visibleFrame;
  const top = screen.respondsToSelector("safeAreaInsets") ? screen.safeAreaInsets.top : 0;
  const left = top > 0 ? screen.auxiliaryTopLeftArea.size.width : 0;
  const right = top > 0 ? screen.auxiliaryTopRightArea.size.width : 0;
  rows.push({
    id: ObjC.unwrap(screen.deviceDescription.objectForKey("NSScreenNumber")),
    width: frame.size.width, height: frame.size.height,
    menu: frame.origin.y + frame.size.height - visible.origin.y - visible.size.height,
    top, left, right
  });
}
JSON.stringify(rows);
`;

function read(command: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(command, args, { timeout: 1800, maxBuffer: 32768 }, (error, output) =>
      resolve(error ? "" : output.trim()),
    );
  });
}

let model: Promise<string> | undefined;
export async function readNotchHardware(): Promise<NotchHardware> {
  model ??= read("/usr/sbin/sysctl", ["-n", "hw.model"]);
  const screens = decodeScreens(
    await read("/usr/bin/osascript", ["-l", "JavaScript", "-e", screenScript]),
  );
  return { model: await model, screens: screens._tag === "Some" ? screens.value : [] };
}

export type NotchDisplay = Pick<Display, "internal" | "bounds" | "workArea"> &
  Partial<Pick<Display, "id">>;
export interface NotchPlacement {
  readonly display: NotchDisplay;
  readonly barHeight: number;
  readonly hasNotch: boolean;
  readonly cameraWidth: number;
}

function measure(display: NotchDisplay, hardware?: NotchHardware): NotchPlacement {
  const { width, height, y } = display.bounds;
  const screen = hardware?.screens.find(
    (s) => s.id === display.id && Math.abs(s.width - width) < 1 && Math.abs(s.height - height) < 1,
  );
  const menu = Math.max(display.workArea.y - y, screen?.menu ?? 0);
  // Only fall back to the model and aspect ratio when AppKit cannot report
  // a safe area. A 30pt menu bar alone is common on unnotched displays.
  const family = hardware?.model ?? "";
  const legacyLaptop = /^MacBook(Air)?\d+,/.test(family) || /^MacBookPro(\d|1[0-7]),/.test(family);
  const extraHeight = height - (width * 10) / 16;
  const fallback =
    !legacyLaptop && (menu >= 32 || menu === 0) && extraHeight >= 20 && extraHeight <= 60;
  const hasNotch = display.internal && (screen ? screen.top > 0 : fallback);
  const safeTop = screen?.top ?? (hasNotch ? Math.max(37, extraHeight <= 60 ? extraHeight : 0) : 0);
  // Reserve both halves even when the cutout isn't perfectly centered.
  const measured =
    screen && screen.left > 0 && screen.right > 0
      ? width - 2 * Math.min(screen.left, screen.right)
      : 0;
  const cameraWidth = hasNotch
    ? Math.ceil(measured > 0 ? measured : Math.max(220, safeTop * 6))
    : 0;
  const barHeight = Math.ceil(Math.max(safeTop, menu || 30, 24));
  return { display, hasNotch, barHeight, cameraWidth };
}

export function resolveNotchPlacement(
  displays: ReadonlyArray<NotchDisplay>,
  primary: NotchDisplay,
  hardware?: NotchHardware,
): NotchPlacement {
  for (const display of displays) {
    if (!display.internal) continue;
    const placement = measure(display, hardware);
    if (placement.hasNotch) return placement;
  }
  return measure(primary, hardware);
}

// The BrowserWindow stays stable while its contents animate. Zoom scales
// typography, SVG geometry, canvas resolution and pointer targets together.
export const baseSize = { width: 704, height: 480 };
export function notchLayout(placement: NotchPlacement) {
  const { width, height } = placement.display.bounds;
  // Electron reports logical points. Preserve the design size on large screens
  // and scale down with the more constrained dimension on smaller displays.
  const automatic = Math.sqrt(Math.min(width / 1512, height / 982));
  const desired = Math.max(0.9, Math.min(1, Math.round(automatic * 20) / 20));
  const panel = baseSize;
  const zoom = Math.max(0.25, Math.min(desired, width / panel.width, height / panel.height));
  return {
    zoom,
    size: { width: Math.round(panel.width * zoom), height: Math.round(panel.height * zoom) },
    barHeight: Math.ceil(placement.barHeight / zoom),
    // A cutout is always flush, other displays always use an 8pt floating gap.
    capsuleTop: placement.hasNotch ? 0 : 8 / zoom,
    cameraWidth: Math.ceil(placement.cameraWidth / zoom),
  };
}
