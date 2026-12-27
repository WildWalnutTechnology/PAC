import { trackSubmission } from "../submissionAnalytics";
import {
  EGRESS,
  EGRESS_MIN_RUNTIME,
  EGRESS_TRIAL_SECONDS,
  MAINTENANCE,
  type PacEgressApplyResult,
  type PacEgressConfig,
  type PacEgressExit,
  type PacEgressStatus,
  type PacVersions,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { PowerIcon, PowerOffIcon, RefreshCwIcon, SaveIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Spinner } from "~/components/ui/spinner";

import { isPacApiError, type PacApi } from "../api";
import { useApiGet } from "../desktop/useApiGet";
import { isPacPhoneDevice } from "../shell/pacPhone";
import type { ConnectionTone } from "../desktop/desktop.logic";
import { PhoneEgress } from "./PhoneEgress";
import { usePhoneNetworkRefresh } from "./PhoneNetwork";
import { ComputerRequirement } from "./ComputerRequirement";
import {
  InfoCallout,
  InlineError,
  PillButton,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  StatusText,
  type PacTone,
} from "./ui";

/** A starting point: one SOCKS5 upstream for everything, management networks kept direct. */
export const EGRESS_TEMPLATE = `ipv6: true
mode: rule
tun:
  enable: true
  device: aco-egress
  stack: system
  auto-route: true
  auto-detect-interface: true
  strict-route: true
  inet6-address:
    - fdfe:dcba:9876::1/126
  # Addresses that must keep the computer's own route: the private gateway network below, and
  # the public address you reach the computer from in direct mode (IPv4 /32, IPv6 /128).
  route-exclude-address:
    - 100.64.0.0/10
    - fd7a:115c:a1e0::/48
proxies:
  - name: upstream
    type: socks5
    server: 192.0.2.1
    port: 1080
    # username: user
    # password: secret
    udp: true
rules:
  - MATCH,upstream
`;

/** How long the tunnel gets to come up before the App checks the exit address. */
const SETTLE_MS = 4_000;

type Phase = "idle" | "saving" | "starting" | "verifying" | "stopping";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface EgressPageProps {
  readonly api: PacApi;
  readonly isLocal: boolean;
  readonly clientTone?: ConnectionTone;
  readonly onEgressChanged: () => void;
}

/** The computer-wide egress tunnel (mihomo virtual network card). */
export default function EgressPage({ api, isLocal, clientTone, onEgressChanged }: EgressPageProps) {
  const gt = useGT();
  const status = useApiGet<PacEgressStatus>(api, EGRESS.status);
  const runtime = useApiGet<PacVersions>(api, MAINTENANCE.versions);
  const [config, setConfig] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exit, setExit] = useState<PacEgressExit | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const loadedFor = useRef<unknown>(null);

  const tooOld = isPacApiError(status.error) && status.error.status === 404;
  const data = status.data;
  const ready = data?.installed === true;
  const busy = phase !== "idle";
  const running = data?.active === "active" || data?.active === "activating";

  // The saved config is read once per computer and kept in memory only (it may hold a password).
  const loadConfig = useEffectEvent(async () => {
    try {
      const answer = await api.get<PacEgressConfig>(EGRESS.config);
      setConfig(answer.config.length > 0 ? answer.config : EGRESS_TEMPLATE);
      setSaved(answer.config);
    } catch (cause) {
      setError(cause);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the root-only config file once the helper answers
  useEffect(() => {
    if (!data?.installed || loadedFor.current === api) return;
    loadedFor.current = api;
    void loadConfig();
  }, [api, data?.installed]);

  const turnOff = async () => {
    setPhase("stopping");
    setError(null);
    setNotice(null);
    try {
      await api.post<PacEgressStatus>(EGRESS.off);
      setExit(null);
      onEgressChanged();
    } catch (cause) {
      setError(cause);
    }
    setPhase("idle");
    status.reload();
  };

  /**
   * The tunnel was started on trial: check from here that the computer still answers and reaches
   * the internet through it, then keep it. Anything else switches it off again.
   */
  const verify = async () => {
    setPhase("verifying");
    await sleep(SETTLE_MS);
    let checked: PacEgressStatus;
    try {
      checked = await api.get<PacEgressStatus>(EGRESS.status, { query: { check: "1" } });
    } catch {
      setError(
        gt`The App lost the connection to the computer after the tunnel started. The computer switches the tunnel off by itself within ${{ seconds: EGRESS_TRIAL_SECONDS }} seconds; then add the address you connect from to route-exclude-address.`,
      );
      setPhase("idle");
      status.reload();
      return;
    }
    if (checked.active !== "active" || !checked.exit?.ok) {
      await api.post(EGRESS.off).catch(() => undefined);
      onEgressChanged();
      setError(
        checked.active !== "active"
          ? gt`The tunnel stopped right after it started. It is off again; see the log below.`
          : gt`The computer could not reach the internet through the upstream (${{ reason: checked.exit?.error ?? "?" }}). The tunnel is off again.`,
      );
      setPhase("idle");
      status.reload();
      return;
    }
    try {
      await api.post<PacEgressStatus>(EGRESS.confirm);
      setExit(checked.exit);
      onEgressChanged();
      setNotice(gt`The tunnel is on and starts with the computer.`);
    } catch (cause) {
      setError(cause);
    }
    setPhase("idle");
    status.reload();
  };

  const turnOn = async () => {
    setPhase("starting");
    setError(null);
    setNotice(null);
    try {
      await api.post<PacEgressStatus>(EGRESS.on);
    } catch (cause) {
      setError(cause);
      setPhase("idle");
      status.reload();
      return;
    }
    await verify();
  };

  const save = async () => {
    if (config === null) return;
    setPhase("saving");
    setError(null);
    setNotice(null);
    try {
      const result = await trackSubmission(
        api,
        "egress_configure",
        () => api.put<PacEgressApplyResult>(EGRESS.config, { config }),
        (value) => value.ok,
      );
      if (!result.ok) {
        setError(result.error ?? gt`mihomo refused the config.`);
        setPhase("idle");
        return;
      }
      setSaved(config);
      if (result.restarted) {
        await verify();
        return;
      }
      setNotice(gt`Saved. mihomo checked the config.`);
    } catch (cause) {
      setError(cause);
    }
    setPhase("idle");
    status.reload();
  };

  const checkExit = async () => {
    setError(null);
    try {
      const checked = await api.get<PacEgressStatus>(EGRESS.status, { query: { check: "1" } });
      setExit(checked.exit ?? null);
    } catch (cause) {
      setError(cause);
    }
  };

  const showLogs = async () => {
    try {
      setLogs((await api.get<{ lines: string }>(EGRESS.logs)).lines || gt`No log lines yet.`);
    } catch (cause) {
      setError(cause);
    }
  };

  const state: { tone: PacTone; label: string } = !data
    ? { tone: "off", label: gt`Checking…` }
    : data.trial
      ? {
          tone: "warn",
          label: gt({ context: "egress tunnel waiting for confirmation" })`On trial`,
        }
      : data.active === "active"
        ? { tone: "ok", label: gt({ context: "egress tunnel state" })`On` }
        : data.active === "failed"
          ? { tone: "error", label: gt({ context: "egress tunnel state" })`Failed` }
          : { tone: "off", label: gt({ context: "egress tunnel state" })`Off` };

  const phaseLabel: Record<Phase, string> = {
    idle: "",
    saving: gt`Checking and saving the config…`,
    starting: gt`Starting the tunnel…`,
    verifying: gt`Checking the connection through the tunnel…`,
    stopping: gt`Switching the tunnel off…`,
  };

  usePhoneNetworkRefresh(() => {
    if (!busy && !status.refreshing) status.reload();
  });
  if (isPacPhoneDevice() && !isLocal && !tooOld && !status.error && data?.installed) {
    return (
      <PhoneEgress
        clientTone={clientTone}
        status={state.label}
        phase={phaseLabel[phase]}
        data={data}
        running={running}
        config={config}
        saved={saved}
        setConfig={setConfig}
        template={() => setConfig(EGRESS_TEMPLATE)}
        save={save}
        enable={turnOn}
        disable={turnOff}
        verify={verify}
        check={checkExit}
        showLogs={showLogs}
        exit={exit}
        notice={notice}
        error={error}
        logs={logs}
      />
    );
  }
  return (
    <>
      <p className="text-sm leading-5.5 text-muted-foreground">
        {gt`A virtual network card (mihomo) on the cloud computer. When it is on, every user, Agent and program on the computer goes out through the upstream you configure.`}
      </p>
      {isLocal && (tooOld || data?.installed === false) ? (
        <SettingsNote
          boxed
        >{gt`Network egress is available on cloud computers. Select one to configure its network.`}</SettingsNote>
      ) : tooOld ? (
        <ComputerRequirement target="updates">
          {runtime.data?.runtime
            ? gt`Network egress requires ACO ${{ needed: EGRESS_MIN_RUNTIME }} or later. This computer runs ${{ current: runtime.data.runtime }}.`
            : gt`Network egress requires ACO ${{ needed: EGRESS_MIN_RUNTIME }} or later.`}
        </ComputerRequirement>
      ) : data === undefined ? (
        status.error ? (
          <div className="flex flex-wrap items-center gap-3">
            <InlineError error={status.error} />
            <PillButton disabled={status.refreshing} onClick={status.reload}>
              <T>Retry</T>
            </PillButton>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 py-6 text-sm text-muted-foreground">
            <Spinner size="sm" />
            <T>Reading the egress state…</T>
          </div>
        )
      ) : !data.installed ? (
        data.reason === "no-permission" ? (
          <InfoCallout
            action={
              <PillButton disabled={status.refreshing} onClick={status.reload}>
                {status.refreshing ? <T>Checking…</T> : <T>Check again</T>}
              </PillButton>
            }
          >
            <T>
              Network egress is installed. The ACO Update Service usually grants access within five
              minutes.
            </T>
          </InfoCallout>
        ) : (
          <ComputerRequirement target="updates">
            <T>Network egress is missing from this computer. Check for an ACO update.</T>
          </ComputerRequirement>
        )
      ) : (
        <>
          <SettingsBlock title={gt`Status`}>
            <SettingsLine
              title={<StatusText tone={state.tone}>{state.label}</StatusText>}
              description={
                busy
                  ? phaseLabel[phase]
                  : data.trial
                    ? gt`Started from the App and waiting for confirmation; it switches off by itself unless confirmed.`
                    : running
                      ? data.enabled === "enabled"
                        ? gt`Starts with the computer.`
                        : gt`Running, but does not start with the computer.`
                      : data.configured
                        ? gt`The computer uses its own network.`
                        : gt`Save a config below first.`
              }
              control={
                <>
                  {busy ? <Spinner size="sm" /> : null}
                  {running ? (
                    <>
                      <PillButton disabled={busy || !ready} onClick={() => void checkExit()}>
                        <RefreshCwIcon />
                        <T>Check exit address</T>
                      </PillButton>
                      {data.trial ? (
                        <PillButton disabled={busy || !ready} onClick={() => void verify()}>
                          <PowerIcon />
                          <T>Confirm</T>
                        </PillButton>
                      ) : null}
                      <PillButton
                        tone="danger"
                        disabled={busy || !ready}
                        onClick={() => void turnOff()}
                      >
                        <PowerOffIcon />
                        <T>Turn off</T>
                      </PillButton>
                    </>
                  ) : (
                    <PillButton
                      disabled={busy || !ready || !data.configured || config !== saved}
                      onClick={() => void turnOn()}
                    >
                      <PowerIcon />
                      <T>Turn on</T>
                    </PillButton>
                  )}
                </>
              }
            />
            {exit ? (
              <SettingsLine
                title={gt`Exit address`}
                description={
                  exit.ok
                    ? `${exit.ip ?? "?"}${exit.country ? ` · ${exit.country}` : ""}`
                    : gt`Could not reach the internet: ${{ reason: exit.error ?? "?" }}`
                }
              />
            ) : null}
            {notice ? <SettingsNote>{notice}</SettingsNote> : null}
            <InlineError error={error} />
          </SettingsBlock>

          <SettingsBlock
            title={gt`Config`}
            action={
              <>
                <PillButton
                  tone="ghost"
                  disabled={busy || config === null}
                  onClick={() => setConfig(EGRESS_TEMPLATE)}
                >
                  <T>Use template</T>
                </PillButton>
                <PillButton
                  disabled={busy || !ready || config === null || config === saved}
                  onClick={() => void save()}
                >
                  <SaveIcon />
                  {running ? <T>Save and restart</T> : <T>Save</T>}
                </PillButton>
              </>
            }
          >
            <div className="flex flex-col gap-3 pt-3">
              {config === null ? (
                <div className="flex items-center gap-2.5 py-4 text-sm text-muted-foreground">
                  <Spinner size="sm" />
                  <T>Reading the config…</T>
                </div>
              ) : (
                <textarea
                  aria-label={gt`mihomo config (YAML)`}
                  value={config}
                  rows={18}
                  spellCheck={false}
                  onChange={(event) => setConfig(event.target.value)}
                  className="w-full resize-y rounded-2xl border border-input bg-background p-3 font-mono text-pac-sm leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              )}
              <SettingsNote>
                <T>
                  A mihomo config in YAML. Put the upstream under proxies and keep tun enabled.
                  Before turning it on, add the public address you reach this computer from to
                  route-exclude-address. When the App loses the computer after turning it on, the
                  computer switches the tunnel off again by itself.
                </T>
              </SettingsNote>
            </div>
          </SettingsBlock>

          <SettingsBlock
            title={gt`Log`}
            action={
              <PillButton tone="ghost" disabled={!ready} onClick={() => void showLogs()}>
                <RefreshCwIcon />
                {logs === null ? <T>Show log</T> : <T>Refresh</T>}
              </PillButton>
            }
          >
            {logs !== null ? (
              <pre className="mt-3 max-h-80 overflow-auto rounded-2xl border border-foreground/8 bg-foreground/[0.02] p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-muted-foreground">
                {logs}
              </pre>
            ) : null}
          </SettingsBlock>
        </>
      )}
    </>
  );
}
