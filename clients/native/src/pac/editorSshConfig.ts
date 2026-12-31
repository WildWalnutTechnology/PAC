// oxlint-disable effecttsgo/node-builtin-import -- Atomic updates to the user's existing OpenSSH config.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { EditorId } from "@t3tools/contracts";
import { computerIdFromAlias } from "@t3tools/pac-connection/routeFiles";
import { PAC_HOME_DIRECTORY_NAME } from "./product.ts";
import type { PublishedRoute } from "./routes.ts";

const marker = "# PAC App · Remote SSH";

const extensions: Partial<Record<EditorId, readonly [string, string]>> = {
  cursor: [".cursor", "anysphere.remote-ssh"],
  vscode: [".vscode", "ms-vscode-remote.remote-ssh"],
  "vscode-insiders": [".vscode-insiders", "ms-vscode-remote.remote-ssh"],
  vscodium: [".vscode-oss", "jeanp413.open-remote-ssh"],
};

// The editor may use a non-default profile. An absent extension is a hint, never permission
// to install software or to change the editor's settings.
export async function missingSshExtension(home: string, editor: EditorId) {
  const spec = extensions[editor];
  if (!spec) return null;
  const [profile, recommended] = spec;
  const registry = NodePath.join(home, profile, "extensions", "extensions.json");
  try {
    const items: unknown = JSON.parse(await NodeFSP.readFile(registry, "utf8"));
    if (
      Array.isArray(items) &&
      items.some(
        (item) =>
          typeof item?.identifier?.id === "string" &&
          /[.](?:open-)?remote-ssh$/iu.test(item.identifier.id),
      )
    )
      return null;
  } catch {
    // A new profile has no registry until the first extension is installed.
  }
  return recommended;
}

async function readConfig(path: string) {
  const stat = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return null;
  const uid = NodeOS.userInfo().uid;
  if (!stat.isFile() || stat.nlink !== 1 || (uid !== -1 && stat.uid !== uid)) {
    throw new Error("Not a user-owned SSH config.");
  }
  const bytes = await NodeFSP.readFile(path);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes) || text.includes("\0"))
    throw new Error("Invalid SSH config.");
  return text;
}

// An earlier Host * or Include may consume the first ProxyCommand. Only trust our own
// consecutive prefix and comments, never an identical stanza embedded in user settings.
function withoutEditorRules(text: string, rule: string, alias: string) {
  const header =
    /(?:[ \t]*(?:#[^\r\n]*)?\r?\n|Host pac-server-[A-Za-z0-9-]+\r?\n  Include "[^"\r\n]+"\r?\n  ProxyCommand false\r?\nHost \*\r?\n\r?\n)/uy;
  let start = 0;
  let kept = "";
  while (header.lastIndex < text.length) {
    const offset = header.lastIndex;
    if (text.startsWith(rule, offset)) {
      // Remove every exact copy in the managed prefix so revocation cannot leave a grant behind.
      kept += text.slice(start, offset);
      start = offset + rule.length;
      header.lastIndex = start;
    } else if (!header.test(text)) break;
  }
  const remaining = kept + text.slice(start);
  const conflict = remaining
    .toLowerCase()
    .split(/\r?\n/u)
    .some((line) => {
      const fields = line
        .split("#", 1)[0]!
        .trim()
        .split(/[\s="]+/u);
      return fields[0] === "host" && fields.includes(alias.toLowerCase());
    });
  if (conflict) throw new Error("Conflicting SSH alias.");
  return remaining;
}

export async function editorSshConfig(home: string, alias: string, configFile: string) {
  const file = configFile.split(NodePath.sep).join("/");
  // OpenSSH expands wildcard paths, environment variables and tokens even inside quotes.
  if (
    !computerIdFromAlias(alias) ||
    !NodePath.isAbsolute(configFile) ||
    /["\\\r\n\0%$*?[\]{}]/u.test(file)
  )
    throw new Error("Invalid SSH include.");
  const dir = NodePath.join(home, ".ssh");
  const config = NodePath.join(dir, "config");
  const original = await readConfig(config);
  const text = original ?? "";
  // A missing route after logout must never fall through to DNS or the user's proxy.
  const rule = [
    marker,
    "Host " + alias,
    '  Include "' + file + '"',
    "  ProxyCommand false",
    "Host *",
    "",
    "",
  ].join(text.includes("\r\n") ? "\r\n" : "\n");
  const remaining = withoutEditorRules(text, rule, alias);
  const installed = remaining !== text;
  return {
    installed,
    // Toggle just the exact rule the user reviewed. Preserve the remaining bytes, including CRLF.
    async update(allowed: () => boolean) {
      if (!allowed() || (await readConfig(config)) !== original) return false;
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await NodeFSP.lstat(dir)).isDirectory()) return false;
      if (original !== null) await NodeFSP.access(config, NodeFSP.constants.W_OK);
      const next = installed ? remaining : rule + text;
      const id = NodeCrypto.randomUUID();
      const temp = NodePath.join(dir, ".pac-" + id);
      const options = { mode: 0o600, flag: "wx" } as const;
      try {
        await NodeFSP.writeFile(temp, next, options);
        if (original !== null) {
          const backups = NodePath.join(home, PAC_HOME_DIRECTORY_NAME, "backups");
          await NodeFSP.mkdir(backups, { recursive: true, mode: 0o700 });
          await NodeFSP.writeFile(NodePath.join(backups, "ssh-config-" + id), original, options);
        }
        if ((await readConfig(config)) !== original || !allowed()) return false;
        if (original === null) await NodeFSP.link(temp, config);
        else await NodeFSP.rename(temp, config);
        return true;
      } finally {
        await NodeFSP.rm(temp, { force: true });
      }
    },
  };
}

export async function hasEditorRoute(route: PublishedRoute) {
  try {
    const stats = await Promise.all(route.requiredFiles.map((file) => NodeFSP.lstat(file)));
    return (
      stats.every((stat) => stat.isFile() && stat.size > 0) &&
      (await NodeFSP.readFile(route.configFile, "utf8")) === route.configText
    );
  } catch {
    return false;
  }
}
