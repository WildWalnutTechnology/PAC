import type { AppAskAgentEvent } from "./AppWindow";

/** Only insert a reference into an editable draft. App messages never submit a turn. */
export function appDraftText(input: AppAskAgentEvent): string {
  const { appId, target, selection } = input;
  const reference = selection
    ? JSON.stringify({ appId, target, selection })
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")
    : "";
  return [input.prompt, reference].filter(Boolean).join("\n");
}

export function appendAppDraft(existing: string | null | undefined, text: string): string {
  if (!text || existing?.endsWith(text)) return existing ?? "";
  return existing?.trim() ? existing + "\n" + text : text;
}
