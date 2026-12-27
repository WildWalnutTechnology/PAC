import { useGT } from "gt-react";
import { type CSSProperties, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { usePacCompact } from "../shell/pacPhone";

export function RenameInput(props: {
  readonly name: string;
  readonly keepExtension?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly onDone: (name: string, keyboard: boolean) => void;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const [value, setValue] = useState(props.name);
  // Enter or Escape ends the edit; the blur that follows must not end it again.
  const done = useRef(false);
  const finish = (name: string, keyboard: boolean) => {
    if (done.current) return;
    done.current = true;
    props.onDone(name, keyboard);
  };
  const dot = props.keepExtension ? props.name.lastIndexOf(".") : -1;
  return (
    <input
      style={props.style}
      autoFocus
      enterKeyHint="done"
      aria-label={gt`New name`}
      value={value}
      onFocus={(event) => event.target.setSelectionRange(0, dot > 0 ? dot : value.length)}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Escape") event.preventDefault();
        if (event.key === "Enter") finish(value, true);
        if (event.key === "Escape") finish(props.name, true);
      }}
      onBlur={() => finish(value, false)}
      className={cn(
        "h-6 min-w-0 flex-1 rounded border border-info/70 bg-background px-1.5 text-sm text-foreground outline-none",
        compact && "min-h-11 rounded-lg px-2 text-base",
        props.className,
      )}
    />
  );
}
