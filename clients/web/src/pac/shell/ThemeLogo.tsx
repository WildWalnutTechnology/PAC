import type { HTMLAttributes } from "react";
import { cn } from "~/lib/utils";
import { useIs3DTheme, useThemeIcon } from "../themes/themeStore";
import { themeImageCssUrl, useReadyThemeImage } from "../themes/useReadyThemeImage";
import { PAC_LOGO_MASK, PAC_LOGO_PATHS } from "./logoMask";

// Draw each stroke separately so the rising curve passes over the loop. The extra
// space around the original paths keeps the rounded ends and lower rim intact.
const tube = (d: string, index: number) => `
  <defs><path id="tube${index}" d="${d}"/></defs>
  <use href="#tube${index}" transform="translate(1 8)" stroke-width="82" stroke="#48329c"/>
  <use href="#tube${index}" transform="translate(1 4)" stroke-width="82" stroke="#6750c7"/>
  <use href="#tube${index}" stroke-width="80" stroke="url(#enamel)"/>
  <use href="#tube${index}" transform="translate(-2 -4)" stroke-width="72" stroke="url(#glaze)" opacity=".55"/>
  <use href="#tube${index}" transform="translate(-3 -7)" stroke-width="60" stroke="url(#glaze)"/>
  <use href="#tube${index}" transform="translate(-5 -11)" stroke-width="48" stroke="#dbcfff" opacity=".27"/>
  <use href="#tube${index}" transform="translate(-7 -15)" stroke-width="34" stroke="#e6dcff" opacity=".31"/>
  <use href="#tube${index}" transform="translate(-9 -22)" stroke-width="10" stroke="url(#shine)"/>`;

const sculptedLogo = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="6 24 1165 476" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <defs>
      <linearGradient id="enamel" x2="0" y2="1">
        <stop stop-color="#826cea"/><stop offset="1" stop-color="#6048ca"/>
      </linearGradient>
      <linearGradient id="glaze" x2=".3" y2="1">
        <stop stop-color="#ae94ff"/><stop offset=".54" stop-color="#9276fa"/><stop offset="1" stop-color="#7562eb"/>
      </linearGradient>
      <linearGradient id="shine" x2="0" y2="1">
        <stop stop-color="#fff" stop-opacity=".78"/><stop offset="1" stop-color="#e7e5ff" stop-opacity=".15"/>
      </linearGradient>
    </defs>
    ${PAC_LOGO_PATHS.map(tube).join("")}
  </svg>`,
)}")`;

/** The active PAC mark. Theme cards can preview either finish independently. */
export function ThemeLogo({
  threeD,
  width,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  readonly threeD?: boolean;
  readonly width?: number;
}) {
  const active = useIs3DTheme();
  const themed = useThemeIcon("logo");
  const override = threeD === undefined ? themed : null;
  // Status and loading lights must also be clipped to full-colour artwork.
  const clipLight = width !== undefined;
  const ready = useReadyThemeImage(override?.src, clipLight || override?.mode === "mask");
  const custom = ready ? override : null;
  const sculpted = threeD ?? active;
  const coloured = custom ? custom.mode === "image" : sculpted;
  const source = custom ? themeImageCssUrl(custom.src) : sculpted ? sculptedLogo : PAC_LOGO_MASK;
  const image = `${source} center / contain no-repeat`;
  return (
    <span
      aria-hidden={props.role === "img" ? undefined : true}
      {...props}
      data-pac-theme-logo={custom?.mode ?? (sculpted ? "3d" : "default")}
      className={cn("inline-block", !coloured && "bg-current", className)}
      style={{
        ...(width !== undefined && { width, height: (width * 424) / 1117 }),
        ...(coloured && { background: image, color: "rgb(255 255 255 / 70%)" }),
        ...((!coloured || clipLight) && { mask: image }),
        ...props.style,
      }}
    />
  );
}
