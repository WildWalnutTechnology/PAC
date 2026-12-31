import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

const limit = 256 * 1024;
const read = (path) => {
  const stat = NodeFS.lstatSync(path);
  if (!stat.isFile() || stat.size === 0 || stat.size > limit)
    throw new Error(`Expected a regular app source file: ${path}`);
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    NodeFS.readFileSync(path),
  );
};

const source = JSON.stringify({ html: read("index.html"), server: read("server.mjs") });
const bytes = Buffer.byteLength(source);
if (bytes > limit) throw new Error("App Center source package exceeds 256 KiB.");
console.log(
  JSON.stringify({ bytes, sha256: NodeCrypto.createHash("sha256").update(source).digest("hex") }),
);
