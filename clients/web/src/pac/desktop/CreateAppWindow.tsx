import { useAppFailure } from "./appFailure";
import { submitAppAction } from "./appActions";
import { APPS, type InstalledApp } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BookmarkIcon,
  ChartColumnIcon,
  ChevronRightIcon,
  Columns3Icon,
  TimerIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HammerIcon,
  MessageSquarePlusIcon,
  RotateCwIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { isPacApiError, type PacApi } from "../api";
import { PacLoaderBlock } from "../cache/PacLoading";
import { AppCenter, CreateAppWizard, stateLabel } from "./AppCenter";
import type { AppCenterSection } from "./appCenter.logic";
import { PhoneMarketLogs } from "./PhoneMarketLogs";
import { usePacCompact } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import { isEmbeddedCapabilityApp } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";
import { useApiGet } from "./useApiGet";

type StudioTab = "agent" | "mine" | "manual";

function statusDotClass(state: InstalledApp["state"]): string {
  switch (state) {
    case "running":
      return "bg-success";
    case "starting":
    case "installing":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/50";
  }
}

function CustomAppLogsDialog(props: {
  readonly api: PacApi | null;
  readonly app: InstalledApp | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const logs = useApiGet<{ lines: string[] }>(
    props.api,
    props.app ? `${APPS.logs(props.app.id)}?tail=160` : null,
  );
  if (phone && props.app)
    return (
      <PhoneMarketLogs
        app={props.app}
        status={stateLabel(gt, props.app.state)}
        logs={logs}
        onClose={props.onClose}
      />
    );
  return (
    <Dialog open={props.app !== null} onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {props.app ? `${props.app.title} · ${gt`Container logs`}` : gt`Container logs`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {logs.data ? (
            <pre className="max-h-[55vh] overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground/85">
              {logs.data.lines.join("\n") || gt`No log lines yet.`}
            </pre>
          ) : logs.error ? (
            <p className="text-sm text-muted-foreground">{logs.error.message}</p>
          ) : (
            <PacLoaderBlock size="sm" />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Standalone PAC Paper "创造应用" (Create App Studio) window: runs inside a thread's right panel
 * in 工作, on the Desktop, or in a popped-out window. Lets the user create AI-native PAC Apps with
 * an Agent, manage/hot-reload/iterate their custom apps, or manually attach local folders & Docker.
 */
interface CreateAppWindowProps {
  readonly api: PacApi | null;
  readonly apps: ReadonlyArray<InstalledApp>;
  readonly onCreateWithAgent: (idea: string) => void;
  readonly onIterateWithAgent?: ((app: InstalledApp) => void) | undefined;
  readonly onOpenApp: (app: InstalledApp) => void;
  readonly onChanged: () => void;
}

export function CreateAppWindow(props: CreateAppWindowProps) {
  const phone = usePacCompact();
  return phone ? <PhoneCreateWindow {...props} /> : <CreateAppStudio {...props} />;
}

function PhoneCreateWindow(props: CreateAppWindowProps) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const [section, setSection] = useState<AppCenterSection>("create");
  const [selected, setSelected] = useState<string | null>(null);
  if (!computer) return <p>{gt`No computer yet`}</p>;
  return (
    <AppCenter
      {...props}
      title={gt`Applications`}
      environmentId={computer.environmentId}
      computerLabel={computer.label}
      section={section}
      onSection={setSection}
      selectedId={selected}
      onSelect={setSelected}
    />
  );
}

const icons = {
  pomodoro: TimerIcon,
  habits: ChartColumnIcon,
  bookmarks: BookmarkIcon,
  kanban: Columns3Icon,
};

export function CreateAppStudio(
  props: CreateAppWindowProps & {
    readonly initialTab?: StudioTab;
    readonly onCreated?: (app: InstalledApp) => void;
  },
) {
  const gt = useGT();
  const appFailure = useAppFailure();
  const phone = usePacCompact();
  const customApps = props.apps.filter(
    (app) =>
      app.source === "custom" &&
      app.state !== "not-installed" &&
      !isEmbeddedCapabilityApp(app.id) &&
      app.id !== "custom.pac-slides",
  );
  const [tab, setTab] = useState<StudioTab>(props.initialTab ?? "agent");
  const [idea, setIdea] = useState("");
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [logsApp, setLogsApp] = useState<InstalledApp | null>(null);
  const starterTemplates = [
    {
      id: "pomodoro",
      title: gt`Pomodoro & focus list`,
      summary: gt`25-min focus timer, daily task list, and stats with MCP read/write tools`,
      prompt: gt`Pomodoro focus timer with daily task list, completion stats, and MCP tools`,
    },
    {
      id: "habits",
      title: gt`Daily habit tracker`,
      summary: gt`Streak heatmap, habit goals, and weekly summary queryable by Agents`,
      prompt: gt`Daily habit tracker with streak grid, check-in actions, and MCP tools`,
    },
    {
      id: "bookmarks",
      title: gt`Ideas & bookmark inbox`,
      summary: gt`Tagged quick-capture cards with full-text search and Agent archiving`,
      prompt: gt`Personal ideas and bookmark inbox with tags, full-text search, and MCP tools`,
    },
    {
      id: "kanban",
      title: gt`Project kanban board`,
      summary: gt`To-do / In progress / Done three-column board synced with Agents`,
      prompt: gt`Lightweight three-column kanban board with priority tags and MCP task tools`,
    },
  ] as const;

  const triggerCreate = (text: string) => {
    props.onCreateWithAgent(text);
    if (text === idea) setIdea("");
  };

  const restartCustomApp = async (app: InstalledApp) => {
    const api = props.api;
    if (!api || restartingId !== null) return;
    setRestartingId(app.id);
    try {
      await submitAppAction(api, app.id, "restart", {});
      props.onChanged();
      toastManager.add({
        type: "success",
        title: `${app.title} ${gt`restarted`}`,
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not restart app`,
        description: isPacApiError(cause) ? cause.message : String(cause),
      });
    }
    setRestartingId(null);
  };

  if (phone)
    return (
      <section data-pac-create-app-window="" data-pac-market-studio="">
        <div data-pac-market-segments="" role="group" aria-label={gt`Create App sections`}>
          <button
            type="button"
            aria-pressed={tab === "agent"}
            onClick={() => setTab("agent")}
          >{gt`Create`}</button>
          <button
            type="button"
            aria-pressed={tab === "mine"}
            onClick={() => setTab("mine")}
          >{gt`My apps`}</button>
          <button
            type="button"
            aria-pressed={tab === "manual"}
            onClick={() => setTab("manual")}
          >{gt`Developer`}</button>
        </div>
        {tab === "agent" ? (
          <>
            <div data-pac-market-art="create">
              <strong>{gt`What app would you like to build?`}</strong>
            </div>
            <form
              data-pac-market-idea=""
              onSubmit={(event) => {
                event.preventDefault();
                triggerCreate(idea);
              }}
            >
              <textarea
                value={idea}
                aria-label={gt`What app would you like to build?`}
                placeholder={gt`e.g. Pomodoro focus timer with daily stats`}
                rows={2}
                onChange={(event) => setIdea(event.target.value)}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm text-muted-foreground">~/pac-apps/</span>
                <button type="submit">
                  <ArrowUpRightIcon size={17} />
                  {gt`Start`}
                </button>
              </div>
            </form>
            <h2>{gt`Start from a template`}</h2>
            <div data-pac-market-group="">
              {starterTemplates.map((template) => {
                const Icon = icons[template.id];
                return (
                  <button
                    type="button"
                    key={template.id}
                    data-pac-market-category={template.id}
                    onClick={() => setIdea(template.prompt)}
                  >
                    <span aria-hidden>
                      <Icon size={18} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-left">{template.title}</span>
                    <ChevronRightIcon size={16} />
                  </button>
                );
              })}
            </div>
          </>
        ) : tab === "mine" ? (
          <>
            <h2>{gt`Custom apps`}</h2>
            {customApps.length ? (
              customApps.map((app) => (
                <article key={app.id} data-pac-market-custom="">
                  <div data-pac-market-row="">
                    <button type="button" onClick={() => props.onOpenApp(app)}>
                      <DesktopGlyph kind="app" appId={app.id} icon={app.icon} size={60} />
                      <span>
                        <strong>{app.title}</strong>
                        <small>
                          {app.version} · {stateLabel(gt, app.state)}
                        </small>
                      </span>
                    </button>
                    <div data-pac-market-action="">
                      <button type="button" onClick={() => props.onOpenApp(app)}>{gt`Open`}</button>
                    </div>
                  </div>
                  <p>{app.id}</p>
                  {app.error && (
                    <p role="alert" className="text-destructive">
                      {appFailure(app.error)}
                    </p>
                  )}
                  <div className="flex items-center">
                    {props.onIterateWithAgent && (
                      <button type="button" onClick={() => props.onIterateWithAgent?.(app)}>
                        <MessageSquarePlusIcon size={18} />
                        {gt`Iterate with Agent`}
                      </button>
                    )}
                    <span className="flex-1" />
                    <button
                      type="button"
                      aria-label={gt`Restart`}
                      disabled={restartingId !== null || !props.api}
                      onClick={() => void restartCustomApp(app)}
                    >
                      {restartingId === app.id ? <Spinner /> : <RotateCwIcon size={18} />}
                    </button>
                    <button
                      type="button"
                      aria-label={gt`Logs`}
                      disabled={!props.api}
                      onClick={() => setLogsApp(app)}
                    >
                      <FileTextIcon size={18} />
                    </button>
                  </div>
                </article>
              ))
            ) : (
              <button
                type="button"
                className="w-full py-8 text-(--pac-touch-blue)"
                onClick={() => setTab("agent")}
              >{gt`Create app`}</button>
            )}
          </>
        ) : (
          <CreateAppWizard
            api={props.api}
            onCreated={
              props.onCreated ??
              ((app) => {
                props.onChanged();
                props.onOpenApp(app);
              })
            }
          />
        )}
        <CustomAppLogsDialog api={props.api} app={logsApp} onClose={() => setLogsApp(null)} />
      </section>
    );
  return (
    <div
      data-pac-create-app-window=""
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-pac-base text-foreground"
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-pac-card px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-foreground">
            <HammerIcon className="size-3.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-medium text-foreground">
              <T>Create App</T>
            </h2>
          </div>
        </div>

        <div
          role="tablist"
          aria-label={gt`Create App sections`}
          className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-muted/50 p-0.5"
        >
          {(
            [
              { id: "agent", label: gt`Create` },
              {
                id: "mine",
                label:
                  customApps.length > 0 ? `${gt`My apps`} (${customApps.length})` : gt`My apps`,
              },
              { id: "manual", label: gt`Developer` },
            ] as const
          ).map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              onClick={() => setTab(entry.id)}
              className={cn(
                "h-6 rounded-md px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                tab === entry.id
                  ? "bg-foreground font-medium text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </header>

      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-5">
          {tab === "agent" ? (
            <>
              <section className="flex flex-col gap-3.5 rounded-xl border border-border bg-pac-card p-4">
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-medium text-foreground">
                    <T>Describe the app you want to build</T>
                  </h3>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <T>
                      Your Agent writes a lightweight PAC App in ~/pac-apps/ with live web UI,
                      persistent /data storage, and /mcp tools so you and Agents can use it anytime.
                    </T>
                  </p>
                </div>
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    triggerCreate(idea);
                  }}
                >
                  <Input
                    value={idea}
                    onChange={(event) => setIdea(event.target.value)}
                    placeholder={gt`e.g. Pomodoro focus timer with daily stats`}
                  />
                  <Button type="submit" className="shrink-0">
                    <T>Start</T>
                    <ArrowRightIcon className="size-3.5" aria-hidden />
                  </Button>
                </form>
              </section>

              <section className="flex flex-col gap-2.5">
                <h4 className="px-0.5 text-xs font-medium text-muted-foreground">
                  <T>Quick-start templates</T>
                </h4>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {starterTemplates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => triggerCreate(tpl.prompt)}
                      className="group flex flex-col items-start gap-1.5 rounded-xl border border-border bg-pac-card p-3.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-xs font-medium text-foreground">{tpl.title}</span>
                        <ArrowRightIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground group-hover:opacity-100"
                        />
                      </div>
                      <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {tpl.summary}
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              {customApps.length > 0 ? (
                <section className="flex items-center justify-between gap-3 rounded-xl border border-border bg-pac-card px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      {gt`${{ count: customApps.length }} custom apps installed`}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {customApps.map((app) => app.title).join(" · ")}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setTab("mine")}>
                    <T>Manage</T>
                  </Button>
                </section>
              ) : null}
            </>
          ) : tab === "mine" ? (
            customApps.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-pac-card px-6 py-10 text-center">
                <span className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60 text-muted-foreground">
                  <HammerIcon className="size-4" aria-hidden />
                </span>
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-medium text-foreground">
                    <T>No custom apps yet</T>
                  </p>
                  <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                    <T>
                      Use /create-app in chat or pick a template to build your first AI-native PAC
                      App.
                    </T>
                  </p>
                </div>
                <Button size="sm" onClick={() => setTab("agent")}>
                  <T>Create with Agent</T>
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {customApps.map((app) => {
                  const hasMcp = Boolean(app.manifest?.mcp);
                  const isRestarting = restartingId === app.id;
                  return (
                    <div
                      key={app.id}
                      className="flex flex-col gap-3 rounded-xl border border-border bg-pac-card p-3.5"
                    >
                      <div className="flex items-start gap-3">
                        <DesktopGlyph kind="app" appId={app.id} icon={app.icon} size={32} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {app.title}
                            </span>
                            <span
                              aria-hidden
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                statusDotClass(app.state),
                              )}
                            />
                            {hasMcp ? (
                              <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                                MCP
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                            {app.id}
                          </p>
                          {app.manifest?.description ? (
                            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                              {app.manifest.description}
                            </p>
                          ) : null}
                          {app.error ? (
                            <p className="mt-1 text-xs text-destructive">{appFailure(app.error)}</p>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                        <Button size="xs" onClick={() => props.onOpenApp(app)}>
                          <ExternalLinkIcon className="size-3" aria-hidden />
                          <T>Open</T>
                        </Button>
                        {props.onIterateWithAgent ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => props.onIterateWithAgent?.(app)}
                          >
                            <MessageSquarePlusIcon className="size-3" aria-hidden />
                            <T>Iterate with Agent</T>
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isRestarting || props.api === null}
                          onClick={() => void restartCustomApp(app)}
                        >
                          {isRestarting ? (
                            <Spinner className="size-3" />
                          ) : (
                            <RotateCwIcon className="size-3" aria-hidden />
                          )}
                          <T>Restart</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={props.api === null}
                          onClick={() => setLogsApp(app)}
                        >
                          <FileTextIcon className="size-3" aria-hidden />
                          <T>Logs</T>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <CreateAppWizard
              api={props.api}
              onCreated={(app) => {
                props.onChanged();
                props.onOpenApp(app);
              }}
            />
          )}
        </div>
      </div>

      <CustomAppLogsDialog api={props.api} app={logsApp} onClose={() => setLogsApp(null)} />
    </div>
  );
}
