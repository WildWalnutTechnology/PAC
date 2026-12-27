import { voiceMessageDuration } from "@t3tools/shared/speech";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { ReactElement } from "react";

import type { ComposerDraftContextRecord } from "~/components/composerContextPresentation";
import { isPacProduct } from "../product";
import { usePacCompact } from "../shell/pacPhone";

export function phoneAttachment(
  entry: ComposerDraftContextRecord | undefined,
  remove: (() => void) | undefined,
  chip: ReactElement,
) {
  if (!remove || (entry?.kind !== "file" && entry?.kind !== "image") || !isPacProduct()) {
    return chip;
  }
  // The voice player already has its own remove button.
  if (entry.kind === "file" && voiceMessageDuration(entry.record) !== null) return chip;
  return (
    <PhoneAttachment name={entry.record.name} remove={remove}>
      {chip}
    </PhoneAttachment>
  );
}

function PhoneAttachment(props: { name: string; remove: () => void; children: ReactElement }) {
  const compact = usePacCompact();
  const gt = useGT();
  if (!compact) return props.children;
  return (
    <span data-phone-attachment="">
      {props.children}
      <button
        type="button"
        data-phone-remove=""
        aria-label={gt`Remove ${{ name: props.name }}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          props.remove();
        }}
      >
        <XIcon size={16} aria-hidden="true" />
      </button>
    </span>
  );
}
