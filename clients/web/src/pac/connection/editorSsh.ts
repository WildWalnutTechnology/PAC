import type { RemoteOpenHost } from "../../remoteOpen";
import { isPacComputerAlias } from "./computerSync.logic";

/** Older desktop builds and SSH profiles owned by the user keep their native link behavior. */
export function pacEditorSsh(host: RemoteOpenHost) {
  if (
    host.kind !== "ssh-alias" ||
    !isPacComputerAlias(host.host) ||
    (host.username !== undefined && host.username !== "pac") ||
    typeof window === "undefined"
  )
    return undefined;
  return window.desktopBridge?.pac?.editorSsh;
}
