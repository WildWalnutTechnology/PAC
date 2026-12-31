import {
  EGRESS,
  type PacProxyChange,
  type PacProxyError,
  type PacProxyStatus,
  type PacProxyTarget,
  type PacProxyType,
} from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PowerIcon, PowerOffIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { ensureLocalApi } from "~/localApi";

import { isPacApiError, type PacApi } from "../api";
import { PacLoaderBlock } from "../cache/PacLoading";
import { useApiGet } from "../desktop/useApiGet";
import { pacPagePath } from "../pages.logic";
import { trackSubmission } from "../submissionAnalytics";
import { usePacApi, usePacComputer } from "../usePacApi";
import type { PacComputer } from "../workspace/computers.logic";
import { ComputerRequirement } from "./ComputerRequirement";
import { parseProxyLine } from "./proxy.logic";
import {
  InfoCallout,
  InlineError,
  PacSelect,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
  StatusText,
} from "./ui";

export default function ProxyPage() {
  const { computer } = usePacComputer();
  const api = usePacApi();
  const navigate = useNavigate();
  return (
    <ProxySettings
      key={computer?.environmentId}
      api={api}
      computer={computer}
      onSharedEgress={() => void navigate({ to: pacPagePath("settings", "network/egress") })}
    />
  );
}

type Busy = "save" | "power" | "check" | "targets" | "remove";

export function ProxySettings({
  api,
  computer,
  onSharedEgress,
}: {
  readonly api: PacApi | null;
  readonly computer: PacComputer | null;
  readonly onSharedEgress: () => void;
}) {
  const gt = useGT();
  const read = useApiGet<PacProxyStatus>(api, EGRESS.proxy, undefined, {
    reportRefreshErrors: true,
  });
  const [check, setCheck] = useState<PacProxyStatus | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [failure, setFailure] = useState<{ readonly at: Busy; readonly error: unknown } | null>(
    null,
  );
  const data = read.data;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync with proxy changes made by other clients while this page is open
  useEffect(() => {
    if (!api || busy || read.refreshing || !data?.supported) return;
    const refresh = () => {
      if (!document.hidden) read.reload();
    };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [api, busy, read, data?.supported]);
  const tooOld = isPacApiError(read.error) && read.error.status === 404;

  const reasons: Record<PacProxyError, string> = {
    invalid: gt`Check the proxy address, port, username and password.`,
    unreachable: gt`The proxy did not connect. Check the address and sign-in, and that the plan is still active.`,
    exit_changed: gt`The exit IP changed. If your provider rotates IPs, turn on "Exit IP rotates" and save.`,
    route: gt`The proxy works, but its routing did not start. Try again in a moment.`,
    busy: gt`Another proxy change is still running. Try again in a moment.`,
    unsupported: gt`Update ACO to set up a proxy.`,
    stopped: gt`The proxy is not running. Turn it on again.`,
    rollback_failed: gt`Could not restore the previous proxy settings. Check the current settings before continuing.`,
    failed: gt`The proxy change failed. Check the current settings.`,
  };
  const explain = (cause: unknown) => {
    const reason = isPacApiError(cause)
      ? (cause.details as { reason?: PacProxyError } | undefined)?.reason
      : undefined;
    return reason && Object.hasOwn(reasons, reason) ? reasons[reason] : cause;
  };

  const run = async (at: Busy, request: () => Promise<PacProxyStatus>) => {
    setBusy(at);
    setFailure(null);
    try {
      setCheck(null);
      const result = await request();
      if (at === "check") setCheck(result);
      return true;
    } catch (cause) {
      setFailure({ at, error: explain(cause) });
      return false;
    } finally {
      setBusy(null);
      read.reload();
    }
  };
  const change = (at: Busy, body: PacProxyChange) =>
    run(at, () =>
      trackSubmission(api!, "egress_configure", () =>
        api!.post<PacProxyStatus>(EGRESS.proxy, body),
      ),
    );
  const locked = !api || busy !== null || read.refreshing;
  const errorAt = (...places: Busy[]) =>
    failure && places.includes(failure.at) ? <InlineError error={failure.error} /> : null;

  const targets: ReadonlyArray<{ id: PacProxyTarget; title: string; description: string }> = [
    {
      id: "desktops",
      title: gt`Agent computer`,
      description: gt`The browser and apps on every Agent desktop.`,
    },
    {
      id: "agents",
      title: gt`Agents`,
      description: gt`Claude Code, Codex and other Agents, including their model requests and the commands they run.`,
    },
    {
      id: "terminals",
      title: gt`Terminals`,
      description: gt`Terminals you open in PAC on this computer.`,
    },
  ];

  const remove = async () => {
    if (
      await ensureLocalApi().dialogs.confirm(
        gt`Remove this proxy? Its address and password are deleted from the computer.`,
      )
    )
      await change("remove", { action: "remove" });
  };

  const on = data?.enabled === true;
  const healthy = on && !read.error && data.running && data.routed;
  const exit =
    check &&
    data &&
    JSON.stringify({ ...check, exit: undefined }) === JSON.stringify({ ...data, exit: undefined })
      ? check.exit
      : undefined;
  const exitText = exit
    ? exit.ok
      ? gt`Exit IP ${{ ip: exit.ip ?? "?" }}`
      : reasons[exit.error ?? "failed"]
    : on && data.rotating
      ? gt`The exit IP rotates.`
      : on && data.exitIp
        ? gt`Exit IP ${{ ip: data.exitIp }}`
        : null;

  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings section: the user's own proxy" })`Proxy`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      description={gt`Send the parts of this computer you choose through your own proxy, such as a home (residential) IP.`}
    >
      {!api ? (
        <ComputerRequirement target="connection">{gt`Connect to this computer to change settings.`}</ComputerRequirement>
      ) : computer?.isLocal && (tooOld || data?.supported === false) ? (
        <SettingsNote boxed>{gt`Proxy settings are available on cloud computers.`}</SettingsNote>
      ) : tooOld || data?.supported === false ? (
        <ComputerRequirement target="updates">{reasons.unsupported}</ComputerRequirement>
      ) : !data ? (
        read.error ? (
          <InfoCallout
            action={
              <PillButton disabled={read.refreshing} onClick={read.reload}>
                <T>Retry</T>
              </PillButton>
            }
          >
            {read.error.message}
          </InfoCallout>
        ) : (
          <PacLoaderBlock page />
        )
      ) : (
        <>
          {read.error ? <InlineError error={read.error} /> : null}
          {data.configured ? (
            <SettingsBlock title={gt`Status`}>
              <SettingsLine
                title={
                  <StatusText tone={!on ? "off" : healthy && exit?.ok !== false ? "ok" : "error"}>
                    {!on
                      ? gt({ context: "proxy state" })`Off`
                      : healthy && exit?.ok !== false
                        ? gt({ context: "proxy state" })`On`
                        : gt({ context: "proxy state" })`Not working`}
                  </StatusText>
                }
                description={
                  on ? (exitText ?? undefined) : gt`Everything uses this computer's own network.`
                }
                control={
                  <>
                    {busy ? <Spinner size="sm" /> : null}
                    {on ? (
                      <PillButton
                        disabled={locked}
                        onClick={() =>
                          void run("check", () =>
                            api.get<PacProxyStatus>(EGRESS.proxy, { query: { check: "1" } }),
                          )
                        }
                      >
                        <RefreshCwIcon />
                        <T>Check exit IP</T>
                      </PillButton>
                    ) : null}
                    <PillButton
                      disabled={locked}
                      onClick={() => void change("power", { action: on ? "off" : "on" })}
                    >
                      {on ? <PowerOffIcon /> : <PowerIcon />}
                      {on ? <T>Turn off</T> : <T>Turn on</T>}
                    </PillButton>
                  </>
                }
              />
              {errorAt("power", "check")}
            </SettingsBlock>
          ) : null}
          <SettingsBlock id="proxy-targets" title={gt`Use the proxy for`}>
            {targets.map((target) => (
              <SettingsLine
                key={target.id}
                title={target.title}
                description={target.description}
                control={
                  <Switch
                    size="pac"
                    aria-label={target.title}
                    disabled={locked}
                    checked={data.targets.includes(target.id)}
                    onCheckedChange={(checked) =>
                      void change("targets", {
                        action: "targets",
                        targets: checked
                          ? [...data.targets, target.id]
                          : data.targets.filter((id) => id !== target.id),
                      })
                    }
                  />
                }
              />
            ))}
            {errorAt("targets")}
            {data.targets.length === 0 ? (
              <SettingsNote>{gt`Nothing is selected, so nothing uses the proxy.`}</SettingsNote>
            ) : null}
            <SettingsNote>
              {gt`Changes apply right away and can interrupt connections that are already open. Selected parts only use TCP over IPv4; other internet traffic is blocked so it cannot leak around the proxy.`}
            </SettingsNote>
          </SettingsBlock>
          <ProxyForm
            // A saved change starts a fresh form; a failed one keeps what was typed.
            key={JSON.stringify([data.proxy, data.rotating])}
            data={data}
            disabled={busy !== null}
            refreshing={read.refreshing}
            saving={busy === "save"}
            onSave={(body) => change("save", body)}
            onRemove={() => void remove()}
          >
            {errorAt("save", "remove")}
          </ProxyForm>
          <InfoCallout
            action={
              <PillButton onClick={onSharedEgress}>
                {gt({
                  context:
                    "PAC settings section: computer-wide outbound tunnel (virtual network card)",
                })`Shared egress`}
              </PillButton>
            }
          >
            <T>To send the whole computer through one upstream, use shared egress.</T>
          </InfoCallout>
        </>
      )}
    </SettingsPageBody>
  );
}

const fieldLabel = "flex min-w-0 flex-col gap-1.5 text-sm font-medium text-foreground";

function ProxyForm(props: {
  readonly data: PacProxyStatus;
  readonly disabled: boolean;
  readonly refreshing: boolean;
  readonly saving: boolean;
  readonly onSave: (change: PacProxyChange) => Promise<boolean>;
  readonly onRemove: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { data, disabled } = props;
  const saved = data.proxy;
  const [type, setType] = useState<PacProxyType>(saved?.type ?? "http");
  const [host, setHost] = useState(saved?.host ?? "");
  const [port, setPort] = useState(saved ? String(saved.port) : "");
  const [username, setUsername] = useState(saved?.username ?? "");
  const [password, setPassword] = useState("");
  const [rotating, setRotating] = useState(data.rotating);
  const keepsPassword =
    saved?.hasPassword === true &&
    type === saved.type &&
    host.trim().toLowerCase() === saved.host.toLowerCase() &&
    Number(port) === saved.port &&
    username.trim() === saved.username;
  const [unsupportedScheme, setUnsupportedScheme] = useState(false);
  const portNumber = Number(port);
  const ready =
    !unsupportedScheme &&
    host.trim() !== "" &&
    Number.isInteger(portNumber) &&
    portNumber >= 1 &&
    portNumber <= 65_535;
  const save = () => {
    if (!ready || disabled || props.refreshing) return;
    void props
      .onSave({
        action: "save",
        type,
        host: host.trim(),
        port: portNumber,
        username: username.trim(),
        ...(password || !keepsPassword ? { password } : {}),
        rotating,
      })
      .then((success) => {
        if (success) setPassword("");
      });
  };
  return (
    <SettingsBlock id="proxy-server" title={gt`Proxy server`}>
      {data.configured && !saved ? (
        <SettingsNote boxed>
          {gt`This computer has a proxy config the App cannot show. Saving here replaces it.`}
        </SettingsNote>
      ) : null}
      <form
        className="flex flex-col gap-4 pt-1"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="grid min-w-0 gap-4 @min-[32rem]:grid-cols-[8rem_minmax(0,1fr)_7rem]">
          <div className={fieldLabel}>
            <span>{gt`Type`}</span>
            <PacSelect<PacProxyType>
              label={gt`Type`}
              width={128}
              disabled={disabled}
              value={type}
              options={[
                { value: "http", label: "HTTP" },
                { value: "socks5", label: "SOCKS5" },
              ]}
              onChange={setType}
            />
          </div>
          <label className={fieldLabel}>
            <span>
              <T>Address</T>
            </span>
            <Input
              value={host}
              disabled={disabled}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={gt`IP or host name`}
              onChange={(event) => {
                setHost(event.target.value);
                setUnsupportedScheme(/^https:\/\//iu.test(event.target.value.trim()));
              }}
              onPaste={(event) => {
                const text = event.clipboardData.getData("text");
                if (/^https:\/\//iu.test(text.trim())) {
                  event.preventDefault();
                  setUnsupportedScheme(true);
                  return;
                }
                const pasted = parseProxyLine(text);
                if (!pasted) return;
                event.preventDefault();
                setUnsupportedScheme(false);
                if (pasted.type) setType(pasted.type);
                setHost(pasted.host);
                setPort(pasted.port);
                setUsername(pasted.username);
                setPassword(pasted.password);
              }}
            />
          </label>
          <label className={fieldLabel}>
            <span>{gt`Port`}</span>
            <Input
              value={port}
              disabled={disabled}
              autoComplete="off"
              inputMode="numeric"
              maxLength={5}
              onChange={(event) => setPort(event.target.value.replace(/\D/gu, ""))}
            />
          </label>
        </div>
        <div className="grid min-w-0 gap-4 @min-[32rem]:grid-cols-2">
          <label className={fieldLabel}>
            <span>{gt`Username`}</span>
            <Input
              value={username}
              disabled={disabled}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label className={fieldLabel}>
            <span>{gt`Password`}</span>
            <Input
              type="password"
              value={password}
              disabled={disabled}
              autoComplete="new-password"
              placeholder={keepsPassword ? gt`Saved (leave empty to keep)` : ""}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        </div>
        {unsupportedScheme ? (
          <InlineError error={gt`HTTPS proxies are not supported. Use HTTP or SOCKS5.`} />
        ) : null}
        <SettingsNote>
          {gt`You can paste a whole line such as IP:port:username:password into Address. The password is stored only on this computer.`}
        </SettingsNote>
        <SettingsLine
          title={gt`Exit IP rotates`}
          description={gt`Turn this on if your provider changes the exit IP. Otherwise a different IP is reported as a problem.`}
          control={
            <Switch
              size="pac"
              aria-label={gt`Exit IP rotates`}
              disabled={disabled}
              checked={rotating}
              onCheckedChange={setRotating}
            />
          }
        />
        {props.children}
        <div className="flex flex-wrap items-center gap-2">
          <PillButton
            type="submit"
            tone="primary"
            disabled={disabled || props.refreshing || !ready}
          >
            {props.saving ? (
              <T>Checking the proxy…</T>
            ) : data.enabled ? (
              <T>Save</T>
            ) : (
              <T>Save and turn on</T>
            )}
          </PillButton>
          {data.configured ? (
            <PillButton
              tone="danger"
              disabled={disabled || props.refreshing}
              onClick={props.onRemove}
            >
              <T>Remove proxy</T>
            </PillButton>
          ) : null}
        </div>
      </form>
    </SettingsBlock>
  );
}
