import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  EllipsisIcon,
  KeyboardIcon,
  KeyboardOffIcon,
  PlusIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { observeResize } from "~/lib/observeResize";
import { pacHaptic, usePacCompact } from "../shell/pacPhone";
import "./phoneTerminal.css";

type Host = { readonly root: RefObject<HTMLElement | null> };

type PhoneTab = {
  readonly id: string;
  readonly number: string;
  readonly label: string;
  readonly process?: string | undefined;
  readonly running?: boolean | undefined;
};

/** The phone's local and linked shells share controls, but their close actions have distinct lifetimes. */
export function PhoneTerminalBar(
  props: Host & {
    readonly computer: string;
    readonly tabs: readonly PhoneTab[];
    readonly activeId: string | null;
    readonly keyboard: boolean;
    readonly onSelect: (id: string) => void;
    readonly onAdd: (() => void) | null;
    readonly onCloseTab: ((id: string) => void) | null;
    readonly onBack: () => void;
    readonly onClose: () => void;
    readonly closeLabel: string;
    readonly newLabel: string;
  },
) {
  const gt = useGT();
  const list = useRef<HTMLDivElement>(null);
  const active = props.tabs.find((tab) => tab.id === props.activeId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the active tab in view after a switch, process label change or rotation.
  useEffect(() => {
    if (props.activeId === null) return;
    const node = list.current;
    const selected = node?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!node || !selected) return;
    return observeResize([node, selected], () => {
      selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }, [props.activeId]);
  const title = gt({ context: "desktop app: a shell on the computer" })`Terminal`;
  return (
    <header data-pac-shell-bar="">
      <button type="button" data-pac-phone-circle="" aria-label={gt`Back`} onClick={props.onBack}>
        <ChevronLeftIcon aria-hidden size={22} />
      </button>
      <div data-pac-shell-heading="">
        <strong>{title}</strong>
        <span className="truncate">{props.computer}</span>
      </div>
      <div role="tablist" aria-label={title} ref={list}>
        {props.tabs.map((tab) => {
          const selected = tab.id === props.activeId;
          const process = tab.process || gt`Shell`;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-label={tab.label}
              aria-selected={selected}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.onSelect(tab.id)}
              onAuxClick={(event) => {
                if (event.button === 1) props.onCloseTab?.(tab.id);
              }}
            >
              {selected && <TerminalIcon aria-hidden size={18} className="shrink-0" />}
              <span className="truncate" data-pac-shell-tab="number">
                {tab.number}  ·  {process}
              </span>
              {selected && (
                <span className="truncate" data-pac-shell-tab="computer">
                  {process}  ·  {props.computer}
                </span>
              )}
              {tab.running && (
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
              )}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        data-pac-phone-circle=""
        data-pac-terminal-new=""
        aria-label={props.newLabel}
        disabled={!props.onAdd}
        onMouseDown={(event) => event.preventDefault()}
        onClick={props.onAdd ?? undefined}
      >
        <PlusIcon aria-hidden size={22} />
      </button>
      {props.keyboard && <TerminalKeyboardButton root={props.root} />}
      <Menu>
        <MenuTrigger aria-label={gt`More`}>
          <EllipsisIcon aria-hidden size={22} />
        </MenuTrigger>
        <MenuPopup align="end" data-pac-shell-menu="">
          {active && props.onCloseTab && (
            <MenuItem density="touch" onClick={() => props.onCloseTab?.(active.id)}>
              <TerminalIcon />
              {gt`Close ${{ name: active.label }}`}
            </MenuItem>
          )}
          <MenuItem density="touch" onClick={props.onClose}>
            <XIcon />
            {props.closeLabel}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </header>
  );
}

export function PhoneTerminalOffline() {
  const gt = useGT();
  return (
    <div data-pac-shell-offline="" role="status">
      <strong>{gt`Offline`}</strong>
      <p>{gt`Your terminal will return automatically when you reconnect.`}</p>
    </div>
  );
}

export function PhoneTerminalEnded({ onOpen }: { readonly onOpen: (() => void) | null }) {
  const gt = useGT();
  return (
    <div data-pac-shell-ended="" role="status">
      <TerminalIcon aria-hidden size={48} />
      <strong>{gt`Shell ended`}</strong>
      {onOpen && (
        <button type="button" onClick={onOpen}>
          <PlusIcon aria-hidden size={19} />
          {gt`Open new shell`}
        </button>
      )}
    </div>
  );
}

function inputOf(root: Host["root"]) {
  const input = root.current?.querySelector<HTMLTextAreaElement>(
    "textarea[data-workspace-focus-default], [data-pac-active-terminal] textarea.t3-ghostty-input",
  );
  return input?.isConnected && !input.readOnly && !input.closest("[hidden], [inert]")
    ? input
    : null;
}

export function TerminalKeyboardButton({ root }: Host) {
  const gt = useGT();
  return (
    <button
      type="button"
      className="grid size-11 shrink-0 place-items-center text-muted-foreground"
      data-pac-touch-keyboard=""
      aria-label={gt`Keyboard`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const input = inputOf(root);
        if (!input) return;
        if (input === input.ownerDocument.activeElement) input.blur();
        else input.focus({ preventScroll: true });
      }}
    >
      <KeyboardIcon size={19} />
      <KeyboardOffIcon size={19} />
    </button>
  );
}

const primary = [
  ["Esc", "Escape"],
  ["Tab", "Tab"],
  ["⌃C", "c"],
  ["←", "ArrowLeft"],
  ["↑", "ArrowUp"],
  ["↓", "ArrowDown"],
  ["→", "ArrowRight"],
] as const;
const extra = [
  ["⌃D", "d"],
  ["⌃A", "a"],
  ["⌃E", "e"],
  ["⌃L", "l"],
  ["⌃Z", "z"],
  ["⌃R", "r"],
  ["⌃U", "u"],
  ["Home", "Home"],
  ["End", "End"],
  ["PgUp", "PageUp"],
  ["PgDn", "PageDown"],
  ["Del", "Delete"],
] as const;

/** Ghostty owns mode-dependent escape sequences, composition and write-access checks. */
function press(input: HTMLTextAreaElement, key: string) {
  const ctrlKey = key.length === 1;
  const code = ctrlKey ? "Key" + key.toUpperCase() : key;
  for (const type of ["keydown", "keyup"]) {
    input.dispatchEvent(
      new KeyboardEvent(type, { key, code, ctrlKey, bubbles: true, cancelable: true }),
    );
  }
}

export function TerminalKeys({ root }: Host) {
  const gt = useGT();
  const phone = usePacCompact();
  const [more, setMore] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- some soft keyboards only emit beforeinput for Return and deletion on Ghostty's empty textarea.
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const beforeInput = (event: InputEvent) => {
      if (event.defaultPrevented || !event.cancelable || event.isComposing) return;
      const key =
        event.inputType === "deleteContentBackward"
          ? "Backspace"
          : event.inputType === "insertLineBreak"
            ? "Enter"
            : null;
      if (!key) return;
      const input = inputOf(root);
      if (!input || input !== event.target || input.value !== "") return;
      event.preventDefault();
      press(input, key);
    };
    node.addEventListener("beforeinput", beforeInput);
    return () => node.removeEventListener("beforeinput", beforeInput);
  }, [root]);

  const keyButtons = (keys: typeof primary | typeof extra) =>
    keys.map(([label, key]) => (
      <button
        key={key}
        type="button"
        className="h-11 min-w-9 flex-1 rounded-lg px-1 text-pac-md font-medium active:bg-white/15"
        aria-label={key.length === 1 ? "Control + " + key.toUpperCase() : key}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const input = inputOf(root);
          if (!input) return;
          input.focus({ preventScroll: true });
          press(input, key);
          pacHaptic("selection");
        }}
      >
        {label}
      </button>
    ));
  return (
    <div
      data-pac-touch-terminal-keys=""
      role="group"
      aria-label={gt`Terminal shortcuts`}
      className="shrink-0 items-center px-1"
    >
      {phone ? (
        <>
          <div data-pac-shell-extra="">{keyButtons(extra)}</div>
          <div data-pac-shell-primary="">{keyButtons(primary)}</div>
        </>
      ) : (
        <div
          key={String(more)}
          className="flex min-w-0 flex-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
        >
          {keyButtons(more ? extra : primary)}
        </div>
      )}
      <button
        type="button"
        className="grid size-11 shrink-0 place-items-center rounded-lg aria-pressed:bg-white/15"
        aria-label={gt`More`}
        aria-pressed={more}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setMore(!more)}
      >
        <EllipsisIcon size={19} />
      </button>
    </div>
  );
}
