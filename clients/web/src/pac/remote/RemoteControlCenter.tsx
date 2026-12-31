import { PAC_SCREEN_DEFAULT_LIMITS, type PacScreenLimits } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "~/lib/utils";
import type { HevcChoice, RemoteScreenPrefs } from "../connection/remoteScreenPrefs";
import type { ScreenSessionState } from "../connection/remoteScreenSession";
import { PillButton } from "../settings/ui";

const field =
  "h-8 rounded-lg border border-border bg-background px-2 tabular-nums focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11";
const row = "flex min-h-9 items-center justify-between gap-2";
const hint = "text-xs leading-5 text-muted-foreground";

function StreamLimits(props: {
  readonly limits: PacScreenLimits;
  readonly h264: boolean;
  readonly highFps: boolean;
  readonly streamFps: number | undefined;
  readonly request: ScreenSessionState["highFpsRequest"];
  readonly change: (limits: PacScreenLimits) => void;
}) {
  const gt = useGT();
  const { h264 } = props;
  const request = props.highFps ? props.request : null;
  const reducedFps = props.streamFps === 90 && request && request.fps > 90 ? 90 : 60;
  const limits = request
    ? { ...props.limits, fps: request.reduced ? reducedFps : request.fps }
    : props.limits;
  const { change } = props;
  const limit = (key: keyof PacScreenLimits, label: string, unit: string, values: number[]) => (
    <label className={row}>
      {label}
      <select
        className={field}
        value={limits[key]}
        onChange={(event) => change({ ...limits, [key]: Number(event.currentTarget.value) })}
      >
        <option value={0}>{gt`Auto`}</option>
        {[...new Set([...values, limits[key]])]
          .filter(Boolean)
          .toSorted((a, b) => a - b)
          .map((value) => (
            <option key={value} value={value}>
              {value} {unit}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <>
      {limit("maxEdge", gt`Longest edge`, "px", [640, 960, 1280, 1600, 1920, 2560, 3200, 3840])}
      {limit(
        "fps",
        gt`Frame rate`,
        "fps",
        props.highFps
          ? [5, 10, 15, 20, 24, 30, 45, 60, 90, 120, 144]
          : h264
            ? [5, 10, 15, 20, 24, 30, 45, 60]
            : [5, 10, 15, 20, 24, 30],
      )}
      {request?.reduced && (
        <PillButton
          onClick={() => change({ ...limits, fps: request.fps })}
        >{gt`Retry high frame rate`}</PillButton>
      )}
      {h264 &&
        limit(
          "bitrateKbps",
          gt`Bitrate`,
          "kbps",
          [500, 1000, 2000, 4000, 6000, 8000, 10000, 12000, 16000, 20000, 24000],
        )}
      <p
        className={hint}
      >{gt`These limits apply within the selected quality, device and network capabilities.`}</p>
      <PillButton onClick={() => change(PAC_SCREEN_DEFAULT_LIMITS)}>{gt`Reset limits`}</PillButton>
    </>
  );
}

export function RemoteControlCenter(props: {
  readonly open: boolean;
  readonly close: () => void;
  readonly prefs: RemoteScreenPrefs;
  readonly update: (change: Partial<RemoteScreenPrefs>) => void;
  readonly state: ScreenSessionState;
  readonly zoom: number;
  readonly setZoom: (value: number) => void;
  readonly setJpeg444?: (enabled: boolean) => void;
  readonly setManualVideo?: (format: ScreenSessionState["manualVideo"]) => void;
  readonly setHevc444?: (enabled: boolean) => void;
  readonly setPrivacy?: (enabled: boolean) => void;
  readonly gamepad: ReactNode;
  readonly shortcuts: ReactNode;
  readonly tools: ReactNode;
  readonly lockPointer: (() => void) | undefined;
}) {
  const gt = useGT();
  const { prefs, state, update } = props;
  const [tab, setTab] = useState<"display" | "input" | "gamepad">("display");
  const tabs = { display: gt`Display`, input: gt`Input`, gamepad: gt`Gamepad` };
  const highFps =
    !state.jpeg444Requested &&
    state.supportsHighFps &&
    state.devicePath === "p2p" &&
    prefs.quality === "original" &&
    (state.stream?.codec ?? state.codec) === "h264";
  const current = state.mode === "control" ? tab : "display";
  return (
    <aside
      hidden={!props.open}
      data-pac-remote-center=""
      aria-label={gt`Control center`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.close();
        }
      }}
      className="absolute inset-y-0 right-0 z-20 w-80 max-w-full overflow-y-auto border-l border-border bg-background p-4 text-sm text-foreground shadow-xl"
    >
      <div className={row}>
        <h2 className="font-semibold">{gt`Control center`}</h2>
        <button
          type="button"
          aria-label={gt`Close control center`}
          className="grid size-8 place-items-center rounded-full hover:bg-foreground/5 pointer-coarse:size-11"
          onClick={props.close}
        >
          <XIcon className="size-4" />
        </button>
      </div>
      {state.mode === "control" && (
        <div className="my-3 flex rounded-full bg-foreground/5 p-1">
          {(Object.keys(tabs) as Array<keyof typeof tabs>).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={current === id}
              className="min-h-8 flex-1 rounded-full px-1 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm pointer-coarse:min-h-11"
              onClick={() => setTab(id)}
            >
              {tabs[id]}
            </button>
          ))}
        </div>
      )}
      <div className={cn("space-y-3", current !== "display" && "hidden")}>
        <label className={row}>
          {gt`Zoom`}
          <input
            className="min-w-0 flex-1 accent-foreground"
            type="range"
            min="100"
            max="400"
            step="5"
            value={Math.round(props.zoom * 100)}
            onChange={(event) => props.setZoom(Number(event.currentTarget.value) / 100)}
          />
          <span className="w-12 text-right tabular-nums">{Math.round(props.zoom * 100)}%</span>
        </label>
        <div className="flex flex-wrap gap-2">{props.tools}</div>
        {(state.host.supportsMute || state.host.supportsLock || state.host.supportsPrivacy) && (
          <div className="border-t border-border pt-2">
            {state.host.supportsMute && (
              <label className={row}>
                {gt`Mute the device during control`}
                <input
                  type="checkbox"
                  className="size-4 accent-foreground"
                  checked={prefs.muteHost}
                  onChange={(event) => update({ muteHost: event.currentTarget.checked })}
                />
              </label>
            )}
            {state.host.problem === "mute_failed" && (
              <p role="status" className={hint}>
                {gt`The audio output of the device cannot be muted.`}
              </p>
            )}
            {state.host.supportsLock && (
              <label className={row}>
                {gt`Lock the device afterwards`}
                <input
                  type="checkbox"
                  className="size-4 accent-foreground"
                  checked={state.host.lockOnEnd || prefs.lockOnEnd}
                  onChange={(event) => update({ lockOnEnd: event.currentTarget.checked })}
                />
              </label>
            )}
            {state.host.supportsPrivacy && props.setPrivacy && (
              <label className={row}>
                {gt`Privacy screen on the device`}
                <input
                  type="checkbox"
                  className="size-4 accent-foreground"
                  checked={state.host.privacy !== "off"}
                  aria-busy={state.host.privacy === "pending"}
                  onChange={(event) => props.setPrivacy?.(event.currentTarget.checked)}
                />
              </label>
            )}
            {state.host.privacyFailed && (
              <p role="status" className={hint}>
                {gt`The privacy screen could not open. It needs a single display and macOS 13 or later.`}
              </p>
            )}
          </div>
        )}
        {state.supportsJpeg444 && state.devicePath === "p2p" && props.setJpeg444 && (
          <div className="border-t border-border pt-2">
            <label className={row}>
              {gt`4:4:4 color`}
              <input
                type="checkbox"
                className="size-4 accent-foreground"
                checked={state.jpeg444Requested}
                onChange={(event) => props.setJpeg444?.(event.currentTarget.checked)}
              />
            </label>
            <p
              className={hint}
            >{gt`Sharper colored text and fine lines. Uses more bandwidth, up to 1920 px and 5 fps.`}</p>
          </div>
        )}
        {(state.supportsAv1 || state.supportsHdr) &&
          props.setManualVideo &&
          (state.stream?.codec ?? state.codec) === "h264" &&
          !state.highFpsRequest && (
            <div className="border-t border-border pt-2">
              {state.supportsAv1 && (
                <label className={row}>
                  {gt`AV1 video`}
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    checked={state.manualVideo === "av1"}
                    onChange={(event) =>
                      props.setManualVideo?.(event.currentTarget.checked ? "av1" : null)
                    }
                  />
                </label>
              )}
              {state.supportsHdr && (
                <label className={row}>
                  {gt`HDR video (HEVC 10-bit)`}
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    checked={state.manualVideo === "hdr"}
                    onChange={(event) =>
                      props.setManualVideo?.(event.currentTarget.checked ? "hdr" : null)
                    }
                  />
                </label>
              )}
              <p
                className={hint}
              >{gt`Applies to this session only. Switch off to use your usual video settings.`}</p>
            </div>
          )}
        {state.supportsHevc &&
          !state.manualVideo &&
          (state.stream?.codec ?? state.codec) === "h264" && (
            <div className="border-t border-border pt-2">
              <label className={row}>
                {gt`HEVC video`}
                <select
                  className={field}
                  value={prefs.hevc}
                  onChange={(event) => update({ hevc: event.currentTarget.value as HevcChoice })}
                >
                  <option value="auto">{gt`Auto`}</option>
                  <option value="on">{gt`On`}</option>
                  <option value="off">{gt`Off`}</option>
                </select>
              </label>
              <p
                className={hint}
              >{gt`Sharper than H.264 at the same bitrate. Turn it off if the picture stutters.`}</p>
              {state.supportsHevc444 && state.devicePath === "p2p" && props.setHevc444 && (
                <>
                  <label className={row}>
                    {gt`HEVC 4:4:4 color`}
                    <input
                      type="checkbox"
                      className="size-4 accent-foreground"
                      checked={state.hevc444Requested}
                      onChange={(event) => props.setHevc444?.(event.currentTarget.checked)}
                    />
                  </label>
                  <p
                    className={hint}
                  >{gt`Sharper colored text and fine lines at full frame rate. Needs a fast direct connection.`}</p>
                </>
              )}
            </div>
          )}
        {!state.jpeg444Requested && (
          <>
            <h3 className="border-t border-border pt-4 font-medium">{gt`Stream limits`}</h3>
            {state.supportsLimits ? (
              <StreamLimits
                highFps={highFps}
                streamFps={state.stream?.fps}
                request={state.highFpsRequest}
                limits={prefs.limits}
                h264={(state.stream?.codec ?? state.codec) === "h264"}
                change={(limits) => update({ limits })}
              />
            ) : (
              <p className={hint}>{gt`This device does not support custom stream limits.`}</p>
            )}
          </>
        )}
      </div>
      {current === "input" && (
        <div className="space-y-3">
          <label className={row}>
            {gt`Touch mode`}
            <select
              className={field}
              value={prefs.touchMode}
              onChange={(e) =>
                update({ touchMode: e.currentTarget.value === "trackpad" ? "trackpad" : "direct" })
              }
            >
              <option value="direct">{gt`Touchscreen`}</option>
              <option value="trackpad">{gt`Trackpad`}</option>
            </select>
          </label>
          <p
            className={hint}
          >{gt`Long press to right-click. Scroll or pinch to zoom with two fingers.`}</p>
          <label className={row}>
            {gt`Relative mouse`}
            <input
              type="checkbox"
              className="size-4 accent-foreground"
              checked={prefs.relativeMouse}
              onChange={(event) => update({ relativeMouse: event.currentTarget.checked })}
            />
          </label>
          {(prefs.relativeMouse || prefs.touchMode === "trackpad") && (
            <label className={row}>
              {gt`Sensitivity`}
              <input
                type="range"
                className="min-w-0 flex-1 accent-foreground"
                min="0.25"
                max="3"
                step="0.25"
                value={prefs.sensitivity}
                onChange={(event) => update({ sensitivity: Number(event.currentTarget.value) })}
              />
              {prefs.sensitivity}×
            </label>
          )}
          {prefs.relativeMouse && props.lockPointer && (
            <PillButton onClick={props.lockPointer}>{gt`Lock pointer · Esc to exit`}</PillButton>
          )}
          <label className={row}>
            {gt`Swap Ctrl and Command / Win`}
            <input
              type="checkbox"
              className="size-4 accent-foreground"
              checked={prefs.swapCtrlMeta}
              onChange={(event) => update({ swapCtrlMeta: event.currentTarget.checked })}
            />
          </label>
          {props.shortcuts}
        </div>
      )}
      <div hidden={current !== "gamepad"}>{props.gamepad}</div>
    </aside>
  );
}
