import { useGT } from "gt-react";
import { DeleteIcon, LanguagesIcon, SendHorizontalIcon } from "lucide-react";
import { useState, type Ref } from "react";

import { pacHaptic } from "../shell/pacPhone";

export interface KeyTarget {
  readonly onKeys: (codes: readonly string[]) => void;
  readonly onPaste: (text: string) => boolean;
}

const letters = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"];
const numbers = "1234567890";
const shifted = "!@#$%^&*()";
const arrows = [
  ["ArrowLeft", "←"],
  ["ArrowUp", "↑"],
  ["ArrowDown", "↓"],
  ["ArrowRight", "→"],
] as const;
const signs = [
  ["Backquote", "`", "~"],
  ["Minus", "-", "_"],
  ["Equal", "=", "+"],
  ["BracketLeft", "[", "{"],
  ["BracketRight", "]", "}"],
  ["Backslash", "\\", "|"],
  ["Semicolon", ";", ":"],
  ["Quote", "'", '"'],
] as const;

export function ScreenKeyboard({
  keyboardRef,
  ...props
}: KeyTarget & {
  readonly phone?: boolean;
  readonly mac: boolean;
  readonly close: () => void;
  readonly keyboardRef?: Ref<HTMLDivElement>;
  readonly stalled?: boolean;
}) {
  const gt = useGT();
  const [modifiers, setModifiers] = useState<string[]>([]);
  const [textMode, setTextMode] = useState(props.phone === true);
  const [alternate, setAlternate] = useState(false);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const shift = modifiers.includes("ShiftLeft");
  const send = (code: string) => {
    props.onKeys([...modifiers, code]);
    setModifiers([]);
    pacHaptic("selection");
  };
  const key = (code: string, label: string, modifier = false) => (
    <button
      type="button"
      key={code}
      aria-label={label === " " ? gt`Space bar` : label}
      aria-pressed={modifier ? modifiers.includes(code) : undefined}
      onClick={() => {
        if (!modifier) return send(code);
        setModifiers((active) =>
          active.includes(code) ? active.filter((value) => value !== code) : [...active, code],
        );
        pacHaptic("selection");
      }}
    >
      {label}
    </button>
  );
  return (
    <div
      ref={keyboardRef}
      data-pac-screen-keyboard=""
      data-phone-stream-keyboard={props.phone ? "" : undefined}
      inert={props.stalled}
      role="group"
      aria-label={gt`Keyboard`}
    >
      <div data-pac-key-row="">
        {key("Escape", "Esc")}
        {key("ControlLeft", "Ctrl", true)}
        {key("AltLeft", "Alt", true)}
        {key("MetaLeft", props.mac ? "⌘" : "Win", true)}
        {key("Tab", "Tab")}
        {arrows.map(([code, label]) => key(code, label))}
        <button type="button" data-wide="" onClick={props.close}>{gt`Hide`}</button>
      </div>
      {textMode ? (
        <>
          <form
            className="flex min-w-0 items-center gap-2 p-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft) return;
              const sent = props.onPaste(draft);
              setFailed(!sent);
              if (sent) setDraft("");
            }}
          >
            <button type="button" className="size-11" onClick={() => setTextMode(false)}>
              ABC
            </button>
            <input
              autoFocus={props.phone}
              className="h-11 min-w-0 flex-1 rounded-lg bg-white/10 px-3 text-base outline-none"
              value={draft}
              aria-label={gt`Text to paste`}
              placeholder={gt`Text to paste`}
              autoComplete="off"
              autoCapitalize="off"
              onChange={(event) => {
                setDraft(event.target.value);
                setFailed(false);
              }}
            />
            <button
              type="submit"
              className="grid size-11 place-items-center"
              disabled={!draft}
              aria-label={gt`Paste`}
            >
              <SendHorizontalIcon size={18} />
            </button>
          </form>
          {failed && (
            <p
              className="px-3 pb-2 text-xs text-pac-warn"
              role="alert"
            >{gt`Could not paste. Check clipboard sync and the connection.`}</p>
          )}
        </>
      ) : (
        <>
          <div data-pac-key-row="">
            {Array.from(numbers, (value, index) =>
              key("Digit" + value, shift ? shifted.charAt(index) : value),
            )}
          </div>
          {alternate ? (
            <>
              <div data-pac-key-row="">
                {signs.map(([code, plain, upper]) => key(code, shift ? upper : plain))}
              </div>
              <div data-pac-key-row="">
                {Array.from({ length: 12 }, (_, index) =>
                  key("F" + (index + 1), "F" + (index + 1)),
                )}
              </div>
              <div data-pac-key-row="">
                {key("ShiftLeft", "Shift", true)}
                {key("Home", "Home")}
                {key("End", "End")}
                {key("PageUp", "PgUp")}
                {key("PageDown", "PgDn")}
                {key("Delete", "Del")}
                {key("Backspace", "⌫")}
              </div>
            </>
          ) : (
            letters.map((row, index) => (
              <div key={row} data-pac-key-row="" data-offset={index === 1 || undefined}>
                {index === 2 && key("ShiftLeft", "Shift", true)}
                {Array.from(row, (letter) => key("Key" + letter, letter))}
                {index === 2 && (
                  <button
                    type="button"
                    data-wide=""
                    onClick={() => send("Backspace")}
                    aria-label={gt`Backspace`}
                  >
                    <DeleteIcon size={17} />
                  </button>
                )}
              </div>
            ))
          )}
          <div data-pac-key-row="">
            <button
              type="button"
              onClick={() => {
                setModifiers([]);
                setTextMode(true);
              }}
              aria-label={gt`Text to paste`}
            >
              <LanguagesIcon size={16} />
            </button>
            <button type="button" onClick={() => setAlternate(!alternate)}>
              {alternate ? "ABC" : "#+="}
            </button>
            {key("Comma", shift ? "<" : ",")}
            {key("Period", shift ? ">" : ".")}
            <button
              type="button"
              data-pac-key-space=""
              onClick={() => send("Space")}
            >{gt`Space bar`}</button>
            {key("Slash", shift ? "?" : "/")}
            <button type="button" data-primary="" data-wide="" onClick={() => send("Enter")}>
              Enter
            </button>
          </div>
        </>
      )}
    </div>
  );
}
