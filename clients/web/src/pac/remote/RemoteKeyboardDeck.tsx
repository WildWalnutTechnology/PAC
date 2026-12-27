import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  PlusIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { comboInputs } from "../connection/remoteScreenKeys";
import type { ScreenInput } from "../connection/remoteScreenSession";
import {
  KEY_GROUPS,
  keyLegend,
  MAX_CHORDS,
  MAX_SHORTCUTS,
  MODIFIERS,
  readShortcuts,
  type Shortcut,
  shortcutLabel,
  validChord,
} from "./remoteKeyboardDeck.logic";

const button =
  "inline-flex min-h-8 min-w-8 shrink-0 touch-manipulation items-center justify-center gap-1 rounded-md px-1 text-xs whitespace-nowrap hover:bg-foreground/10 active:bg-foreground/15 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40 aria-pressed:bg-pac-action aria-pressed:text-pac-ink pointer-coarse:min-h-11 pointer-coarse:min-w-11 [&_svg]:size-4";
const keycap = cn(button, "bg-foreground/5 font-medium");
type Group = keyof typeof KEY_GROUPS;

interface KeyboardDeckProps {
  readonly deviceId: string;
  readonly mac: boolean;
  readonly send: (input: ScreenInput) => void;
  readonly onClose: () => void;
}

export function RemoteKeyboardDeck(props: KeyboardDeckProps) {
  return <KeyboardDeck key={props.deviceId} {...props} />;
}

function KeyboardDeck({ deviceId, mac, send, onClose }: KeyboardDeckProps) {
  const gt = useGT();
  const storageKey = `pac:screen-shortcuts:v1:${deviceId}`;
  const [shortcuts, setShortcuts] = useState<readonly Shortcut[]>(() => {
    try {
      return readShortcuts(window.localStorage.getItem(storageKey));
    } catch {
      return [];
    }
  });
  const [group, setGroup] = useState<Group>("ABC");
  const [collapsed, setCollapsed] = useState(false);
  const [modifiers, setModifiers] = useState<readonly string[]>([]);
  const [draft, setDraft] = useState<Shortcut | null>(null);
  const [playing, setPlaying] = useState<Shortcut | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const cancel = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setPlaying(null);
    setModifiers([]);
  };
  const stop = useEffectEvent(cancel);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop a pending shortcut if the device loses focus or the authorized keyboard disappears
  useEffect(() => {
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, []);

  const save = (next: readonly Shortcut[]) => {
    setShortcuts(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // If local storage is unavailable, keep the shortcuts for this session.
    }
  };
  const play = (shortcut: Shortcut) => {
    cancel();
    const step = (index: number) => {
      const chord = shortcut[index];
      if (!chord || document.hidden || !document.hasFocus()) return cancel();
      for (const input of comboInputs(chord)) send(input);
      if (index + 1 === shortcut.length) return cancel();
      setPlaying(shortcut);
      timer.current = window.setTimeout(() => step(index + 1), 120);
    };
    step(0);
  };
  const press = (code: string) => {
    if (MODIFIERS.includes(code)) {
      setModifiers(
        modifiers.includes(code) ? modifiers.filter((key) => key !== code) : [...modifiers, code],
      );
      return;
    }
    const chord = [...modifiers, code];
    if (!draft) return play([chord]);
    if (draft.length < MAX_CHORDS && validChord(chord)) {
      setDraft([...draft, chord]);
      setModifiers([]);
    }
  };

  const key = (code: string) => {
    const modifier = MODIFIERS.includes(code);
    const label = keyLegend(code, mac, modifiers.includes("ShiftLeft"));
    return (
      <button
        type="button"
        className={keycap}
        key={code}
        aria-label={
          code.startsWith("Arrow") || ["Backspace", "Space", "Enter"].includes(code) ? code : label
        }
        aria-pressed={modifier ? modifiers.includes(code) : undefined}
        disabled={
          draft !== null &&
          (draft.length >= MAX_CHORDS || (!modifier && !validChord([...modifiers, code])))
        }
        onClick={() => press(code)}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      role="toolbar"
      aria-label={gt`On-screen keyboard`}
      onKeyDown={(event) => {
        if (event.repeat) event.preventDefault();
        if (event.key === "Escape") {
          event.stopPropagation();
          cancel();
          if (draft) setDraft(null);
          else onClose();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) cancel();
      }}
      onPointerDown={() => {
        if (timer.current !== undefined) cancel();
      }}
      className="@container/keyboard flex max-h-[min(48%,20rem)] shrink-0 flex-col gap-1 border-t border-border bg-background p-2 text-foreground select-none"
    >
      <div className="flex shrink-0 items-center gap-1">
        {draft ? (
          <>
            <div role="status" className="min-w-0 flex-1 overflow-x-auto text-xs">
              {draft.length
                ? shortcutLabel(draft, mac)
                : gt`Choose a modifier and a key, or a function key. Add up to four steps.`}
            </div>
            <button
              type="button"
              className={button}
              aria-label={gt`Undo`}
              disabled={!draft.length}
              onClick={() => {
                setDraft(draft.slice(0, -1));
                setModifiers([]);
              }}
            >
              <Undo2Icon />
            </button>
            <button
              type="button"
              className={button}
              aria-label={gt`Save shortcut`}
              disabled={!draft.length}
              onClick={() => {
                const id = JSON.stringify(draft);
                save([draft, ...shortcuts.filter((item) => JSON.stringify(item) !== id)]);
                setDraft(null);
                setModifiers([]);
              }}
            >
              <CheckIcon />
            </button>
            <button
              type="button"
              className={button}
              aria-label={gt`Cancel`}
              onClick={() => {
                setDraft(null);
                setModifiers([]);
              }}
            >
              <XIcon />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={button}
              aria-expanded={!collapsed}
              aria-label={collapsed ? gt`Expand keyboard` : gt`Collapse keyboard`}
              onClick={() => {
                cancel();
                setCollapsed(!collapsed);
              }}
            >
              {collapsed ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </button>
            <button
              type="button"
              className={button}
              disabled={shortcuts.length >= MAX_SHORTCUTS}
              onClick={() => {
                cancel();
                setCollapsed(false);
                setDraft([]);
              }}
            >
              <PlusIcon />
              {gt`New shortcut`}
            </button>
            <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
              {shortcuts.map((shortcut) => {
                const name = shortcutLabel(shortcut, mac);
                return (
                  <div
                    key={JSON.stringify(shortcut)}
                    className="flex shrink-0 items-center rounded-lg bg-foreground/5"
                  >
                    <button
                      type="button"
                      className={cn(button, "px-2")}
                      aria-pressed={playing === shortcut}
                      onClick={() => play(shortcut)}
                    >
                      {name}
                    </button>
                    <button
                      type="button"
                      className={button}
                      aria-label={gt`Remove shortcut ${{ name }}`}
                      onClick={() => save(shortcuts.filter((item) => item !== shortcut))}
                    >
                      <XIcon />
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className={button}
              aria-label={gt`Close keyboard`}
              onClick={() => {
                cancel();
                onClose();
              }}
            >
              <XIcon />
            </button>
          </>
        )}
      </div>
      {!collapsed && (
        <div className="min-h-0 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex max-w-3xl flex-col gap-1">
            <div className="flex items-center gap-1 overflow-x-auto [&_button]:flex-1">
              {(["ABC", "123", "Fn"] as const).map((id) => (
                <button
                  type="button"
                  className={button}
                  key={id}
                  aria-pressed={id === group}
                  onClick={() => setGroup(id)}
                >
                  {id}
                </button>
              ))}
              {key("Escape")}
              {MODIFIERS.map(key)}
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(2rem,1fr))] gap-1 pointer-coarse:grid-cols-[repeat(auto-fit,minmax(2.75rem,1fr))] @min-[480px]/keyboard:grid-cols-10">
              {KEY_GROUPS[group].map(key)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
