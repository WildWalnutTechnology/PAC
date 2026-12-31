import {
  CLI_TOOLS,
  CLI_TOOLS_MIN_RUNTIME,
  MAINTENANCE,
  type PacCliTool,
  type PacCliToolCategory,
  type PacCliToolsReport,
  type PacCliToolSource,
  type PacCliToolUpdateResult,
  type PacVersions,
} from "@t3tools/pac-contracts";
import { T, useGT, useLocale } from "gt-react";
import { ExtensionIcon } from "./ExtensionIcon";
import { CloudIcon, LaptopIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { isPacApiError } from "../api";
import { DiscoverButton } from "../memory/DiscoverButton";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import {
  cliToolCounts,
  cliToolNeedsSignIn,
  groupCliTools,
  type CliToolFilter,
} from "./cliTools.logic";
import { ComputerRequirement } from "./ComputerRequirement";
import type { PacSettingsPageProps } from "./index";
import {
  CopyPillButton,
  InlineError,
  MiniBadge,
  PillButton,
  ScopeTag,
  Segmented,
  SettingsBlock,
  SettingsNote,
  SettingsPageBody,
} from "./ui";

/** Where the list comes from: the cloud computer in the picker, or the device this App runs on. */
type CliToolsTarget = "computer" | "device";

/** The desktop App scans the device it runs on itself; null in a browser. */
function deviceCliTools() {
  const pac = typeof window === "undefined" ? undefined : window.desktopBridge?.pac;
  const get = pac?.getCliTools;
  const update = pac?.updateCliTool;
  return get && update
    ? {
        get: (refresh: boolean) => get(refresh) as Promise<PacCliToolsReport>,
        update: (id: string) => update(id) as Promise<PacCliToolUpdateResult>,
      }
    : null;
}

/** The device's list, read when the device tab is first shown. */
function useDeviceCliTools(active: boolean) {
  const [bridge] = useState(deviceCliTools);
  const [data, setData] = useState<PacCliToolsReport | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const requested = useRef(false);
  /** `rethrow`: a check the user asked for reports its failure beside the list already shown. */
  const load = async (refresh: boolean, rethrow = false) => {
    if (bridge === null) return;
    setError(null);
    try {
      setData(await bridge.get(refresh));
    } catch (cause) {
      if (rethrow) throw cause;
      setError(cause);
    }
  };
  const loadFirst = useEffectEvent(() => void load(false));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scans this device over IPC the first time its tab is shown
  useEffect(() => {
    if (!active || requested.current || bridge === null) return;
    requested.current = true;
    loadFirst();
  }, [active, bridge]);
  return { available: bridge !== null, bridge, data, error, load };
}

/** CLI 工具: the ordinary command-line tools on the computer, their updates and sign-ins. */
export default function CliToolsPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const locale = useLocale();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const [target, setTarget] = useState<CliToolsTarget>("computer");
  const cloud = usePacResource<PacCliToolsReport>(CLI_TOOLS.list, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const device = useDeviceCliTools(target === "device");
  const [filter, setFilter] = useState<CliToolFilter>("all");
  // Which list is being checked again, and whose check failed: each belongs to one target.
  const [checkingTarget, setCheckingTarget] = useState<CliToolsTarget | null>(null);
  const [failedCheck, setFailedCheck] = useState<{
    readonly target: CliToolsTarget;
    readonly error: unknown;
  } | null>(null);
  const runtime = usePacResource<PacVersions>(MAINTENANCE.versions);
  const [open, setOpen] = useState<string | null>(null);
  const onDevice = target === "device";
  const checking = checkingTarget === target;
  const checkError = failedCheck?.target === target ? failedCheck.error : null;
  const report = onDevice
    ? { data: device.data, error: device.error }
    : { data: cloud.data, error: cloud.error };
  const tools = report.data?.tools ?? [];
  const counts = cliToolCounts(tools);
  const groups = groupCliTools(tools, filter);
  const tooOld = !onDevice && isPacApiError(cloud.error) && cloud.error.status === 404;
  // The switch is for a cloud computer; when the picker is on this device, one list is enough.
  const showSwitch = device.available && computer?.isLocal !== true;

  const updateTool = (id: string): Promise<PacCliToolUpdateResult> =>
    onDevice ? device.bridge!.update(id) : api!.post<PacCliToolUpdateResult>(CLI_TOOLS.update(id));
  const reload = () => (onDevice ? void device.load(false) : cloud.reload());

  const categoryLabel: Record<PacCliToolCategory, string> = {
    cloud: gt`Cloud services & accounts`,
    mobile: gt`Mobile & app release`,
    container: gt`Containers & network`,
    dev: gt`Development`,
    media: gt`Media & files`,
    system: gt`System & automation`,
    other: gt({ context: "group of CLI tools not in any other group" })`Other`,
  };

  const checkAgain = async () => {
    const checked = target;
    setCheckingTarget(checked);
    setFailedCheck(null);
    try {
      if (checked === "device") {
        await device.load(true, true);
      } else if (api !== null) {
        await api.get(CLI_TOOLS.list, { query: { refresh: "1" } });
        cloud.reload();
      }
    } catch (error) {
      setFailedCheck({ target: checked, error });
    }
    setCheckingTarget((current) => (current === checked ? null : current));
  };

  const sourceNames = (report.data?.updateSources ?? [])
    .filter((source) => source.checked)
    .map((source) => ({ brew: "Homebrew", npm: "npm", apt: "apt" })[source.name]);

  return (
    <SettingsPageBody
      title={gt({
        context: "PAC settings section: ordinary command-line tools on the computer, not AI",
      })`CLI tools`}
      tag={<ScopeTag scope={onDevice ? "client" : "computer"} computer={computer} />}
      actions={
        <>
          {!onDevice ? <DiscoverButton kind="cli" /> : null}
          <PillButton
            disabled={checking || (!onDevice && api === null)}
            onClick={() => void checkAgain()}
          >
            {checking ? <Spinner size="sm" /> : <RefreshCwIcon />}
            {checking ? <T>Checking…</T> : <T>Check again</T>}
          </PillButton>
        </>
      }
    >
      {showSwitch ? (
        <div className="flex">
          <Segmented
            label={gt`Whose CLI tools`}
            value={target}
            onChange={(next) => {
              setTarget(next);
              setOpen(null);
            }}
            options={[
              {
                value: "computer",
                label: (
                  <span className="flex items-center gap-1.5">
                    <CloudIcon className="size-3.5" />
                    {gt`Cloud computer · ${{ name: computer?.label ?? "" }}`}
                  </span>
                ),
              },
              {
                value: "device",
                label: (
                  <span className="flex items-center gap-1.5">
                    <LaptopIcon className="size-3.5" />
                    {gt({ context: "the device the Pac App runs on" })`This device`}
                  </span>
                ),
              },
            ]}
          />
        </div>
      ) : null}
      {!onDevice && api === null ? (
        <ComputerRequirement target="connection">
          <T>Connect to this computer to check its CLI tools.</T>
        </ComputerRequirement>
      ) : tooOld ? (
        <ComputerRequirement target="updates">
          {runtime.data?.runtime
            ? gt`CLI tools require ACO ${{ needed: CLI_TOOLS_MIN_RUNTIME }} or later. This computer runs ${{ current: runtime.data.runtime }}.`
            : gt`CLI tools require ACO ${{ needed: CLI_TOOLS_MIN_RUNTIME }} or later.`}
        </ComputerRequirement>
      ) : report.data === undefined ? (
        report.error ? (
          <InlineError error={report.error} />
        ) : (
          <div className="flex items-center gap-2.5 py-6 text-sm text-muted-foreground">
            <Spinner size="sm" />
            {onDevice ? (
              <T>Looking for command-line tools on this device…</T>
            ) : (
              <T>Looking for command-line tools on this computer…</T>
            )}
          </div>
        )
      ) : (
        <>
          <div role="group" aria-label={gt`Show`} className="flex flex-wrap items-center gap-2">
            <FilterStat
              label={gt`Installed`}
              value={counts.all}
              active={filter === "all"}
              onClick={() => setFilter("all")}
            />
            <FilterStat
              label={gt({ context: "count of CLI tools with a newer version" })`Can update`}
              value={counts.updates}
              warn={counts.updates > 0}
              active={filter === "updates"}
              onClick={() => setFilter(filter === "updates" ? "all" : "updates")}
            />
            <FilterStat
              label={gt`Need sign-in`}
              value={counts["sign-in"]}
              warn={counts["sign-in"] > 0}
              active={filter === "sign-in"}
              onClick={() => setFilter(filter === "sign-in" ? "all" : "sign-in")}
            />
          </div>
          <InlineError error={checkError} />
          {groups.length === 0 ? (
            <div className="rounded-pac-card border border-dashed border-foreground/12 px-5 py-8 text-center text-sm text-muted-foreground">
              {filter === "updates" ? (
                <T>Everything is up to date.</T>
              ) : filter === "sign-in" ? (
                <T>No tool is waiting for a sign-in.</T>
              ) : (
                <T>No command-line tools found on this computer.</T>
              )}
            </div>
          ) : (
            groups.map((group) => (
              <SettingsBlock
                key={group.category}
                title={`${categoryLabel[group.category]} · ${group.tools.length}`}
              >
                {group.tools.map((tool) => (
                  <CliToolRow
                    key={`${target}:${tool.id}`}
                    tool={tool}
                    open={open === tool.id}
                    onToggle={() => setOpen(open === tool.id ? null : tool.id)}
                    canUpdate={onDevice || api !== null}
                    onUpdate={updateTool}
                    onChanged={reload}
                  />
                ))}
              </SettingsBlock>
            ))
          )}
          <SettingsNote>
            {gt`Checked ${{ time: new Date(report.data.scannedAt).toLocaleString(locale) }}.`}{" "}
            {sourceNames.length > 0
              ? gt`Updates come from ${{ sources: sourceNames.join(" · ") }}.`
              : gt`Updates could not be checked on this computer.`}{" "}
            <T>Manage Claude Code and Codex in Models & Agents.</T>
          </SettingsNote>
        </>
      )}
    </SettingsPageBody>
  );
}

/** A count that is also the filter: "已安装 7", "可更新 3", "需登录 2". */
function FilterStat(props: {
  readonly label: string;
  readonly value: number;
  readonly active: boolean;
  readonly warn?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={cn(
        "inline-flex min-h-8 pointer-coarse:min-h-11 items-center gap-2 rounded-full border px-3 text-pac-sm font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        props.active
          ? "border-transparent bg-pac-action text-pac-ink"
          : "border-foreground/10 bg-foreground/[0.02] text-muted-foreground hover:text-foreground",
      )}
    >
      {props.label}
      <span
        className={cn(
          "font-mono text-sm font-medium",
          props.active ? "text-pac-ink" : props.warn ? "text-warning" : "text-foreground",
        )}
      >
        {props.value}
      </span>
    </button>
  );
}

function CliToolRow(props: {
  readonly tool: PacCliTool;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly canUpdate: boolean;
  readonly onUpdate: (id: string) => Promise<PacCliToolUpdateResult>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const { tool } = props;
  const [updating, setUpdating] = useState(false);
  const [result, setResult] = useState<PacCliToolUpdateResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const sourceLabel: Record<PacCliToolSource, string> = {
    brew: "Homebrew",
    "brew-cask": "Homebrew cask",
    npm: "npm",
    apt: "apt",
    other: gt`Installed by hand or with the system`,
  };
  const auth = tool.auth;
  const authBadge =
    auth?.state === "signed-in" ? (
      <MiniBadge tone="ok">{gt`Signed in`}</MiniBadge>
    ) : auth?.state === "signed-out" ? (
      <MiniBadge tone="warn">{gt`Not signed in`}</MiniBadge>
    ) : auth?.state === "expired" ? (
      <MiniBadge tone="error">{gt`Sign-in expired`}</MiniBadge>
    ) : auth?.state === "unknown" ? (
      <MiniBadge>{gt`Can't tell`}</MiniBadge>
    ) : null;

  const update = async () => {
    if (!props.canUpdate) return;
    setUpdating(true);
    setError(null);
    setResult(null);
    try {
      const answer = await props.onUpdate(tool.id);
      setResult(answer);
      props.onChanged();
    } catch (cause) {
      setError(cause);
    }
    setUpdating(false);
  };

  const signInHint = auth?.signInCommand
    ? gt`Run this in a terminal on the computer. It opens a browser page or asks for a key.`
    : gt`Sign in with the tool's own command in a terminal on the computer.`;

  return (
    <div data-pac-settings-row="" className="border-b border-foreground/6">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <ExtensionIcon kind="cli" id={tool.command} size="row" />
        <button
          type="button"
          onClick={props.onToggle}
          aria-expanded={props.open}
          className="flex min-w-[min(100%,8rem)] flex-1 flex-col gap-1 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-foreground">{tool.name}</span>
            {tool.command !== tool.name ? (
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {tool.command}
              </span>
            ) : null}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {tool.version ? `v${tool.version}` : gt`Version unknown`}
            {auth?.state === "signed-in" && auth.account ? ` · ${auth.account}` : ""}
          </span>
        </button>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {tool.update ? (
            <MiniBadge tone="warn">{gt`Update to ${{ version: tool.update.latest }}`}</MiniBadge>
          ) : null}
          {authBadge}
          {tool.update?.canRun ? (
            <PillButton
              className="px-3"
              disabled={updating || !props.canUpdate}
              onClick={() => void update()}
            >
              {updating ? <Spinner size="sm" /> : null}
              {updating ? <T>Updating…</T> : <T>Update</T>}
            </PillButton>
          ) : null}
          {cliToolNeedsSignIn(tool) && !props.open ? (
            <PillButton className="px-3" onClick={props.onToggle}>
              <T>Sign in</T>
            </PillButton>
          ) : null}
          <button
            type="button"
            onClick={props.onToggle}
            aria-expanded={props.open}
            aria-label={props.open ? gt`Hide details` : gt`Show details`}
            className="flex size-8 pointer-coarse:size-11 items-center justify-center rounded-full text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-foreground/6 hover:text-foreground"
          >
            <PacMorphIcon name={props.open ? "down" : "right"} size={14} className="shrink-0" />
          </button>
        </div>
      </div>
      {props.open ? (
        <dl className="mb-3 grid grid-cols-[minmax(0,28%)_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-pac-card border border-foreground/8 bg-foreground/[0.02] p-4 text-sm leading-5.5">
          <DetailRow label={gt`Location`}>
            <span className="font-mono break-all text-foreground">{tool.path}</span>
          </DetailRow>
          <DetailRow label={gt`Installed with`}>
            {sourceLabel[tool.source]}
            {tool.packageName && tool.packageName !== tool.command ? (
              <span className="font-mono"> · {tool.packageName}</span>
            ) : null}
          </DetailRow>
          {auth ? (
            <DetailRow label={gt`Account`}>
              <span className="flex flex-wrap items-center gap-2">
                {authBadge}
                {auth.account ? <span className="text-foreground">{auth.account}</span> : null}
              </span>
            </DetailRow>
          ) : null}
          {auth && auth.state !== "signed-in" ? (
            <DetailRow label={gt`Sign in`}>
              <span className="flex flex-col gap-1.5">
                {auth.signInCommand ? <CommandLine command={auth.signInCommand} /> : null}
                <span>{signInHint}</span>
                {auth.state === "unknown" && auth.detail ? (
                  <span className="font-mono break-all">{auth.detail}</span>
                ) : null}
              </span>
            </DetailRow>
          ) : null}
          {tool.update ? (
            <DetailRow label={gt`Update`}>
              <span className="flex flex-col gap-1.5">
                <CommandLine command={tool.update.command} />
                {!tool.update.canRun ? (
                  <span>
                    <T>Needs administrator rights. Run this in a terminal on the computer.</T>
                  </span>
                ) : null}
              </span>
            </DetailRow>
          ) : null}
        </dl>
      ) : null}
      {result ? (
        <div className="mb-3 flex flex-col gap-2 text-sm leading-5.5">
          <span className={result.ok ? "text-success" : "text-destructive"}>
            {result.ok
              ? gt`${{ name: tool.name }} is updated.`
              : gt`${{ name: tool.name }} could not be updated.`}
          </span>
          {!result.ok && result.output ? (
            <pre className="max-h-48 overflow-auto rounded-lg bg-foreground/[0.04] p-2.5 font-mono text-sm leading-5.5 whitespace-pre-wrap break-all text-muted-foreground">
              {result.output}
            </pre>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <div className="py-1">
          <InlineError error={error} />
        </div>
      ) : null}
    </div>
  );
}

function DetailRow(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <>
      <dt className="pt-0.5 text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 text-muted-foreground">{props.children}</dd>
    </>
  );
}

function CommandLine(props: { readonly command: string }) {
  const gt = useGT();
  return (
    <span className="flex items-center gap-1">
      <code className="min-w-0 rounded-md bg-foreground/[0.05] px-2 py-1 font-mono text-foreground">
        {props.command}
      </code>
      <CopyPillButton compact text={props.command} ariaLabel={gt`Copy command`} />
    </span>
  );
}
