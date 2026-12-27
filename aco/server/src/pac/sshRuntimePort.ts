// oxlint-disable effecttsgo/node-builtin-import -- The executable bootstrap may only import Node built-ins.
import * as NodeFS from "node:fs";

// Only the exact, non-interactive form skips CLI initialization. Leave flags,
// help and argument errors to the regular command parser.
export function sshRuntimeFile(args: readonly string[]): string | undefined {
  const [helper, command, file] = args;
  return args.length === 3 &&
    helper === "__ssh-helper" &&
    command === "runtime-port" &&
    file &&
    !file.startsWith("-")
    ? file
    : undefined;
}

// Keep the fast path and the full CLI on the same validation and wire format.
// The SSH shell separately checks process ownership before trusting this port.
export function readSshRuntimePort(file: string): string | undefined {
  try {
    const { pid, port, origin } = JSON.parse(NodeFS.readFileSync(file, "utf8")) as {
      pid?: unknown;
      port?: unknown;
      origin?: unknown;
    };
    if (
      typeof pid !== "number" ||
      !Number.isInteger(pid) ||
      pid <= 0 ||
      pid > 0x7fffffff ||
      typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof origin !== "string"
    )
      return undefined;
    const url = new URL(origin);
    if (
      url.protocol !== "http:" ||
      url.username ||
      url.password ||
      Number(url.port || 80) !== port
    ) {
      return undefined;
    }
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined;
    process.kill(pid, 0);
    return `${pid} ${port} ${url.hostname === "[::1]" ? "::1" : "127.0.0.1"}`;
  } catch {
    return undefined;
  }
}

export function printSshRuntimePort(file: string): void {
  const value = readSshRuntimePort(file);
  if (value === undefined) process.exitCode = 1;
  else {
    // Only a client that asked during this lookup understands the suffix.
    const negotiate = process.env.PAC_SSH_PAIR_CAPABILITY === "v1";
    process.stdout.write(negotiate ? `${value} pair-v1` : value);
  }
}
