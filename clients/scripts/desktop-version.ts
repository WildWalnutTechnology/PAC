// oxlint-disable effecttsgo/node-builtin-import -- Desktop build configuration runs before the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** The PAC release baseline shared by development and local desktop builds. */
export function readPacDesktopVersion(repoRoot: string): string {
  const file = NodePath.join(repoRoot, "clients", "scripts", "desktop-version");
  const version = NodeFS.readFileSync(file, "utf8").trim();
  // The update feed and x-pac-min-version accept three components of up to six digits.
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/u.test(version)) {
    throw new Error(`Invalid PAC version in ${file}. Expected a stable version such as 1.2.3.`);
  }
  return version;
}
