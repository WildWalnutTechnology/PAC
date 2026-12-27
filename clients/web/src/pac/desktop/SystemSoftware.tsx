import {
  SYSTEM,
  type PacSoftwareApp,
  type PacSoftwareOperation,
  type PacSoftwareReport,
  type PacSoftwareRequest,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  LockKeyholeIcon,
  PackageIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { formatFixed } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { isPacApiError, type PacApi } from "../api";
import { currentPacApi, invalidatePacRead, type CachedRead } from "../cache/pacCache";
import { CleanupConfirmation } from "./CleanupConfirmation";
import { DesktopGlyph } from "./glyphs";
import { systemPanel } from "./SystemControls";
import { usePacCompact } from "../shell/pacPhone";
import { SystemPhoneSearch } from "./SystemPhoneParts";

const PREVIEW_SIZE = 6;

// Descriptions follow the Agent computer's software manager. Only ACO decides what is available.
function useSoftwareLabels() {
  const gt = useGT();
  return new Map([
    ["libreoffice", { icon: "file-text", detail: gt`Documents, spreadsheets and slides` }],
    ["blender", { icon: "box", detail: gt`3D modeling, animation and rendering` }],
    ["godot", { icon: "board", detail: gt`2D and 3D game development` }],
    ["gimp", { icon: "image", detail: gt`Photo and layer editing` }],
    ["inkscape", { icon: "pen-tool", detail: gt`Vector graphics and SVG editing` }],
    ["kdenlive", { icon: "video", detail: gt`Multitrack video editing` }],
    ["ffmpeg", { icon: "terminal", detail: gt`Audio and video conversion` }],
    ["imagemagick", { icon: "camera", detail: gt`Batch image processing` }],
    ["freecad", { icon: "wrench", detail: gt`Parametric mechanical design` }],
    ["openscad", { icon: "code", detail: gt`Code-based 3D modeling` }],
    ["kicad", { icon: "workflow", detail: gt`Circuit and PCB design` }],
    ["qgis", { icon: "map", detail: gt`Maps and geographic analysis` }],
    ["paraview", { icon: "chart", detail: gt`Scientific visualization` }],
    ["slicer", { icon: "box", detail: gt`3D medical imaging` }],
    ["chrome", { icon: "globe", detail: gt`Default Agent browser` }],
    ["chromium", { icon: "globe", detail: gt`Browser with a separate profile` }],
    ["python", { icon: "terminal", detail: gt`Python runtime` }],
    ["node", { icon: "code", detail: gt`JavaScript runtime` }],
    ["git", { icon: "workflow", detail: gt`Version control` }],
    ["gcc", { icon: "code", detail: gt`C compiler` }],
  ]);
}

type SoftwareProps = {
  readonly api: PacApi;
  readonly computer: string;
  readonly software: CachedRead<PacSoftwareReport>;
  readonly readOnly: boolean;
  readonly active: boolean;
  readonly visible: boolean;
  readonly onChanged: () => void;
  readonly onOpenComputer: () => void;
};

function useSoftwareChange(props: SoftwareProps) {
  const gt = useGT();
  const { api, software, active } = props;
  const [sending, setSending] = useState<PacSoftwareRequest | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<PacSoftwareOperation | null>(null);
  const operation = software.data?.operation;
  const running = operation?.status === "running";
  const reload = useEffectEvent(software.reload);
  const notify = useEffectEvent(props.onChanged);
  const watching = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow a package transaction across window minimization without starting a second install.
  useEffect(() => {
    if (!active || software.loading || software.error || !operation) return;
    if (running) {
      watching.current = operation.operationId;
      const timer = window.setTimeout(() => reload(), 2000);
      return () => window.clearTimeout(timer);
    }
    if (watching.current === operation.operationId) {
      watching.current = null;
      setSubmitted(operation);
      setFailure(null);
      notify();
    }
  }, [active, software.loading, software.error, operation, running]);

  const waiting =
    sending ??
    (running
      ? operation
      : software.loading &&
          submitted?.status === "running" &&
          submitted.operationId !== operation?.operationId
        ? submitted
        : null);
  const disabled = props.readOnly || !!waiting || software.loading || !!software.error;
  const apply = async (app: PacSoftwareApp) => {
    if (disabled || app.required || !props.visible || currentPacApi(api) !== api) return;
    const request = { id: app.id, action: app.installed ? "remove" : "install" } as const;
    setSending(request);
    setSubmitted(null);
    setFailure(null);
    try {
      const accepted = await api.post<PacSoftwareOperation>(SYSTEM.software, request, {
        signal: AbortSignal.timeout(45_000),
      });
      if (currentPacApi(api) !== api) return;
      watching.current = accepted.operationId;
      setSubmitted(accepted);
    } catch (cause) {
      if (currentPacApi(api) !== api) return;
      setFailure(
        isPacApiError(cause) && cause.status === 403
          ? gt`You don’t have permission to manage software.`
          : isPacApiError(cause) && cause.code === "update_in_progress"
            ? gt`Wait for the ACO update to finish and try again.`
            : gt`Could not confirm the change. Check the software list before trying again.`,
      );
    }
    invalidatePacRead(api, SYSTEM.software);
    setSending(null);
    software.reload();
  };
  return {
    apply,
    disabled,
    waiting,
    failure,
    // ACO keeps the last result until the next change. Don't replay it every time this page opens.
    operation: running || submitted?.operationId === operation?.operationId ? operation : undefined,
    reload: () => {
      setFailure(null);
      software.reload();
    },
  };
}

function SoftwareStatus(props: {
  readonly apps: PacSoftwareApp[];
  readonly change: ReturnType<typeof useSoftwareChange>;
}) {
  const gt = useGT();
  const { operation, waiting, failure } = props.change;
  const id = waiting?.id ?? operation?.id;
  const name = props.apps.find((app) => app.id === id)?.name ?? id;
  if (waiting) {
    const phase = operation?.status === "running" ? operation.phase : undefined;
    const task =
      phase === "syncing"
        ? gt`Syncing shortcuts…`
        : phase === "verifying"
          ? gt`Verifying…`
          : phase === "downloading"
            ? gt`Downloading…`
            : waiting.action === "install"
              ? gt`Installing…`
              : gt`Removing…`;
    return (
      <div role="status" className="flex items-center gap-2 text-pac-sm">
        <Spinner size="sm" />
        {name} · {task}
      </div>
    );
  }
  const problem =
    failure ??
    (operation?.error === "sync_failed"
      ? gt`Software changed, but shortcuts could not be updated.`
      : operation?.status === "failed"
        ? gt`Could not confirm the change. Check the software list before trying again.`
        : null);
  if (problem)
    return (
      <p role="alert" className="text-pac-sm text-pac-warn-text">
        {!failure && name ? name + " · " : null}
        {problem}
      </p>
    );
  if (
    operation &&
    name &&
    props.apps.some(
      (app) => app.id === operation.id && app.installed === (operation.action === "install"),
    )
  ) {
    return (
      <p role="status" className="flex items-center gap-1.5 text-pac-sm text-pac-ok-text">
        <CheckCircle2Icon className="size-4" />
        {operation.action === "install" ? gt`Installed ${{ name }}` : gt`Uninstalled ${{ name }}`}
      </p>
    );
  }
  return null;
}

export function SystemSoftware(props: SoftwareProps) {
  const gt = useGT();
  const phone = usePacCompact();
  const labels = useSoftwareLabels();
  const [filter, setFilter] = useState<"all" | "installed" | "available">("all");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [uninstall, setUninstall] = useState<PacSoftwareApp | null>(null);
  const change = useSoftwareChange(props);
  const { data, error } = props.software;
  const apps = data?.apps ?? [];
  if (uninstall && (!props.visible || change.disabled || !apps.includes(uninstall)))
    setUninstall(null);
  const order = Array.from(labels.keys());
  const query = search.trim().toLowerCase();
  const matches = apps
    .filter(
      (app) =>
        (filter === "all" || app.installed === (filter === "installed")) &&
        [app.name, app.id, labels.get(app.id)?.detail].some((field) =>
          field?.toLowerCase().includes(query),
        ),
    )
    .toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const result = expanded || query ? matches : matches.slice(0, PREVIEW_SIZE);
  const installed = apps.filter((app) => app.installed).length;
  const title = gt`App management`;
  const old = error?.status === 404;
  const unavailable = old || data?.available === false;
  const problem = old
    ? gt`Update ACO to manage Agent computer software here.`
    : error
      ? gt`Could not load software. Try refreshing the list.`
      : unavailable
        ? gt`Software management isn’t available on this computer.`
        : null;
  const compactStatus = !phone && !data?.available && !!problem;
  return (
    <section
      aria-label={title}
      data-pac-system-section=""
      data-phone-software={phone ? "" : undefined}
      className={cn(
        systemPanel,
        "flex gap-3 p-4",
        compactStatus ? "flex-wrap items-center @lg:px-5" : "flex-col @lg:p-5",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          {!phone && (
            <h3
              className={cn(
                "font-semibold",
                compactStatus ? "flex items-center gap-2 text-sm" : "text-base",
              )}
            >
              {compactStatus && (
                <PackageIcon aria-hidden className="size-4 text-muted-foreground" />
              )}
              {title}
            </h3>
          )}
          {data?.available && (
            <p className="mt-1 text-xs text-muted-foreground">{gt`All Agent desktops on this computer share these apps. Sizes are estimates.`}</p>
          )}
        </div>
        {data?.available && (
          <div className="w-full @2xl:w-48">
            {phone ? (
              <SystemPhoneSearch
                value={search}
                onChange={setSearch}
                placeholder={gt`Search by name or purpose`}
              />
            ) : (
              <Input
                type="search"
                placeholder={gt`Search by name or purpose`}
                aria-label={gt`Search apps`}
                value={search}
                onValueChange={setSearch}
              />
            )}
          </div>
        )}
      </div>
      {problem ? (
        <div className="flex min-w-0 grow flex-wrap items-center justify-between gap-2">
          <p role={unavailable ? "status" : "alert"} className="text-pac-sm text-muted-foreground">
            {problem}
          </p>
          {old ? (
            <Button
              size="sm"
              variant="outline"
              onClick={props.onOpenComputer}
            >{gt`Open Agent computer`}</Button>
          ) : error ? (
            <Button size="sm" variant="outline" onClick={change.reload}>
              <RefreshCwIcon />
              {gt`Retry`}
            </Button>
          ) : null}
        </div>
      ) : !data ? (
        <Spinner size="sm" />
      ) : null}
      {data?.available && !unavailable && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup
              aria-label={title}
              value={[filter]}
              onValueChange={([next]) => {
                if (next === "all" || next === "installed" || next === "available") {
                  setFilter(next);
                  setExpanded(false);
                }
              }}
              className="max-w-full overflow-x-auto"
            >
              <ToggleGroupItem value="all">
                {gt`All`} {apps.length}
              </ToggleGroupItem>
              <ToggleGroupItem value="installed">
                {gt({ context: "app center section" })`Installed`} {installed}
              </ToggleGroupItem>
              <ToggleGroupItem value="available">
                {gt`Not installed`} {apps.length - installed}
              </ToggleGroupItem>
            </ToggleGroup>
            {props.readOnly ? (
              <p className="text-xs text-muted-foreground">{gt`You don’t have permission to manage software.`}</p>
            ) : (
              !error && <SoftwareStatus apps={apps} change={change} />
            )}
          </div>
          <ul
            data-phone-system-list={phone ? "" : undefined}
            className="grid min-w-0 gap-x-8 @2xl:grid-cols-2"
          >
            {result.map((app) => {
              const label = labels.get(app.id);
              return (
                <li
                  key={app.id}
                  className="flex min-w-0 items-center gap-2.5 border-t border-foreground/8 py-3"
                >
                  <DesktopGlyph
                    kind="app"
                    appId={`catalog.${app.id}`}
                    icon={label?.icon}
                    size={phone ? 40 : 38}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-sm font-medium wrap-anywhere">{app.name}</span>
                      {app.bytes > 0 && (
                        <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                          {app.bytes >= 1e9
                            ? formatFixed(app.bytes / 1e9, 1) + " GB"
                            : Math.max(1, Math.round(app.bytes / 1e6)) + " MB"}
                        </span>
                      )}
                    </div>
                    <p className="text-xs wrap-anywhere text-muted-foreground">
                      {label?.detail ?? app.id}
                    </p>
                  </div>
                  {app.required ? (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <LockKeyholeIcon className="size-3.5" />
                      {app.installed ? gt`Protected` : gt`Not installed`}
                    </span>
                  ) : (
                    <Button
                      variant={app.installed ? "ghost-destructive" : "secondary"}
                      size="sm-pill"
                      disabled={change.disabled}
                      aria-label={
                        app.installed
                          ? gt`Uninstall ${{ name: app.name }}`
                          : gt`Install ${{ name: app.name }}`
                      }
                      aria-haspopup={app.installed ? "dialog" : undefined}
                      onClick={() => (app.installed ? setUninstall(app) : void change.apply(app))}
                    >
                      {change.waiting?.id === app.id ? (
                        <Spinner size="sm" />
                      ) : app.installed ? (
                        gt`Uninstall`
                      ) : (
                        gt`Install`
                      )}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {!result.length && (
            <p className="py-3 text-center text-pac-sm text-muted-foreground">{gt`No results found`}</p>
          )}
          {!query && matches.length > PREVIEW_SIZE && (
            <div className="flex justify-center">
              <Button
                size="sm"
                variant="ghost-muted"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? gt`Show less` : gt`Show all ${{ count: matches.length }}`}
                <ChevronDownIcon className={expanded ? "rotate-180" : undefined} />
              </Button>
            </div>
          )}
        </>
      )}
      {uninstall && (
        <CleanupConfirmation
          title={gt`Uninstall ${{ name: uninstall.name }}?`}
          description={
            <>
              <span className="mb-2 block font-medium text-foreground">{props.computer}</span>
              {gt`Save your work and quit the app first. It will be removed from all Agent desktops on this computer. Your files and settings will be kept.`}
            </>
          }
          action={gt`Uninstall`}
          busy={false}
          onCancel={() => setUninstall(null)}
          onConfirm={() => {
            setUninstall(null);
            void change.apply(uninstall);
          }}
        />
      )}
    </section>
  );
}
