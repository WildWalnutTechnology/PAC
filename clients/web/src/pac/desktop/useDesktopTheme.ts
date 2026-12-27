import type { CSSProperties } from "react";

import { useIs3DTheme } from "../themes/themeStore";
import { accentColor, type DesktopAppearance } from "./appearance.logic";

/** The settings, desktop and monitor preview read the same per-theme choices. */
export function useDesktopTheme(appearance: DesktopAppearance) {
  const threeD = useIs3DTheme();
  const accent = threeD ? appearance.accent3D : appearance.accent;
  const widgetStyle = threeD ? appearance.widgetStyle3D : appearance.widgetStyle;
  return {
    threeD,
    accent,
    widgetStyle,
    surfaceProps: {
      "data-pac-ceramic": widgetStyle === "ceramic" ? "" : undefined,
      style: { "--pac-accent": accentColor(accent) ?? "var(--foreground)" } as CSSProperties,
    },
  };
}
