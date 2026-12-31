// oxlint-disable effecttsgo/node-builtin-import -- read once per connect from the ssh manager's synchronous hook.
import * as NodeFS from "node:fs";

/**
 * The local port of each computer's forward, kept across launches. The page origin is
 * 127.0.0.1:<port>, so a new port every launch would throw away the browser cache and make the
 * Bot app and other pages load again over the link to the computer.
 */
export function sshPortMemory(file: string) {
  let ports: Record<string, number> | null = null;
  const load = () => {
    if (ports) return ports;
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown;
      ports = parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
    } catch {
      ports = {};
    }
    return ports;
  };
  return {
    read: (key: string) => {
      const port = load()[key];
      return typeof port === "number" && Number.isInteger(port) && port > 1024 && port < 65536
        ? port
        : undefined;
    },
    write: (key: string, port: number) => {
      const current = load();
      if (current[key] === port) return;
      // The newest last; a few dozen computers at most.
      const { [key]: _old, ...rest } = current;
      ports = Object.fromEntries([...Object.entries(rest).slice(-31), [key, port]]);
      try {
        NodeFS.writeFileSync(file, JSON.stringify(ports));
      } catch {
        // Next launch picks a new port, as before.
      }
    },
  };
}
