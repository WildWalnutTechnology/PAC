import { useGT } from "gt-react";
import { CircleXIcon, SearchIcon } from "lucide-react";
import { useRef } from "react";
import { PhoneDictation } from "./PhoneDictation";

export function BotSearch(props: {
  label: string;
  value: string;
  change: (text: string) => void;
  cancel?: () => void;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div
        data-bot-search=""
        className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-full ps-4"
      >
        <SearchIcon aria-hidden size={20} strokeWidth={1.8} />
        <input
          type="search"
          ref={input}
          autoFocus={!!props.cancel}
          enterKeyHint="search"
          value={props.value}
          placeholder={props.label}
          aria-label={props.label}
          data-bot-text="body tracking"
          className="min-h-11 min-w-0 flex-1 appearance-none bg-transparent text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => props.change(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              if (props.value) props.change("");
              else props.cancel?.();
            }
          }}
        />
        {props.value ? (
          <button
            type="button"
            aria-label={gt`Clear search`}
            onClick={() => {
              props.change("");
              input.current?.focus();
            }}
            className="grid size-11 place-items-center"
          >
            <CircleXIcon size={19} />
          </button>
        ) : (
          !props.cancel && <PhoneDictation value={props.value} onText={props.change} />
        )}
      </div>
      {props.cancel && (
        <button
          type="button"
          data-bot-text="body"
          className="min-h-11 min-w-11 shrink-0 font-medium text-(--bot-purple)"
          onClick={props.cancel}
        >{gt`Cancel`}</button>
      )}
    </div>
  );
}

export function BotFilters<T extends string>(props: {
  label: string;
  options: readonly { id: T; label: string }[];
  selected: T;
  onSelect: (id: T) => void;
  segmented?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={props.label}
      data-bot-filter={props.segmented ? "segments" : "chips"}
    >
      {props.options.map(({ id, label }) => (
        <button
          type="button"
          key={id}
          aria-pressed={props.selected === id}
          onClick={() => props.onSelect(id)}
        >
          <span className="block truncate">{label}</span>
        </button>
      ))}
    </div>
  );
}
