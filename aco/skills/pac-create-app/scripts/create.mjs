import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [slug, title] = process.argv.slice(2);
const name = title?.trim();
if (process.argv.length !== 4 || !slug || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug) || !name) {
  console.error("Usage: node create.mjs <lowercase-folder-name> <app-title>");
  process.exit(1);
}

const safeTitle = name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const image = `localhost/pac-${slug}-${NodeCrypto.randomBytes(6).toString("hex")}:v1`;
const request = JSON.stringify({ custom: { name, image, port: 8080, network: "none" } });
NodeFS.mkdirSync(slug);
for (const file of ["index.html", "server.mjs", "Dockerfile", ".dockerignore"]) {
  const template = NodeFS.readFileSync(new URL(`../assets/${file}`, import.meta.url), "utf8");
  NodeFS.writeFileSync(
    NodePath.join(slug, file),
    template.replaceAll("{{title}}", () => safeTitle),
    { flag: "wx" },
  );
}
NodeFS.writeFileSync(NodePath.join(slug, "pac-install.json"), request + "\n", { flag: "wx" });
console.log(request);
