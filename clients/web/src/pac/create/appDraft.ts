import type { UnknownContextRecord } from "@t3tools/contracts";
import {
  PAC_APP_MENTION_KIND,
  PAC_CREATE_APP_ID,
  PAC_CREATE_APP_INSTRUCTIONS,
  pacAppMentionId,
} from "@t3tools/pac-contracts";
import {
  collectComposerContextReferences,
  isInsideMarkdownCode,
} from "@t3tools/shared/composerContextReferences";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { isPacProduct } from "../product";

const contextId = pacAppMentionId(PAC_CREATE_APP_ID)!;

export function createAppPrompt(label: string): string {
  return formatInlineContextReference({ kind: PAC_APP_MENTION_KIND, contextId, label }) + " ";
}

export function isCreateAppReference(ref: { kind: string; contextId: string }) {
  return ref.kind === PAC_APP_MENTION_KIND && ref.contextId === contextId;
}

function createAppReference(prompt: string) {
  if (!prompt.includes(contextId)) return undefined;
  return collectComposerContextReferences(prompt).find(
    (ref) => isCreateAppReference(ref) && !isInsideMarkdownCode(prompt, ref.start),
  );
}

export function hasCreateAppMention(prompt: string): boolean {
  return createAppReference(prompt) !== undefined;
}

// Older ACO versions interpret every recordless pac-app chip as a request to open an installed app.
export function createAppContextRecords(messageText: string | undefined): UnknownContextRecord[] {
  if (!messageText || !isPacProduct()) return [];
  const ref = createAppReference(messageText);
  if (!ref) return [];
  return [
    {
      version: 1,
      kind: ref.kind,
      contextId: ref.contextId,
      label: ref.label,
      payload: { instructions: PAC_CREATE_APP_INSTRUCTIONS },
    },
  ];
}
