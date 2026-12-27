/**
 * 密码箱 · 卡片存入: the checkbox on an agent's secret card that also keeps the typed value in the
 * vault (设置 · 密码箱), so later sessions can use it without asking again. On by default.
 */
import { T, useGT } from "gt-react";
import { useId } from "react";

import { Checkbox } from "../../components/ui/checkbox";

export function SaveToVaultToggle(props: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  const gt = useGT();
  return (
    <label
      htmlFor={id}
      className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground"
      // The card focuses its empty input on any other click.
      onClick={(event) => event.stopPropagation()}
    >
      <Checkbox
        id={id}
        aria-describedby={`${id}-hint`}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(checked) => props.onCheckedChange(checked === true)}
      />
      <span>
        {gt`Add to vault`} · {gt`All sessions and BOTS`}
      </span>
      <span id={`${id}-hint`} hidden>
        <T>Also keep it in the vault, so later sessions can use it without asking</T>
      </span>
    </label>
  );
}
