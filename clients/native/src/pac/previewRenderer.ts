// oxlint-disable effecttsgo/node-builtin-import -- Verify a local Mac preview tree against the install receipt.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

// Match preview-mac.py's path-component order and hash each file's bytes, not archive metadata.
// The parent is private to the preview user. Neither links nor a configurable server are allowed.
export async function verifyPreviewRenderer(directory: string): Promise<boolean> {
  if ((await NodeFS.realpath(directory)) !== directory) return false;
  const receipt = directory + ".digest";
  if (!(await NodeFS.lstat(receipt)).isFile()) return false;
  const digest = NodeCrypto.createHash("sha256");
  async function walk(relative: string): Promise<void> {
    const entries = await NodeFS.readdir(NodePath.join(directory, relative), { withFileTypes: true });
    entries.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
    for (const entry of entries) {
      const name = NodePath.join(relative, entry.name);
      if (entry.isDirectory()) {
        await walk(name);
      } else {
        if (!entry.isFile()) throw new Error("Unexpected entry in Mac preview UI.");
        const bytes = await NodeFS.readFile(NodePath.join(directory, name));
        digest.update(name + "\0").update(NodeCrypto.createHash("sha256").update(bytes).digest("hex"));
      }
    }
  }
  await walk("");
  return digest.digest("hex") === (await NodeFS.readFile(receipt, "utf8"));
}

export async function acknowledgePreview(root: string, selection: string): Promise<void> {
  const marker = NodePath.join(root, "preview-loaded");
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Bind the receipt to this Electron process.
  const data = `${process.pid} ${selection}\n`;
  const temp = marker + "." + NodeCrypto.randomUUID();
  await NodeFS.writeFile(temp, data, { mode: 0o600, flag: "wx" });
  await NodeFS.rename(temp, marker);
}
