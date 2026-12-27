import type { CSSProperties, ReactNode } from "react";

import type { RailSlot, ThemeIcon } from "./theme.logic";
import { themeImageCssUrl, useReadyThemeImage } from "./useReadyThemeImage";
import { SkeuoRailIcon } from "./SkeuoRailIcon";
import { useIs3DTheme, useThemeIcon } from "./themeStore";

/**
 * A theme's icon: the picture as drawn, or (`mask`) its shape filled with the text colour, so a
 * line icon follows hover, selection and the colour mode like PAC's own.
 */
export function ThemeIconImage(props: {
  readonly icon: ThemeIcon;
  readonly size: number;
  readonly className?: string | undefined;
}) {
  const { icon, size } = props;
  if (icon.mode === "mask") {
    const mask = `${themeImageCssUrl(icon.src)} center / contain no-repeat`;
    return (
      <span
        aria-hidden
        data-pac-theme-icon="mask"
        className={props.className}
        style={
          {
            display: "inline-block",
            flex: "none",
            width: size,
            height: size,
            backgroundColor: "currentColor",
            mask,
            WebkitMask: mask,
          } as CSSProperties
        }
      />
    );
  }
  return (
    <img
      aria-hidden
      alt=""
      src={icon.src}
      draggable={false}
      width={size}
      height={size}
      data-pac-theme-icon="image"
      className={props.className}
      style={{ width: size, height: size, flex: "none", objectFit: "contain" }}
    />
  );
}

/** A sidebar entry's icon: the active theme's when it draws one, else PAC's own (`children`). */
export function ThemedRailIcon(props: {
  readonly slot: RailSlot;
  readonly size: number;
  readonly children: ReactNode;
}) {
  const icon = useThemeIcon(`rail.${props.slot}`);
  const threeD = useIs3DTheme();
  const ready = useReadyThemeImage(icon?.src, icon?.mode === "mask");
  if (icon && ready) return <ThemeIconImage icon={icon} size={props.size} />;
  return threeD ? <SkeuoRailIcon slot={props.slot} size={props.size} /> : props.children;
}
