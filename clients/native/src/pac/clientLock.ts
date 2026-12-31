// oxlint-disable effecttsgo/node-builtin-import -- Publish the lock marker before Electron can reveal a window.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";

import { shieldClientWindows } from "./clientLockShield.ts";
import { onPacClientLockChange, registerClientLock } from "./clientLockState.ts";
import { createClientLockWindow, promptForClientUnlock } from "./clientLockWindow.ts";

export {
  awaitPacClientUnlock,
  isPacClientLockWindow,
  onPacClientLockChange,
  pacClientLocked,
  revealPacClientLock,
} from "./clientLockState.ts";

export type ClientLockHost = Pick<
  typeof Electron,
  | "app"
  | "BaseWindow"
  | "BrowserWindow"
  | "webContents"
  | "Menu"
  | "nativeTheme"
  | "systemPreferences"
  | "powerMonitor"
  | "dialog"
>;

interface Options {
  readonly rootDirectory: string;
  readonly platform: string;
  readonly onChange: (locked: boolean) => void;
}

interface Locked {
  readonly shield: ReturnType<typeof shieldClientWindows>;
  readonly released: ReturnType<typeof Promise.withResolvers<void>>;
  unregister: (restored: boolean) => void;
  prompt?: ReturnType<typeof createClientLockWindow>;
  cycle: "waiting" | "locked" | "unlocked";
  touch?: symbol | undefined;
}

function hasMarker(marker: string) {
  try {
    return NodeFS.lstatSync(marker, { throwIfNoEntry: false }) !== undefined;
  } catch {
    // A missing file is the only proof of an unlocked launch.
    return true;
  }
}

/** Install before sign-in restoration and app activation. Never requests a system lock. */
export function installPacClientLock(options: Options, host: ClientLockHost = Electron) {
  if (options.platform !== "darwin" && options.platform !== "win32") {
    return { lock: () => Promise.resolve(false), dispose: () => {}, reveal: () => {} };
  }
  const marker = NodePath.join(options.rootDirectory, "client.lock");
  const unsubscribe = onPacClientLockChange(options.onChange);
  let active: Locked | undefined;
  let ready = false;
  let quitting = false;
  let disposed = false;
  let suspended = false;
  let inactive = false;
  const exiting = () => quitting || disposed;

  const finish = (session: Locked, restored: boolean) => {
    active = undefined;
    try {
      session.prompt?.stop(restored);
    } catch {
      // A prompt that closed during verification must not strand the user's windows.
    }
    session.shield.stop(restored);
    session.unregister(restored);
    session.released.resolve();
  };

  const restore = (session: Locked) => {
    if (exiting() || session !== active || suspended || inactive) return;
    // Only a successful system authentication reaches here. A read-only volume may
    // require authentication again at next launch, but must not trap the current user.
    try {
      if (NodeFS.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) NodeFS.unlinkSync(marker);
    } catch {
      // Keep the marker and require a fresh verification on the next launch.
    }
    finish(session, true);
  };

  const authenticate = async () => {
    const session = active;
    if (
      !session ||
      exiting() ||
      suspended ||
      inactive ||
      session.touch ||
      session.cycle === "locked"
    )
      return;
    const attempt = Symbol();
    session.touch = attempt;
    try {
      await promptForClientUnlock(host);
      if (session.touch === attempt && host.powerMonitor.getSystemIdleState(1) !== "locked") {
        restore(session);
      }
    } catch {
      // Cancellation and unavailable biometrics leave the client locked.
    } finally {
      if (session.touch === attempt) session.touch = undefined;
    }
  };

  const reveal = () => {
    const session = active;
    if (!session || !ready || exiting()) return;
    session.prompt ??= createClientLockWindow({
      host,
      mac: options.platform === "darwin",
      exempt: session.shield.exempt,
      authenticate: () => void authenticate(),
      exiting,
    });
    session.prompt.reveal();
  };

  const begin = () => {
    const session: Locked = {
      shield: shieldClientWindows(host, options.platform === "darwin"),
      released: Promise.withResolvers<void>(),
      unregister: () => {},
      cycle: "waiting",
    };
    active = session;
    session.unregister = registerClientLock({
      reveal,
      released: session.released.promise,
    });
    if (ready) session.shield.coverExisting();
    reveal();
  };

  const lock = async () => {
    if (exiting()) return false;
    if (active) {
      reveal();
      return true;
    }
    try {
      NodeFS.mkdirSync(options.rootDirectory, { recursive: true, mode: 0o700 });
      // Presence alone is the state. Exclusive creation is atomic and follows no symlink.
      NodeFS.writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
    } catch {
      return false;
    }
    begin();
    return true;
  };

  // Never infer a fresh unlock from a resume, focus change, idle poll or account switch.
  const osLock = () => {
    if (!active) return;
    active.touch = undefined;
    active.cycle = "locked";
  };
  const osUnlock = () => {
    if (!active || active.cycle !== "locked") return;
    active.cycle = "unlocked";
    restore(active);
  };
  const suspend = () => {
    if (active) active.touch = undefined;
    suspended = true;
  };
  const resume = () => {
    suspended = false;
    if (active?.cycle === "unlocked") restore(active);
  };
  const away = () => {
    if (active) active.touch = undefined;
    inactive = true;
  };
  const back = () => {
    inactive = false;
    if (active?.cycle === "unlocked") restore(active);
  };
  const beforeQuit = () => {
    quitting = true;
  };
  const willQuit = () => {
    beforeQuit();
    active?.released.resolve();
  };
  const start = () => {
    if (exiting()) return;
    ready = true;
    const monitor = host.powerMonitor;
    monitor.on("lock-screen", osLock);
    monitor.on("unlock-screen", osUnlock);
    monitor.on("suspend", suspend);
    monitor.on("resume", resume);
    monitor.on("user-did-resign-active", away);
    monitor.on("user-did-become-active", back);
    active?.shield.coverExisting();
    reveal();
  };
  host.app.on("before-quit", beforeQuit);
  host.app.on("will-quit", willQuit);
  if (hasMarker(marker)) begin();
  if (host.app.isReady()) start();
  else void host.app.whenReady().then(start);

  return {
    lock,
    reveal,
    dispose() {
      if (disposed) return;
      disposed = true;
      host.app.removeListener("before-quit", beforeQuit);
      host.app.removeListener("will-quit", willQuit);
      if (ready) {
        const monitor = host.powerMonitor;
        monitor.removeListener("lock-screen", osLock);
        monitor.removeListener("unlock-screen", osUnlock);
        monitor.removeListener("suspend", suspend);
        monitor.removeListener("resume", resume);
        monitor.removeListener("user-did-resign-active", away);
        monitor.removeListener("user-did-become-active", back);
      }
      unsubscribe();
      if (active) finish(active, false);
    },
  };
}
