import type { PacConnectionMode } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

import { Spinner } from "~/components/ui/spinner";

import { Segmented } from "../settings/ui";

/** The account API keeps its original mode names. Either mode can currently be using a relay. */
export function ConnectionModePicker(props: {
  readonly label: string;
  readonly mode: PacConnectionMode | "switching";
  readonly disabled?: boolean;
  readonly phoneList?: boolean;
  readonly onChange: ((mode: PacConnectionMode) => void) | null;
}) {
  const gt = useGT();
  const labels = { direct: gt`Auto`, gateway: gt`Relay only` };
  if (props.mode === "switching") {
    return (
      <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner size="sm" />
        {gt`Switching…`}
      </span>
    );
  }
  if (!props.onChange) return <span>{labels[props.mode]}</span>;
  if (props.phoneList) {
    return (
      <div data-network-rows="mode" role="group" aria-label={props.label}>
        {(["direct", "gateway"] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            aria-pressed={props.mode === mode}
            disabled={props.disabled}
            onClick={() => {
              if (mode !== props.mode) props.onChange?.(mode);
            }}
          >
            {labels[mode]}
            {props.mode === mode && <CheckIcon aria-hidden size={21} strokeWidth={2.5} />}
          </button>
        ))}
      </div>
    );
  }
  return (
    <Segmented<PacConnectionMode>
      label={props.label}
      value={props.mode}
      disabled={props.disabled ?? false}
      options={[
        { value: "direct", label: labels.direct },
        { value: "gateway", label: labels.gateway },
      ]}
      onChange={(mode) => {
        if (mode !== props.mode) props.onChange?.(mode);
      }}
    />
  );
}
