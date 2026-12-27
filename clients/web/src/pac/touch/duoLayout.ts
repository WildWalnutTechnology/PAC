import type { PhoneWindow } from "@t3tools/pac-bridge/phoneWindow";

export { duoLayout, type DuoLayout, type PhoneWindow } from "@t3tools/pac-bridge/phoneWindow";

declare global {
  interface Window {
    __pacWindowLayout?: PhoneWindow;
  }
}
