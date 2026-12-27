import type { PacRouteInfo } from "@t3tools/pac-bridge";
import { createContext } from "react";

/** Both entry points open the same log, preserving observations made during connection. */
export const PhoneConnectionContext = createContext<{
  readonly name: string;
  readonly logOpen: boolean;
  readonly setLogOpen: (open: boolean) => void;
  readonly refresh?: (() => void) | undefined;
  readonly reading: boolean;
  readonly route: PacRouteInfo | null;
} | null>(null);
