import pacLogo from "../../../../../shared/pac-artwork/pac-logo.json";

export const PAC_LOGO_VIEW_BOX = "30 47 1117 424";

export const PAC_LOGO_PATHS = pacLogo.paths;
export const PACLI_ICON = pacLogo.icon;

/** The logo's strokes as a CSS mask; the loader draws its light through the same shape. */
export const PAC_LOGO_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${PAC_LOGO_VIEW_BOX}" fill="none" stroke="#000" stroke-width="64" stroke-linecap="round" stroke-linejoin="round">${PAC_LOGO_PATHS.map((d) => `<path d="${d}"/>`).join("")}</svg>`,
)}")`;
