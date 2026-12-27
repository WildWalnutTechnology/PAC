import type { PreviewRuntime } from "@t3tools/contracts";
import { isDevBrowserUrl } from "@t3tools/pac-contracts";
import { isElectron } from "~/env";
import { isPacProduct } from "../product";

/** Development servers live on the thread's computer, even when the PAC App runs elsewhere. */
export function pacDevRuntime(url: string | undefined) {
  return url && isPacProduct() && isDevBrowserUrl(url) ? ("server" as const) : undefined;
}

export function pacChatLinkRuntime(url: string): PreviewRuntime | undefined {
  return pacDevRuntime(url) ?? (isElectron && isPacProduct() ? "desktop" : undefined);
}
