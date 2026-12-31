// oxlint-disable effecttsgo/node-builtin-import -- Build step, outside Effect.
/**
 * Names the bundled Pi "pacli": commands, help and the terminal title say pacli, its settings
 * variables are PACLI_*, and its data folder is ~/.pacli. Pi reads this from its own package.json
 * (`piConfig`), so set it there. Run after every install (stage.sh does); running again changes
 * nothing.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const root = NodePath.dirname(new URL(import.meta.url).pathname);
const file = NodePath.join(
  root,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "package.json",
);
const own = JSON.parse(NodeFS.readFileSync(NodePath.join(root, "package.json"), "utf8"));
const pi = JSON.parse(NodeFS.readFileSync(file, "utf8"));
if (pi.version !== own.version)
  throw new Error(`pacli ${own.version} expects Pi ${own.version}, found ${pi.version}`);
pi.piConfig = own.piConfig;
NodeFS.writeFileSync(file, `${JSON.stringify(pi, null, 2)}\n`);

// Wrap only the help templates of the pinned release. Do not intercept console
// output, command arguments, extension output, credentials or RPC messages.
const dist = NodePath.join(NodePath.dirname(file), "dist");
const helpPages = [
  ["cli/args.js", 1],
  ["cli/auth-command.js", 1],
  ["package-manager-cli.js", 5],
  ["extensions/mcp/cli.js", 1],
] as const;
for (const [path, expected] of helpPages) {
  const target = NodePath.join(dist, path);
  const source = NodeFS.readFileSync(target, "utf8");
  if (source.startsWith("import { pacliHelp }")) continue;
  let count = 0;
  const patched =
    path === "extensions/mcp/cli.js"
      ? source.replace("log(HELP);", () => {
          count++;
          return "log(pacliHelp(HELP));";
        })
      : source.replace(
          /console\.log\((\x60(?:\$\{chalk\.bold\((?:APP_NAME|"Usage:")\)\}|Usage:)[\s\S]*?\x60)\);/g,
          (_, template: string) => {
            count++;
            const flags = path === "cli/args.js" ? ", extensionFlagsText" : "";
            return "console.log(pacliHelp(" + template + flags + "));";
          },
        );
  if (count !== expected) throw new Error("Unexpected Pacli help templates in " + path);
  const helper = NodePath.relative(NodePath.dirname(target), NodePath.join(root, "src", "help.ts"))
    .split(NodePath.sep)
    .join("/");
  NodeFS.writeFileSync(
    target,
    "import { pacliHelp } from " + JSON.stringify(helper) + ";\n" + patched,
  );
}
// Pi exits explicitly after these two help paths. A pipe can still have
// buffered UTF-8 bytes at that point. Queue a callback after the help write,
// leaving interactive output, RPC and the exit behavior of other commands alone.
for (const [path, call] of [
  ["main.js", "printHelp(extensionFlags);"],
  ["package-manager-cli.js", "printPackageCommandHelp(options.command);"],
] as const) {
  const target = NodePath.join(dist, path);
  const source = NodeFS.readFileSync(target, "utf8");
  const flushed =
    call + '\n        await new Promise((resolve) => process.stdout.write("", resolve));';
  if (source.includes(flushed)) continue;
  if (source.split(call).length !== 2) throw new Error("Unexpected Pacli help call in " + path);
  NodeFS.writeFileSync(target, source.replace(call, flushed));
}
process.stdout.write(`branded Pi ${pi.version} as ${own.piConfig.name}\n`);
