import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import {
  defaultRemoteShortcuts,
  formatRemoteShortcut,
  recordRemoteShortcut,
  REMOTE_SHORTCUTS,
  type RemoteShortcut,
  type RemoteShortcuts,
} from "../connection/remoteShortcuts";
import { PillButton } from "../settings/ui";

/** The keys that control this window rather than the device. */
export function RemoteShortcutSettings(props: {
  readonly mac: boolean;
  readonly shortcuts: RemoteShortcuts;
  readonly change: (shortcuts: RemoteShortcuts) => void;
  /** Shortcuts this App cannot offer, as a browser has no system-wide keys. */
  readonly unavailable: readonly RemoteShortcut[];
  /** Another app owns the boss key. */
  readonly bossTaken: boolean;
}) {
  const gt = useGT();
  const { mac, shortcuts, change } = props;
  const [recording, setRecording] = useState<RemoteShortcut | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const labels: Record<RemoteShortcut, string> = {
    control: gt`Toggle control`,
    view: gt`View mode`,
    previousDisplay: gt`Previous display`,
    nextDisplay: gt`Next display`,
    center: gt`Control center`,
    mini: gt`Picture in picture`,
    stats: gt`Connection details`,
    files: gt`Files on the device`,
    muteAudio: gt`Mute audio`,
    nextWindow: gt`Next remote window`,
    disconnect: gt`Disconnect`,
    boss: gt`Hide or show PAC`,
  };
  const set = (id: RemoteShortcut, value: string | null) => {
    setProblem(null);
    change({ ...shortcuts, [id]: value });
  };
  return (
    <section className="space-y-1 border-t border-border pt-4">
      <h3 className="font-medium">{gt`Shortcuts`}</h3>
      <p className="text-xs leading-5 text-muted-foreground">
        {gt`These keys act on this window and are not sent to the device.`}
      </p>
      {REMOTE_SHORTCUTS.filter((id) => !props.unavailable.includes(id)).map((id) => {
        const value = shortcuts[id];
        return (
          <div key={id} className="flex min-h-9 items-center justify-between gap-2">
            <span className="min-w-0 truncate">{labels[id]}</span>
            <span className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-pac-record-shortcut={recording === id ? "" : undefined}
                aria-label={gt`Change shortcut: ${{ action: labels[id] }}`}
                className="h-8 min-w-20 rounded-lg border border-border bg-background px-2 text-xs tabular-nums focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11"
                onClick={() => {
                  setProblem(null);
                  setRecording(recording === id ? null : id);
                }}
                onBlur={() => setRecording((current) => (current === id ? null : current))}
                onKeyDown={(event) => {
                  if (recording !== id || event.key === "Tab") return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === "Escape") return setRecording(null);
                  const next = recordRemoteShortcut(event.nativeEvent);
                  if (next === null) return;
                  if (next === "invalid")
                    return setProblem(gt`Use Ctrl, Alt or Command with a key, or F1 to F12.`);
                  const owner = REMOTE_SHORTCUTS.find(
                    (other) => other !== id && shortcuts[other] === next,
                  );
                  if (owner)
                    return setProblem(gt`Already used for “${{ action: labels[owner] }}”.`);
                  setRecording(null);
                  set(id, next);
                }}
              >
                {recording === id
                  ? gt`Press keys…`
                  : value
                    ? formatRemoteShortcut(value, mac)
                    : gt`Not set`}
              </button>
              <button
                type="button"
                aria-label={gt`Clear shortcut: ${{ action: labels[id] }}`}
                disabled={value === null}
                className="grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-foreground/5 disabled:opacity-30 pointer-coarse:size-11"
                onClick={() => set(id, null)}
              >
                <XIcon className="size-3.5" />
              </button>
            </span>
          </div>
        );
      })}
      {(problem || (props.bossTaken && shortcuts.boss)) && (
        <p role="status" className="text-xs leading-5 text-warning">
          {problem ?? gt`Another app already uses the shortcut that hides PAC windows.`}
        </p>
      )}
      <PillButton
        onClick={() => {
          setProblem(null);
          change(defaultRemoteShortcuts(mac));
        }}
      >{gt`Restore defaults`}</PillButton>
    </section>
  );
}
