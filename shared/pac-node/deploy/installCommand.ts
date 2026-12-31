type CloudAccess = "keep" | "off" | "on";

function installArgs(origin: string, system: boolean, access: CloudAccess) {
  if (!/^https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?$/u.test(origin)) {
    throw new Error("Invalid install origin");
  }
  const options = [
    system ? "--system" : "",
    access === "off" ? "--no-cloud-control" : access === "on" ? "--no-cloud-control=false" : "",
  ].filter(Boolean).join(" ");
  return options ? " -s -- " + options : "";
}

export function linuxLoginCommand(origin: string, system: boolean, access: CloudAccess) {
  const args = installArgs(origin, system, access);
  return `curl -fsSL ${origin}/install.sh | ${system ? "sudo " : ""}sh${args}`;
}

// The App already has a code. Read it privately before starting the download.
export function linuxInstallCommand(origin: string, system: boolean, access: CloudAccess) {
  const args = installArgs(origin, system, access);
  const shell = system ? "sudo bash" : "bash";
  return `${shell} -o pipefail -c 'read -rsp "PAC code: " code && curl -fsSL ${origin}/install.sh | PAC_ENROLL="$code" sh${args}'`;
}
