import type { PacEgressExit, PacEgressStatus } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  GlobeIcon,
  RefreshCwIcon,
  RouteIcon,
  ScrollTextIcon,
} from "lucide-react";
import type { ConnectionTone } from "../desktop/desktop.logic";
import { InlineError } from "./ui";

export function PhoneEgress(props: {
  readonly data: PacEgressStatus;
  readonly clientTone: ConnectionTone | undefined;
  readonly running: boolean;
  readonly status: string;
  readonly phase: string;
  readonly config: string | null;
  readonly saved: string | null;
  readonly setConfig: (value: string) => void;
  readonly template: () => void;
  readonly save: () => void;
  readonly enable: () => void;
  readonly disable: () => void;
  readonly verify: () => void;
  readonly check: () => void;
  readonly showLogs: () => void;
  readonly exit: PacEgressExit | null;
  readonly notice: string | null;
  readonly error: unknown;
  readonly logs: string | null;
}) {
  const gt = useGT();
  const { data, running, config, saved, phase } = props;
  const busy = !!phase;
  const trial = running && data.trial;
  const exit = props.exit ?? data.exit;
  const recheck = (
    <button type="button" data-network-check="" onClick={props.check} disabled={busy}>
      <span>
        <RefreshCwIcon size={20} aria-hidden />
        {gt`Check exit address`}
      </span>
    </button>
  );
  return (
    <>
      <div data-network-tunnel="" data-trial={trial}>
        <div>
          <span>
            <RouteIcon size={27} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2>{gt({
              context: "PAC settings section: computer-wide outbound tunnel (virtual network card)",
            })`Shared egress`}</h2>
            <small role="status">
              {phase || (trial ? gt`Verifying, awaiting confirmation` : props.status)}
            </small>
          </div>
          <button
            type="button"
            data-running={running}
            disabled={
              busy || (!running && (!data.configured || config === null || config !== saved))
            }
            onClick={running ? props.disable : props.enable}
          >
            {running ? gt`Turn off` : gt`Turn on`}
          </button>
        </div>
        <p>
          {trial
            ? gt`Review the connection and exit address. The tunnel will turn off automatically unless confirmed.`
            : gt`When enabled, users, Agents and apps on this computer connect through the configured upstream.`}
        </p>
      </div>
      {props.notice && (
        <p data-network-label="" role="status">
          {props.notice}
        </p>
      )}
      <InlineError error={props.error} />
      {running && (
        <>
          {(trial || exit) && (
            <>
              <h2 data-network-label="">{gt`Check results`}</h2>
              <div data-network-rows="results">
                <div>
                  <span>
                    <GlobeIcon size={21} aria-hidden />
                    {gt`Exit IP`}
                  </span>
                  <span>
                    {exit?.ok ? [exit.ip, exit.country].filter(Boolean).join(" · ") || "–" : "–"}
                  </span>
                </div>
                <div>
                  <span>
                    {exit?.ok && <CircleCheckIcon size={21} aria-hidden />}
                    {gt`Internet connection`}
                  </span>
                  <span>
                    {!exit ? gt`Not checked` : exit.ok ? gt`Healthy` : exit.error || gt`Failed`}
                  </span>
                </div>
                <div>
                  <span>
                    {props.clientTone === "online" && <CircleCheckIcon size={21} aria-hidden />}
                    {gt`Client connection`}
                  </span>
                  <span>
                    {props.clientTone === "online"
                      ? gt`Healthy`
                      : props.clientTone === "offline"
                        ? gt`Offline`
                        : props.clientTone === "connecting"
                          ? gt`Connecting…`
                          : gt`Unknown`}
                  </span>
                </div>
              </div>
            </>
          )}
          {!trial && <div data-network-rows="">{recheck}</div>}
        </>
      )}
      <div data-network-editor="" hidden={trial}>
        <div data-network-heading="">
          <h2>{gt`Config`}</h2>
          <button
            type="button"
            disabled={busy || config === null}
            onClick={props.template}
          >{gt`Use template`}</button>
        </div>
        <label data-network-editor-body="">
          <span>{gt`mihomo config (YAML)`}</span>
          {config === null ? (
            <small>{gt`Reading the config…`}</small>
          ) : (
            <textarea
              value={config}
              disabled={busy}
              placeholder={gt`Paste your config here…`}
              aria-label={gt`mihomo config (YAML)`}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              onChange={(event) => props.setConfig(event.target.value)}
            />
          )}
        </label>
        <details data-network-hint="">
          <summary>{gt`Before turning on shared egress`}</summary>
          <T>
            A mihomo config in YAML. Put the upstream under proxies and keep tun enabled. Before
            turning it on, add the public address you reach this computer from to
            route-exclude-address. When the App loses the computer after turning it on, the computer
            switches the tunnel off again by itself.
          </T>
        </details>
      </div>
      <div data-network-rows={trial ? "trial-actions" : ""}>
        {trial && recheck}
        <button type="button" onClick={props.showLogs}>
          <span>
            <ScrollTextIcon size={20} aria-hidden />
            {trial ? <T>Show log</T> : gt`Log`}
          </span>
          <span>
            {props.logs === null ? !trial && gt`Show log` : gt`Refresh`}
            <ChevronRightIcon size={17} aria-hidden />
          </span>
        </button>
      </div>
      {props.logs !== null && <pre data-network-log="">{props.logs}</pre>}
      <button
        data-network-primary=""
        type="button"
        disabled={busy || (!trial && (config === null || config === saved))}
        onClick={trial ? props.verify : props.save}
      >
        {trial ? gt`Confirm this egress` : running ? gt`Save and restart` : gt`Save config`}
      </button>
    </>
  );
}
