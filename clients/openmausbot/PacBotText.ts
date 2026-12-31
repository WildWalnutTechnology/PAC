import { botLocale, pacLabel, waitDuration } from "./PacLabels";

// The composer transmits Markdown, but ordinary chat (and image syntax)
// should retain the existing thread references without loading new media.
const formatting =
  /^ {0,3}(?:#{1,6}\s|> |[-+*] |\d+[.)] |---$)|`|~~|\*\*|\*[^\s*][^*\n]*\*|(?:^|\s)_[^_\n]+_|__[^_\n]+__/m;

export function hasComposerMarkup(text: string) {
  return !text.includes("![") && formatting.test(text);
}

// The ACP "waiting-model" notice can arrive without a translation key.
// Match only that specific server notice and preserve any reported timeout.
const waiting =
  /^(.{1,120}) is waiting on its model: no reply for (\d+) (s|min), but its request is still open\. Its model provider may be slow or busy(?:; with no tool or question active, the turn may stop after (\d+) (s|min) of silence)?\.$/u;

export function pacWaitNotice(text: string, locale: string): string {
  if (botLocale(locale) === "en" || !text.includes(" is waiting on its model:")) return text;
  const match = waiting.exec(text);
  if (!match) return text;
  const [, name, elapsed, unit, timeout, limitUnit] = match;
  const status = pacLabel(
    "{0} is still waiting for the model to reply after {1}.",
    locale,
    name,
    waitDuration(elapsed + " " + unit, locale),
  );
  if (!timeout) return status;
  const caution = pacLabel(
    "If no tool is running and no question is pending, this turn may stop after {0} without a reply.",
    locale,
    waitDuration(timeout + " " + limitUnit, locale),
  );
  return status + (["zh", "zh-tw", "ja"].includes(botLocale(locale)) ? "" : " ") + caution;
}

// ACP may persist a transient "still waiting" row even after the answer.
// Older notices lack turnId, so never look past the next user message.
export function withoutAnsweredWaits<
  M extends {
    kind: string;
    role: string;
    text?: string;
    turnId?: string;
    tool?: { name: string; ok?: boolean };
  },
>(messages: M[]): M[] {
  let answer: M | undefined;
  const answered = new Set<M>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index]!;
    if (row.role === "user") {
      answer = undefined;
    } else if (row.kind === "text" && row.text?.trim()) {
      answer = row;
    } else if (
      answer &&
      row.kind === "activity" &&
      row.tool?.ok === true &&
      (!row.turnId || row.turnId === answer.turnId) &&
      row.tool.name.startsWith("notice:") &&
      waiting.test(row.tool.name.slice("notice:".length).trim())
    ) {
      answered.add(row);
    }
  }
  return answered.size ? messages.filter((row) => !answered.has(row)) : messages;
}
