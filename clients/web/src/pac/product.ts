/** The HTML identifies the native shell before the renderer can fall back to browser auth. */
export function missingPacDesktopBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    window.document?.documentElement.dataset.pacDesktop !== undefined &&
    !window.desktopBridge?.pac
  );
}

export function isPacProduct(): boolean {
  if (import.meta.env.VITE_PAC_PRODUCT === "1") return true;
  if (typeof window === "undefined") return false;
  const bridge = window.desktopBridge as { pac?: unknown } | undefined;
  return bridge?.pac != null || missingPacDesktopBridge();
}

/** The browser bundle shipped with ACO. Native shells and the upstream web build keep their own startup. */
export function isPacWeb(): boolean {
  return (
    import.meta.env.VITE_PAC_WEB === "1" &&
    isPacProduct() &&
    typeof window !== "undefined" &&
    window.desktopBridge === undefined
  );
}
