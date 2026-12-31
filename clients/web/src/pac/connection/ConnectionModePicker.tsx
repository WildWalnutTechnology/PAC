import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

import { Spinner } from "~/components/ui/spinner";

import { pacBridge } from "../account/pacAccountStore";
import { Segmented } from "../settings/ui";
import type { PacConnectionChoice } from "./computerSync.logic";

/** Only a host that can refuse relays by itself offers Direct. The iPhone App cannot. */
export const canRefuseRelays = () => pacBridge()?.setDirectOnly !== undefined;

/** One sentence on what the choice does, shared by the account menu and Settings. */
export function useConnectionChoiceNote(choice: PacConnectionChoice | "switching" | null) {
  const gt = useGT();
  if (choice === "direct-only")
    return gt`Only direct connections on this device, usually with lower latency. The cloud computer may see your public IP.`;
  if (choice === "direct")
    return gt`Tries a direct connection first, then PAC Channel. The cloud computer may see your public IP.`;
  if (choice === "gateway")
    return gt`Always goes through PAC’s encrypted channel. PAC won’t try a direct connection.`;
  return null;
}

/** The account API keeps its original mode names. Auto can currently be using PAC Channel. */
export function ConnectionModePicker(props: {
  readonly label: string;
  readonly mode: PacConnectionChoice | "switching";
  readonly disabled?: boolean;
  readonly phoneList?: boolean;
  /** Three equal segments across the whole width. */
  readonly fill?: boolean;
  readonly allowDirectOnly?: boolean;
  readonly onChange: ((mode: PacConnectionChoice) => void) | null;
}) {
  const gt = useGT();
  const labels: Record<PacConnectionChoice, string> = {
    "direct-only": gt({ context: "connection path, peer to peer" })`Direct`,
    direct: gt`Auto`,
    gateway: gt`PAC Channel`,
  };
  if (props.mode === "switching") {
    return (
      <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner size="sm" />
        {gt`Switching…`}
      </span>
    );
  }
  if (!props.onChange) return <span>{labels[props.mode]}</span>;
  const choices: ReadonlyArray<PacConnectionChoice> =
    (props.allowDirectOnly ?? canRefuseRelays()) || props.mode === "direct-only"
      ? ["direct-only", "direct", "gateway"]
      : ["direct", "gateway"];
  if (props.phoneList) {
    return (
      <div data-network-rows="mode" role="group" aria-label={props.label}>
        {choices.map((mode) => (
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
    <Segmented<PacConnectionChoice>
      label={props.label}
      value={props.mode}
      disabled={props.disabled ?? false}
      fill={props.fill ?? false}
      options={choices.map((value) => ({ value, label: labels[value] }))}
      onChange={(mode) => {
        if (mode !== props.mode) props.onChange?.(mode);
      }}
    />
  );
}
