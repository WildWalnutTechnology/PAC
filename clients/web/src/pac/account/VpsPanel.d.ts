// The standalone website and this renderer resolve React from their own installations.
declare module "*/shared/pac-vps/Panel.jsx" {
  import type { ReactElement } from "react";

  export default function Panel(props: {
    server: { id: string; label: string; provider?: string | null | undefined };
    request: (path: string, body?: Record<string, unknown>, method?: string) => Promise<unknown>;
    openUpgrade?: () => void | Promise<void>;
    openCheckout: (url: string) => void | Promise<void>;
    reload: () => void;
    onPasswordReset?: () => void;
    app?: boolean;
    locale?: string;
    initialSection?: string;
  }): ReactElement;
}
