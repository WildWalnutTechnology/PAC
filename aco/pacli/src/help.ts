// oxlint-disable effecttsgo/node-builtin-import -- Standalone CLI without workspace dependencies.
import { stripVTControlCharacters } from "node:util";
import { locale } from "./locale.ts";
import help from "./help.json" with { type: "json" };

// Pi's built-in help assumes Pi owns self-updates and stores credentials in
// ~/.pi/agent. Pacli is part of ACO and uses PACLI_HOME (default ~/.pacli).
function branded(line: string): string {
  if (line.includes("Update pi, extensions, or model catalogs"))
    return "  pacli update [source]          Update extensions or models. Pacli is updated with ACO.";
  if (line.includes("PACLI_CODING_AGENT_DIR") && line.includes("Config directory (default:"))
    return "  PACLI_HOME                       - Config directory (default: ~/.pacli, overridden by --agent-dir)";
  if (line.includes("PI_SELF_UPDATE_COMMAND"))
    return "  PACLI_HOST                       - Run standalone or with a host (e.g. PAC or BOTS)";
  return line
    .replace(/^  pi auth /, "  pacli auth ")
    .replaceAll("~/.pi/agent/", "~/.pacli/")
    .replaceAll("~/.pacli/agent", "~/.pacli")
    .replaceAll("PACLI_CODING_AGENT_DIR", "PACLI_HOME");
}

function description(line: string, language: typeof locale): string {
  if (language === "en") return line;
  const text = stripVTControlCharacters(line).trim();
  const labels: Record<string, string> = help[language];
  const translated = (s: string) => (Object.hasOwn(labels, s) ? labels[s]! : s);
  if (Object.hasOwn(labels, text)) return line.replace(text, () => translated(text));
  if (text.startsWith("Alias: ")) return line.replace("Alias:", () => translated("Alias:"));
  // Keep commands, flags, option values and column spacing unchanged. Translate
  // just the quoted natural-language prompts in the examples.
  if (text.startsWith("pacli ") && !text.startsWith("pacli - ") && !text.includes("  "))
    return line.replace(/"([^"]+)"/g, (_, part: string) => '"' + translated(part) + '"');
  const label = text.replace(
    /^(?:# |.*? - |--min-expiry <duration> |-na, --no-approve +|.*? {2,})/,
    "",
  );
  return line.replace(label, () => translated(label));
}

export function pacliHelp(text: string, extensionFlags?: string, language = locale): string {
  // Extension names and descriptions are supplied by the extension itself.
  const flags = extensionFlags?.replace("Extension CLI Flags:", () =>
    description("Extension CLI Flags:", language),
  );
  const parts = extensionFlags ? text.split(extensionFlags) : [text];
  return parts
    .map((part) =>
      part
        .split("\n")
        .map((line) => description(branded(line), language))
        .join("\n"),
    )
    .join(flags ?? "");
}

export function updateHelp(): string {
  // The underlying package manager also advertises self-update flags. ACO
  // owns the executable, so only show the operations available in this host.
  return pacliHelp(
    [
      "Usage:",
      "  pacli update [--extensions|--models|--extension <source>] [--approve|--no-approve]",
      "  pacli update <source>",
      "",
      "Update extensions or models. Pacli is updated with ACO.",
      "",
      "Options:",
      "  --extensions            Update installed packages only",
      "  --models                Refresh model catalogs only",
      "  --extension <source>    Update one package only",
      "  -a, --approve           Trust project-local files for this command",
      "  -na, --no-approve       Ignore project-local files for this command",
    ].join("\n"),
  );
}
