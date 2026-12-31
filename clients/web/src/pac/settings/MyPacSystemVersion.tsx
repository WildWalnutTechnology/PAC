import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ArrowUpCircleIcon, CloudIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";

import { isPacApiError } from "../api";
import { refreshAccountDetails } from "../account/useAccountDetails";
import { isPacAppRestarting, usePacAppRestarting } from "../updates/pacAppRestart";
import { appUpdatesBusy, usePacUpdateRun } from "../updates/updateAllRun";
import { readyToRestart } from "../updates/updates.logic";
import {
  systemUpdateConfirmedText,
  systemUpdateFailureText,
  systemUpdateReconnectText,
  systemUpdateTimeoutText,
} from "../updates/systemUpdateCopy";
import { runSystemUpdate, UPDATE_REQUESTED, type SystemUpdatePhase } from "./systemUpdate";
import { RuntimeChannelSwitch } from "./RuntimeChannelSwitch";
import { saveRuntimeChannel, useSystemUpdate } from "./useSystemUpdate";
import { UpdateProgress as UpdateProgressBar } from "../updates/UpdateProgress";
import { releaseLine, systemVersionView, type PacRuntimeRelease } from "./systemVersion.logic";
import {
  InlineError,
  MiniBadge,
  PillButton,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  StatusText,
} from "./ui";
import { UpdateIcon, UpdateRow } from "./UpdateRows";

/** ACO on the selected cloud computer. `compact` draws it as one row of the software update page. */
export function SystemVersionBlock({ compact = false }: { readonly compact?: boolean } = {}) {
  const gt = useGT();
  const locale = useLocale();
  const { api, source, current, phase, releases, channel, healthy, hasDetails, reload, loading } =
    useSystemUpdate();
  const view = systemVersionView(current, releases);
  const appRestarting = usePacAppRestarting();
  const appsBusy = usePacUpdateRun((state) => !!source && appUpdatesBusy(state, source.key));
  const [confirmation, setConfirmation] = useState<{
    key: string;
    target: string | null;
    ready: boolean;
  } | null>(null);

  // The latest release comes with the account details, read once when the App starts; a release
  // rolled out since then would show as older than the running one. Ask again on open and on focus.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches an external store, sets no local state
  useEffect(() => {
    refreshAccountDetails();
    window.addEventListener("focus", refreshAccountDetails);
    return () => window.removeEventListener("focus", refreshAccountDetails);
  }, []);

  const waitingForIdle = phase.kind === "waiting" && readyToRestart(phase);
  const busy = phase.kind === "starting" || (phase.kind === "waiting" && !waitingForIdle);
  const target = waitingForIdle ? phase.target : view.latest;
  const confirming =
    !!confirmation &&
    confirmation.key === source?.key &&
    confirmation.target === target &&
    confirmation.ready === waitingForIdle &&
    !busy &&
    !appRestarting &&
    !appsBusy;

  const update = () => {
    if (
      !confirming ||
      api === null ||
      !source ||
      isPacAppRestarting() ||
      appUpdatesBusy(usePacUpdateRun.getState(), source.key)
    )
      return;
    setConfirmation(null);
    void runSystemUpdate({ source, from: current, target }).then(reload);
  };

  const updateButton = (
    <PillButton
      disabled={api === null || busy || appRestarting || appsBusy}
      onClick={() => source && setConfirmation({ key: source.key, target, ready: waitingForIdle })}
    >
      {busy ? <Spinner size="sm" /> : <ArrowUpCircleIcon />}
      {waitingForIdle ? gt`Restart to apply now` : gt`Update to the latest version`}
    </PillButton>
  );

  const statusText = busy ? (
    <StatusText tone="off">{gt`Updating…`}</StatusText>
  ) : view.status === "up-to-date" &&
    healthy &&
    (phase.kind === "idle" || phase.kind === "done") ? (
    <StatusText tone="ok">{gt`Up to date`}</StatusText>
  ) : view.status === "available" ? (
    <StatusText tone="warn">{gt`Update available`}</StatusText>
  ) : null;

  const confirmDialog = (
    <AlertDialog open={confirming} onOpenChange={(open) => !open && setConfirmation(null)}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Update to ${{ version: target ?? "" }}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              The cloud computer downloads and installs the new version, then restarts the runtime.
              Running sessions stop and the connection drops for a minute or two. Files and projects
              stay as they are.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button disabled={busy || api === null} onClick={() => void update()}>
            {gt`Update now`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );

  if (compact) {
    const available = view.status === "available" && !!view.latest;
    return (
      <UpdateRow
        id="system-version"
        icon={
          <UpdateIcon>
            <CloudIcon />
          </UpdateIcon>
        }
        title={"ACO"}
        version={
          <>
            {current ?? (loading ? gt`Checking…` : gt`Unknown`)}
            {available && current !== view.latest ? ` → ${view.latest}` : null}
          </>
        }
        description={
          waitingForIdle
            ? null
            : available
              ? gt`Installs ${{ version: view.latest ?? "" }} and restarts the runtime. Running sessions stop and the connection drops for a minute or two.`
              : view.latest
                ? null
                : !hasDetails
                  ? gt`Sign in to PAC to see the latest version.`
                  : gt`The account service has not named a latest version.`
        }
        status={statusText}
        action={available || waitingForIdle ? updateButton : null}
      >
        {channel ? (
          <RuntimeChannelSwitch
            key={channel.computerId}
            value={channel.value}
            save={(next) => saveRuntimeChannel(channel.computerId, next)}
          />
        ) : null}
        <UpdateProgress phase={phase} />
        {view.whatsNew.length > 0 ? (
          <details className="group/notes" open={view.status === "available"}>
            <summary className="cursor-pointer text-xs font-medium leading-4.5 text-foreground">
              {view.status === "available"
                ? gt`What's new`
                : gt`What's new in ${{ version: view.whatsNew[0]!.version }}`}
            </summary>
            <div className="mt-2 flex flex-col gap-3">
              {view.whatsNew.map((release) => (
                <ReleaseNotes
                  key={release.version}
                  release={release}
                  locale={locale}
                  showVersion={view.status === "available"}
                />
              ))}
            </div>
          </details>
        ) : null}
        {view.changelog.length > 0 ? (
          <details>
            <summary className="cursor-pointer text-xs font-medium leading-4.5 text-foreground">
              {gt`Changelog`}
              <span className="ml-2 font-normal text-muted-foreground">
                {gt`${plural({ count: view.changelog.length }, { one: part`${{ count: view.changelog.length }} release`, other: part`${{ count: view.changelog.length }} releases` })}`}
              </span>
            </summary>
            <div className="mt-3 flex flex-col gap-4">
              {view.changelog.map((release) => (
                <ReleaseNotes
                  key={release.version}
                  release={release}
                  locale={locale}
                  showVersion
                  current={release.version === current}
                />
              ))}
            </div>
          </details>
        ) : null}
        {confirmDialog}
      </UpdateRow>
    );
  }

  return (
    <SettingsBlock title={gt`System version`} action={statusText}>
      <SettingsLine
        title={gt`Current version`}
        description={gt`System updates install the cloud runtime, server and image components. Manage installed apps in App Center.`}
        control={
          <span className="font-mono text-sm text-foreground">
            {current ?? (loading ? gt`Checking…` : gt`Unknown`)}
          </span>
        }
      />
      <SettingsLine
        title={gt`Latest version`}
        description={
          waitingForIdle
            ? null
            : view.latest && view.status !== "up-to-date"
              ? gt`Installs ${{ version: view.latest ?? "" }} and restarts the runtime. Running sessions stop and the connection drops for a minute or two.`
              : view.status === "up-to-date"
                ? healthy && (phase.kind === "idle" || phase.kind === "done")
                  ? gt`This cloud computer runs the latest version.`
                  : null
                : !hasDetails
                  ? gt`Sign in to PAC to see the latest version.`
                  : gt`The account service has not named a latest version.`
        }
        control={
          <>
            {view.latest ? (
              <span className="font-mono text-sm text-foreground">{view.latest}</span>
            ) : null}
            {view.status === "available" || waitingForIdle ? updateButton : null}
          </>
        }
      />

      {channel ? (
        <RuntimeChannelSwitch
          key={channel.computerId}
          value={channel.value}
          save={(next) => saveRuntimeChannel(channel.computerId, next)}
        />
      ) : null}

      <UpdateProgress phase={phase} />

      {view.whatsNew.length > 0 ? (
        <div
          data-pac-settings-row=""
          className="flex flex-col gap-3 border-b border-foreground/6 py-3.5"
        >
          <span className="text-sm font-medium text-foreground">
            {view.status === "available"
              ? gt`What's new`
              : gt`What's new in ${{ version: view.whatsNew[0]!.version }}`}
          </span>
          {view.whatsNew.map((release) => (
            <ReleaseNotes
              key={release.version}
              release={release}
              locale={locale}
              showVersion={view.status === "available"}
            />
          ))}
        </div>
      ) : null}

      {view.changelog.length > 0 ? (
        <details data-pac-settings-row="" className="group border-b border-foreground/6 py-3">
          <summary className="cursor-pointer text-sm font-medium text-foreground">
            {gt`Changelog`}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {gt`${plural({ count: view.changelog.length }, { one: part`${{ count: view.changelog.length }} release`, other: part`${{ count: view.changelog.length }} releases` })}`}
            </span>
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            {view.changelog.map((release) => (
              <ReleaseNotes
                key={release.version}
                release={release}
                locale={locale}
                showVersion
                current={release.version === current}
              />
            ))}
          </div>
        </details>
      ) : null}

      {confirmDialog}
    </SettingsBlock>
  );
}

function UpdateProgress(props: { readonly phase: SystemUpdatePhase }) {
  const gt = useGT();
  const resolve = useMessages();
  const { phase } = props;
  if (phase.kind === "idle") return null;
  if (phase.kind === "failed") {
    return isPacApiError(phase.error) && phase.error.code === "not_managed" ? (
      <SettingsNote boxed>
        <T>This computer's runtime is not installed by PAC, so it cannot be updated from here.</T>
      </SettingsNote>
    ) : (
      <InlineError error={phase.error} />
    );
  }
  if (phase.kind === "done") {
    return (
      <SettingsNote boxed>
        {phase.version
          ? gt`Updated to ${{ version: phase.version }}. The runtime has restarted.`
          : gt`Update finished. The runtime has restarted.`}
      </SettingsNote>
    );
  }
  if (phase.kind === "notInstalled") {
    return (
      <SettingsNote boxed>
        {systemUpdateFailureText(phase.error, phase.target, resolve)}
      </SettingsNote>
    );
  }
  if (phase.kind === "timeout") {
    return <SettingsNote boxed>{systemUpdateTimeoutText(resolve)}</SettingsNote>;
  }
  const progress = phase.kind === "waiting" ? phase.progress : UPDATE_REQUESTED;
  const ready = phase.kind === "waiting" && readyToRestart(phase);
  return (
    <div className="flex items-start gap-3 rounded-pac-card border border-foreground/8 px-4 py-3">
      {ready ? null : <Spinner size="sm" className="mt-0.5 shrink-0" />}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">
          {ready && phase.target
            ? gt`${{ version: phase.target }} is ready to restart`
            : phase.kind === "waiting" && phase.target
              ? gt`Updating to ${{ version: phase.target }}…`
              : gt`Updating…`}
        </span>
        <span role="status" className="text-sm leading-5.5 text-muted-foreground">
          {phase.kind === "waiting" && phase.reconnecting
            ? phase.confirmed
              ? systemUpdateConfirmedText(resolve)
              : systemUpdateReconnectText(resolve)
            : ready
              ? gt`Downloaded and installed on the cloud computer. It restarts automatically once idle, or click Restart to apply now.`
              : phase.kind === "waiting" && phase.scheduled
                ? gt`The ACO Update Service starts the update within about 5 minutes. This page refreshes when it finishes.`
                : gt`Downloading and installing. The connection drops while the runtime restarts; this page refreshes when it is back.`}
        </span>
        {phase.kind === "waiting" && phase.confirmed ? null : (
          <UpdateProgressBar progress={progress} className="mt-2" />
        )}
      </div>
    </div>
  );
}

function ReleaseNotes(props: {
  readonly release: PacRuntimeRelease;
  readonly locale: string;
  readonly showVersion: boolean;
  readonly current?: boolean;
}) {
  const gt = useGT();
  const { release } = props;
  return (
    <div className="flex flex-col gap-1.5">
      {props.showVersion ? (
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-medium text-foreground">{release.version}</span>
          {release.date ? (
            <span className="text-xs text-muted-foreground">{release.date}</span>
          ) : null}
          {props.current ? <MiniBadge tone="ok">{gt`Current`}</MiniBadge> : null}
        </div>
      ) : null}
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm leading-5.5 text-muted-foreground">
        {release.highlights.map((line) => (
          <li key={line.en}>{releaseLine(line, props.locale)}</li>
        ))}
      </ul>
    </div>
  );
}
