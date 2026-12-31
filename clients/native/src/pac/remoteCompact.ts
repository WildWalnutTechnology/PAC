import type * as Electron from "electron";

type CompactWindow = Pick<
  Electron.BrowserWindow,
  | "isDestroyed"
  | "isVisible"
  | "isFocused"
  | "isFullScreen"
  | "isMaximized"
  | "getMinimumSize"
  | "getNormalBounds"
  | "getOpacity"
  | "isAlwaysOnTop"
  | "setMinimumSize"
  | "setBounds"
  | "setOpacity"
  | "setAlwaysOnTop"
  | "maximize"
  | "unmaximize"
>;

/** The viewer keeps its original native window and session. Always restore native state on exit. */
export function remoteCompactWindow(owner: CompactWindow) {
  let restore: (() => void) | null = null;
  const reset = () => {
    const apply = restore;
    restore = null;
    if (!apply || owner.isDestroyed()) return;
    apply();
  };
  return (opacity: number | null) => {
    try {
      if (opacity === null) {
        reset();
        return true;
      }
      if (
        !Number.isFinite(opacity) ||
        opacity < 0.35 ||
        opacity > 1 ||
        owner.isDestroyed() ||
        !owner.isVisible() ||
        owner.isFullScreen() ||
        !owner.isFocused()
      )
        return false;
      if (!restore) {
        const bounds = owner.getNormalBounds();
        const [minWidth, minHeight] = owner.getMinimumSize();
        const level = owner.getOpacity();
        const floating = owner.isAlwaysOnTop();
        const maximized = owner.isMaximized();
        restore = () => {
          owner.setOpacity(level);
          owner.setAlwaysOnTop(floating);
          owner.setMinimumSize(minWidth!, minHeight!);
          owner.setBounds(bounds);
          if (maximized) owner.maximize();
        };
        if (maximized) owner.unmaximize();
        owner.setMinimumSize(300, 192);
        const width = Math.min(480, bounds.width);
        const height = Math.min(302, bounds.height);
        owner.setBounds({ x: bounds.x + bounds.width - width, y: bounds.y, width, height });
        owner.setAlwaysOnTop(true, "floating");
      }
      owner.setOpacity(opacity);
      return true;
    } catch {
      reset();
      return false;
    }
  };
}
