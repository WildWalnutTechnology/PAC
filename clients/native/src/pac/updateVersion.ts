import { readPacDesktopVersion } from "../../../scripts/desktop-version.ts";
import type { DesktopEnvironment } from "../app/DesktopEnvironment.ts";

type VersionSource = Pick<
  DesktopEnvironment["Service"],
  "isPackaged" | "isDevelopment" | "rootDir" | "appVersion"
>;

/** Scope the PAC version to the updater. SSH archives and database compatibility use the upstream version. */
export function desktopUpdateEnvironment<T extends VersionSource>(environment: T, pac: boolean) {
  if (!pac || environment.isPackaged || !environment.isDevelopment) return environment;
  return { ...environment, appVersion: readPacDesktopVersion(environment.rootDir) };
}
