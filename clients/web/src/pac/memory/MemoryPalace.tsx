import {
  MEMORY,
  MEMORY_API,
  type MemoryProfile,
  type MemoryScope,
  type MemorySettings,
  type MemoryStatusDetail,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { BrainIcon, PlusIcon, RefreshCwIcon, Settings2Icon, Trash2Icon } from "lucide-react";
import { readThreadShells } from "~/state/entities";
import { MemoryDocuments } from "./MemoryDocuments";
import { useEffect, useState, useEffectEvent, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { BotMemoryPrivacy, NativeMemorySection } from "../bots/NativeMemorySection";
import { usePacComputer, usePacApi, usePacResource } from "../usePacApi";
import { usePacCompact } from "../shell/pacPhone";
import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import { MemoryBalance, useMemoryBalance } from "./MemoryBalance";
import { allowsDreaming, MemoryChangeDialog, MemorySettingsDialog } from "./MemoryControls";
import { MemoryProfilePanel } from "./MemoryProfilePanel";
import { MemorySelect, MemoryTimeline } from "./MemoryTimeline";
import { canWrite, type MemoryOperation } from "./memoryPalace.logic";
import { useOpenMemoryView } from "./useMemoryNav";

const local = { persist: false, reportRefreshErrors: true, timeoutMs: 90_000 } as const;

export function MemoryPalace({
  documents = false,
  instructions,
  initialBotId,
  startInSettings = false,
  timelineOnly = false,
  graphOnly = false,
}: {
  documents?: boolean;
  instructions?: ReactNode;
  initialBotId?: string;
  startInSettings?: boolean;
  timelineOnly?: boolean;
  graphOnly?: boolean;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const api = usePacApi();
  const status = usePacResource<MemoryStatusDetail>(MEMORY.status, local);
  const settings = usePacResource<MemorySettings>(MEMORY_API.settings, local);
  const scopes = usePacResource<{ scopes: MemoryScope[] }>(MEMORY_API.scopes, local);
  const balance = useMemoryBalance();
  const { computer } = usePacComputer();
  const [recent] = useState(() =>
    documents && !initialBotId && !compact && !startInSettings && !timelineOnly
      ? readThreadShells()
          .filter((t) => t.environmentId === computer?.environmentId)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.projectId
      : undefined,
  );
  const [selected, select] = useState<string | null>(initialBotId || recent ? null : "user");
  const [revision, refresh] = useState(0);
  const [preferences, setPreferences] = useState(startInSettings);
  const [operation, setOperation] = useState<{ target: MemoryScope; request: MemoryOperation }>();
  const [notice, setNotice] = useState("");
  const open = useOpenMemoryView();
  const denied = scopes.error?.status === 401 || scopes.error?.status === 403;
  const allScopes = denied ? [] : (scopes.data?.scopes ?? []);
  const choices = PAC_SPACE_COLLABORATION_ENABLED
    ? allScopes
    : allScopes.filter((item) => item.kind !== "space");
  const scope =
    selected === null
      ? recent
        ? (choices.find(
            (item) => item.kind === "project" && item.projectId === recent && !item.deleted,
          ) ?? choices.find((item) => item.id === "user"))
        : choices.find((item) => item.kind === "bot" && item.botId === initialBotId)
      : choices.find((item) => item.id === selected);
  const displayName = (item: MemoryScope) => {
    const name =
      item.kind === "user"
        ? gt`Personal`
        : item.kind === "bot"
          ? gt`Bot · ${{ name: item.label }}`
          : item.kind === "space"
            ? gt`Space · ${{ name: item.label }}`
            : item.kind === "group"
              ? gt`Group · ${{ name: item.label }}`
              : gt`Project · ${{ name: item.label }}`;
    return item.deleted ? gt`${{ name }} (removed)` : name;
  };
  const enabled = settings.data?.enabled === true;
  const online =
    !!api &&
    enabled &&
    status.data?.available === true &&
    balance.data?.state === "active" &&
    !balance.error;
  const failures = status.data?.failedDigests ?? 0;
  const nativeMemory =
    api && !scopes.error && scope?.kind === "bot" && scope.botId && canWrite(scope) ? (
      <div className="space-y-4">
        <BotMemoryPrivacy />
        <NativeMemorySection key={scope.botId} botId={scope.botId} revision={revision} />
      </div>
    ) : null;
  const unavailable = !!(
    scopes.error ||
    settings.error ||
    status.error ||
    status.data?.available === false ||
    !api
  );
  const settingsNotice =
    settings.data && !enabled
      ? scope?.kind === "bot"
        ? gt`Saving and recall are paused. You can still search past memories.`
        : gt`Memory is paused. Agents neither recall nor record anything.`
      : failures > 0
        ? gt`Conversations to retry · ${{ count: failures }}`
        : !unavailable && (balance.error || (balance.data && balance.data.state !== "active"))
          ? gt`API credit is unavailable. You can still browse and delete memories.`
          : null;
  const reload = () => {
    status.reload();
    settings.reload();
    scopes.reload();
    balance.reload();
    refresh((value) => value + 1);
  };
  const pollDream = useEffectEvent(() => {
    if (!status.refreshing) status.reload();
  });
  const dreaming = status.data?.dream?.running;
  useEffect(() => {
    if (!dreaming) return;
    const timer = setInterval(() => pollDream(), 5000);
    return () => clearInterval(timer);
  }, [dreaming]);
  const change = (action: MemoryOperation) => {
    setPreferences(false);
    setNotice("");
    if (scope) setOperation({ target: scope, request: action });
  };
  const closeSettings = () => {
    setPreferences(false);
    if (startInSettings) {
      open("library", { replace: compact });
    }
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col @container/library">
      {documents ? (
        <MemoryDocuments
          choices={choices}
          scope={scope}
          select={(id) => {
            select(id);
            setNotice("");
          }}
          online={online}
          settingsNotice={settingsNotice}
          nativeMemory={nativeMemory}
          revision={revision + (scope?.kind === "user" ? (status.data?.dream?.last?.at ?? 0) : 0)}
          notice={notice}
          dream={
            scope?.kind === "user" &&
            settings.data?.dream !== undefined &&
            status.data?.dream &&
            !settings.error &&
            !status.error
              ? {
                  ...status.data.dream,
                  refresh: status.reload,
                  enabled: settings.data.dream && allowsDreaming(settings.data),
                }
              : undefined
          }
          unavailable={unavailable || (!!scopes.data && !scope)}
          settings={() => ((open("library/settings")))}
          reload={reload}
          change={change}
          timelineOnly={timelineOnly}
          graphOnly={graphOnly}
          instructions={instructions}
        />
      ) : (
        <>
          <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-3 @[640px]/library:px-6">
            <BrainIcon className="size-5 shrink-0 text-pac-chart-blue" />
            <h1 className="min-w-0 flex-1 truncate text-base font-semibold @[640px]/library:text-lg">
              <T>Memory library</T>
            </h1>
            <div className="hidden @[720px]/library:block">
              <MemoryBalance resource={balance} compact />
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                setNotice("");
                reload();
              }}
              aria-label={gt`Refresh memories`}
            >
              <RefreshCwIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={gt`Memory settings`}
              disabled={!scope && !!scopes.data}
              onClick={() => setPreferences(true)}
            >
              <Settings2Icon />
            </Button>
            <Button
              onClick={() => change({ action: "note" })}
              disabled={!scope || !canWrite(scope) || !online}
              aria-label={gt`Add memory`}
            >
              <PlusIcon />
              <span className="hidden @[460px]/library:inline">
                <T>Add memory</T>
              </span>
            </Button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-both">
            <div className="mx-auto max-w-[940px] space-y-5 p-4 pb-10 @[640px]/library:p-6 @[840px]/library:p-8">
              {unavailable ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 text-sm text-pac-warn"
                >
                  {scope?.kind === "bot" ? (
                    <T>Past memories are unavailable. Check your connection.</T>
                  ) : (
                    <T>EverOS is unavailable. Check the connection to this computer.</T>
                  )}
                  <Button variant="outline" size="sm" onClick={reload}>
                    <T>Retry</T>
                  </Button>
                </div>
              ) : settingsNotice ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 p-3 text-pac-sm">
                  <span>{settingsNotice}</span>
                  <Button variant="outline" size="sm" onClick={() => setPreferences(true)}>
                    <T>Memory settings</T>
                  </Button>
                </div>
              ) : null}
              {notice && (
                <p role="status" className="text-pac-sm text-muted-foreground">
                  {notice}
                </p>
              )}
              {scope ? (
                <div key={scope.id} className="space-y-5">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-36 flex-1 @[540px]/library:max-w-80">
                      <MemorySelect
                        name={gt`Memory scope`}
                        value={scope.id}
                        items={choices.map((item) => ({
                          value: item.id,
                          label: displayName(item),
                        }))}
                        select={(value) => {
                          setNotice("");
                          select(value);
                        }}
                      />
                    </div>
                    <span className="hidden items-center gap-2 text-xs text-muted-foreground @[460px]/library:inline-flex">
                      <span
                        className={cn(
                          "size-2 rounded-full",
                          online ? "bg-pac-ok" : "bg-muted-foreground/60",
                        )}
                      />
                      {scope.kind === "bot" ? gt`Past conversations` : "EverOS"}
                    </span>
                    {scope.role !== "viewer" && (
                      <div className="ml-auto">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => change({ action: "clear" })}
                        >
                          <Trash2Icon />
                          <T>Clear scope</T>
                        </Button>
                      </div>
                    )}
                  </div>
                  {scope.deleted || scope.role === "viewer" ? (
                    <p className="text-pac-sm text-muted-foreground">
                      {scope.deleted
                        ? gt`The source was removed. You can still review and clear these memories.`
                        : gt`You have read-only access to this scope.`}
                    </p>
                  ) : null}
                  {nativeMemory}
                  <ProfileRead
                    key={revision}
                    scope={scope}
                    change={change}
                    collapsed={timelineOnly}
                    retry={reload}
                  />
                  <MemoryTimeline
                    scope={scope}
                    online={online}
                    change={change}
                    revision={revision}
                  />
                </div>
              ) : scopes.data && !scopes.error ? (
                <div role="alert" className="flex items-center justify-between gap-3 text-sm">
                  <T>Could not load memories.</T>
                  <Button variant="outline" size="sm" onClick={reload}>
                    <T>Retry</T>
                  </Button>
                </div>
              ) : !scopes.error ? (
                <p className="text-sm text-muted-foreground">
                  <T>Loading memories…</T>
                </p>
              ) : null}
            </div>
          </div>
        </>
      )}
      {preferences && (
        <MemorySettingsDialog
          canClearAll={
            !scopes.error &&
            allScopes.length > 0 &&
            choices.length === allScopes.length &&
            choices.every((item) => item.role !== "viewer")
          }
          settings={settings}
          status={status}
          balance={balance}
          online={online}
          close={closeSettings}
          change={change}
          refresh={reload}
        />
      )}
      {operation && scope?.id === operation.target.id && (
        <MemoryChangeDialog
          operation={operation.request}
          scope={operation.target.id}
          name={
            operation.target.kind === "bot" ? operation.target.label : displayName(operation.target)
          }
          privateBot={operation.target.kind === "bot"}
          onClose={() => setOperation(undefined)}
          onConflict={() => {
            setOperation(undefined);
            reload();
          }}
          onDone={() => {
            setNotice(
              operation.request.action === "reflect"
                ? gt`Reflection requested.`
                : gt`Memories updated.`,
            );
            setOperation(undefined);
            if (operation.request.action === "all") select(initialBotId ? null : "user");
            reload();
          }}
        />
      )}
    </div>
  );
}

function ProfileRead({
  scope,
  change,
  collapsed,
  retry,
}: {
  scope: MemoryScope;
  change: (operation: MemoryOperation) => void;
  collapsed: boolean;
  retry: () => void;
}) {
  const api = usePacApi();
  const [profile, setProfile] = useState<MemoryProfile | null>();
  const [error, setError] = useState(false);
  const id = scope.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Discard the private profile with this scope and cancel stale requests.
  useEffect(() => {
    if (!api) return;
    const abort = new AbortController();
    void api
      .get<{ profile: MemoryProfile | null }>(MEMORY_API.profile, {
        query: { scope: id },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(90_000)]),
      })
      .then(
        (value) => {
          if (!abort.signal.aborted) setProfile(value.profile);
        },
        () => {
          if (!abort.signal.aborted) setError(true);
        },
      );
    return () => abort.abort();
  }, [api, id]);
  if (error)
    return (
      <div role="alert" className="flex items-center justify-between gap-3 text-sm">
        <T>Could not load the profile.</T>
        <Button variant="outline" size="sm" onClick={retry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  if (profile === undefined)
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading profile…</T>
      </p>
    );
  return (
    <MemoryProfilePanel scope={scope} profile={profile} collapsed={collapsed} change={change} />
  );
}
