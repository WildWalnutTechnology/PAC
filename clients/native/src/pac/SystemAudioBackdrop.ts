import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import {
  dialog,
  desktopCapturer,
  type BrowserWindow,
  type DisplayMediaRequestHandlerHandlerRequest,
  type Session,
  type Streams,
  type WebContents,
} from "electron";

// Electron 44's CoreAudio Tap can return an ended track despite the screen
// recording grant. Use the ScreenCaptureKit path that our settings link opens.
// Revisit on Electron 45, where this Chromium feature switch is removed.
export function configureMacSystemAudio(
  commandLine: Pick<Electron.CommandLine, "getSwitchValue" | "appendSwitch">,
) {
  const features = commandLine.getSwitchValue("disable-features").split(",").filter(Boolean);
  const tap = "MacCatapLoopbackAudioForScreenShare";
  if (!features.includes(tap))
    commandLine.appendSwitch("disable-features", [...features, tap].join(","));
}

const allowed = new WeakMap<Session, Map<WebContents, { url: string; owner: BrowserWindow }>>();

/**
 * Handles a display-media request for a session registered via `registerSystemAudioBackdrop`.
 * Returns `false` when the session has no registered PAC windows so other callers (such as
 * preview tab recording) can keep their default rejection behavior.
 */
export function handleSystemAudioDisplayMediaRequest(
  session: Session,
  request: DisplayMediaRequestHandlerHandlerRequest,
  callback: (streams: Streams | null) => void,
): boolean {
  const windows = allowed.get(session);
  if (!windows || windows.size === 0) return false;
  const frame = request.frame;
  const trustedWindow = () =>
    frame === null
      ? undefined
      : [...windows].find(
          ([candidate, { url }]) =>
            !candidate.isDestroyed() && candidate.mainFrame === frame && frame.url.startsWith(url),
        )?.[1].owner;
  if (!request.userGesture || !request.videoRequested || !trustedWindow()) {
    callback(null);
    return true;
  }
  void desktopCapturer
    .getSources({
      types: request.audioRequested ? ["screen"] : ["screen", "window"],
      thumbnailSize: { width: 0, height: 0 },
    })
    .then(async (sources) => {
      const owner = trustedWindow();
      if (!owner || sources.length === 0) return callback(null);
      if (request.audioRequested) return callback({ video: sources[0]!, audio: "loopback" });
      const { response } = await dialog.showMessageBox(owner, {
        message: m(msg("Choose a screen or window")),
        buttons: [m(msg("Cancel")), ...sources.map((source) => source.name)],
        cancelId: 0,
        defaultId: 0,
      });
      const source = sources[response - 1];
      callback(source && trustedWindow() === owner ? { video: source } : null);
    })
    .catch(() => callback(null));
  return true;
}

/** The PAC main frame can request system audio or a user-selected local screen preview. */
export function registerSystemAudioBackdrop(window: BrowserWindow, applicationUrl: string): void {
  const contents = window.webContents;
  const session = contents.session;
  let registered = allowed.get(session);
  if (!registered) {
    const windows = new Map<WebContents, { url: string; owner: BrowserWindow }>();
    registered = windows;
    allowed.set(session, windows);
    session.setDisplayMediaRequestHandler((request, callback) => {
      if (!handleSystemAudioDisplayMediaRequest(session, request, callback)) {
        callback(null);
      }
    });
  }
  const windows = registered;
  windows.set(contents, { url: applicationUrl, owner: window });
  contents.once("destroyed", () => windows.delete(contents));
}
