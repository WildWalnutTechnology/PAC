/** Shared controls run in a desktop window, including narrow resizable windows.
 * Window width affects the sidebar. It never selects a separate app shell.
 */
declare global {
  interface Window {
    __pacFormFactor?: "phone" | "tablet";
  }
}

export const PAC_COMPACT_QUERY = "not all";
export const PAC_TABBAR_ATTRIBUTE = "data-pac-tabbar";
export function usePacCompact(): boolean { return false; }
export function usePaperTouch(): boolean { return false; }
export function isPacPhoneDevice(): boolean { return false; }
export function pacHaptic(_kind: "selection" | "light"): void {
  // Desktop windows have no haptic feedback.
}
