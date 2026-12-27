import { FontFamilyPicker } from "~/components/settings/FontFamilyPicker";

import { fontSizeOptions } from "./data.logic";
import { PacSelect } from "./ui";

export function FontControls(props: {
  readonly familyLabel: string;
  readonly defaultFamily: string;
  readonly selectedFamily: string;
  readonly requireMonospace?: boolean;
  readonly onFamilyChange: (family: string) => void;
  readonly sizeLabel: string;
  readonly size: number;
  readonly range: readonly [number, number];
  readonly onSizeChange: (size: number) => void;
}) {
  return (
    <div
      data-pac-font-controls=""
      className="grid w-[278px] max-w-full grid-cols-[minmax(0,1fr)_90px] items-center gap-2"
    >
      <FontFamilyPicker
        triggerSize="pac-settings"
        ariaLabel={props.familyLabel}
        defaultFamily={props.defaultFamily}
        selectedFamily={props.selectedFamily}
        requireMonospace={props.requireMonospace ?? false}
        onSelect={props.onFamilyChange}
      />
      <PacSelect
        label={props.sizeLabel}
        width={90}
        value={String(props.size)}
        options={fontSizeOptions(...props.range)}
        onChange={(value) => props.onSizeChange(Number(value))}
      />
    </div>
  );
}
