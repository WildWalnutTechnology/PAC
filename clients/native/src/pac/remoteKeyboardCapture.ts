/**
 * Tracks which Electron WebContents currently have an active remote screen capturing keyboard
 * input so application menu shortcuts (e.g. Cmd/Ctrl+C/V/W/R/Q) pass straight to the remote OS
 * instead of triggering local App actions.
 */
export interface PacKeyboardCaptureWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  setIgnoreMenuShortcuts?: (ignore: boolean) => void;
  on(
    event: "did-start-navigation",
    listener: (event: { readonly isMainFrame: boolean; readonly isSameDocument: boolean }) => void,
  ): unknown;
  on(event: "render-process-gone", listener: () => void): unknown;
  once(event: "destroyed", listener: () => void): unknown;
}

const capturedContentsIds = new Set<number>();
const trackedContents = new WeakSet<PacKeyboardCaptureWebContents>();

/** Whether the given WebContents currently has a remote screen holding keyboard capture. */
export function isPacRemoteKeyboardCaptured(contentsId: number): boolean {
  return capturedContentsIds.has(contentsId);
}

/** Releases any active keyboard capture state for a WebContents id (e.g. on close). */
export function clearPacRemoteKeyboardCapture(contentsId: number): void {
  capturedContentsIds.delete(contentsId);
}

/** Updates menu-shortcut capture for `contents` and ensures cleanup on navigation or crash. */
export function setPacRemoteKeyboardCapture(
  contents: PacKeyboardCaptureWebContents,
  captured: boolean,
): void {
  const id = contents.id;
  if (contents.isDestroyed()) {
    clearPacRemoteKeyboardCapture(id);
    return;
  }
  if (captured) {
    capturedContentsIds.add(id);
    if (!trackedContents.has(contents)) {
      trackedContents.add(contents);
      const release = () => {
        capturedContentsIds.delete(id);
        if (!contents.isDestroyed()) {
          contents.setIgnoreMenuShortcuts?.(false);
        }
      };
      contents.once("destroyed", () => clearPacRemoteKeyboardCapture(id));
      contents.on("render-process-gone", release);
      contents.on("did-start-navigation", (event) => {
        if (event.isMainFrame && !event.isSameDocument) release();
      });
    }
  } else {
    capturedContentsIds.delete(id);
  }
  contents.setIgnoreMenuShortcuts?.(captured);
}
