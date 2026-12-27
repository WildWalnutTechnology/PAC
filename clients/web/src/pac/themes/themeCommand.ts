import { PAC_THEME_MENTION_ID, PAC_THEME_MENTION_KIND } from "@t3tools/pac-contracts";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";

export function themeCommand(label: string) {
  return formatInlineContextReference({
    kind: PAC_THEME_MENTION_KIND,
    contextId: PAC_THEME_MENTION_ID,
    label,
  });
}

export function containsThemeCommand(prompt: string): boolean {
  return (
    prompt.includes(PAC_THEME_MENTION_ID) &&
    collectComposerContextReferences(prompt).some(
      (ref) => ref.kind === PAC_THEME_MENTION_KIND && ref.contextId === PAC_THEME_MENTION_ID,
    )
  );
}
