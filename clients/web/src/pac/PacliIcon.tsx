import type { SVGProps } from "react";

import { PACLI_ICON, PAC_LOGO_PATHS } from "./shell/logoMask";

export { isPacliProvider, PACLI_INSTANCE_ID } from "./pacli.logic";

/** Uses the current PAC logo paths centered in a square icon box for `pacli`. */
export function PacliIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox={PACLI_ICON.viewBox} fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
      {PAC_LOGO_PATHS.map((d) => (
        <path
          key={d}
          d={d}
          stroke="currentColor"
          strokeWidth={PACLI_ICON.strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
