import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpCircleIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CloudIcon,
  LayoutGridIcon,
  MonitorSmartphoneIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentProviders } from "~/state/environments";
import { cn } from "~/lib/utils";
import { agentLabel, agentLink } from "./agentTargets.logic";
import { HarnessUpdates } from "./HarnessUpdates";
import { harnessUpdateRows, hasHarnessUpdate, showHarnessUpdate } from "./harnessUpdates.logic";
import { Spinner } from "~/components/ui/spinner";

import { PhoneSettingsLogo, SettingsIdentity } from "./PhoneSettingsRows";
import { usePacCompact } from "../shell/pacPhone";
import { pacPagePath } from "../pages.logic";
import { PacUpdatesDialog } from "../updates/PacUpdatesRail";
import { approvePacAppUpdate, clearPacUpdateRun, runPacUpdates } from "../updates/updateAllRun";
import { pacUpdateStatus, runKinds, type PacAppApproval } from "../updates/updates.logic";
import { systemUpdatePendingText } from "../updates/systemUpdateCopy";
import { usePacUpdates } from "../updates/usePacUpdates";
import { usePacComputer } from "../usePacApi";
import { AppUpdateCard } from "./AppUpdateCard";
import type { PacSettingsPageProps } from "./index";
import { SystemVersionBlock } from "./MyPacSystemVersion";
import { PillButton, SettingsPageBody, StatusText } from "./ui";
import { UpdateGroup, UpdateIcon, UpdateRow } from "./UpdateRows";

export default function SoftwareUpdatesPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const phone = usePacCompact();
  const mobile = window.__pacFormFactor !== undefined;
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const byComputer = useEnvironmentProviders();
  const providers =
    computer?.status === "online" ? byComputer.get(computer.environmentId) : undefined;
  const tools = harnessUpdateRows(providers ?? []);
  const toolUpdates = tools.filter(hasHarnessUpdate);
  const toolCount = toolUpdates.length;
  const showTools = computer !== null && tools.some(showHarnessUpdate);
  const viewTools = (
    <PillButton
      tone="ghost"
      className="min-h-8 px-3 text-xs"
      disabled={computer?.status !== "online"}
      onClick={() => void navigate(agentLink(computer?.environmentId ?? null, "updates"))}
    >
      {toolCount ? gt`Agent tool updates (${{ count: toolCount }})` : gt`View Agent tool updates`}
      <ChevronRightIcon />
    </PillButton>
  );
  const {
    updates,
    computerLabel,
    source,
    phase,
    run,
    liveAppProgress,
    appStatusPending,
    liveDesktopProgress,
    connected,
    catalogAvailable,
    checkingCatalog,
    systemVersionKnown,
    reload,
  } = usePacUpdates();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const status = pacUpdateStatus(
    phase,
    run,
    !!liveDesktopProgress || Object.keys(liveAppProgress).length > 0,
    appStatusPending,
  );
  const running = status === "running";
  const requiredOnly =
    updates.appRequired && runKinds(updates).length === 0 ? updates.appRequired : null;
  const resolve = useMessages();
  const notice =
    status === "pending"
      ? systemUpdatePendingText(resolve)
      : status === "failed"
        ? gt`Update failed`
        : status === "approval"
          ? gt`Approval needed`
          : status === "ready"
            ? gt`Update ready to restart`
            : requiredOnly
              ? gt`Update required`
              : null;
  const cloud = computer !== null && !computer.isLocal;
  const incomplete = cloud && (!connected || !catalogAvailable || !systemVersionKnown);
  const count = updates.count + toolCount;
  const summary = gt`${plural({ count }, { one: part`${{ count }} update available`, other: part`${{ count }} updates available` })}`;
  const toolProviders = tools.map((item) => item.provider);
  const toolNames = toolUpdates.map((row) => agentLabel(row.provider, toolProviders)).join(" · ");
  const items = [
    updates.system && "ACO",
    ...updates.apps.map((app) => app.title),
    updates.pacApp && "PAC App",
  ]
    .filter(Boolean)
    .join(" · ");
  const showSummary = cloud || run !== null || running || showTools || updates.count > 0;
  const checking = running || (checkingCatalog && !notice && !updates.count);
  const tone = checking
    ? "busy"
    : notice || (incomplete && !updates.count && !toolCount)
      ? "warn"
      : count > 0
        ? "update"
        : "ok";
  const updateAll = () =>
    void runPacUpdates({ source, updates, bridge: window.desktopBridge, onChanged: reload });
  const approveApp = (approval: PacAppApproval) =>
    void approvePacAppUpdate({ source, approval, onChanged: reload });

  const appVersion = (
    <UpdateGroup
      id="app-update"
      title={gt`This device`}
      note={
        mobile
          ? gt`To update PAC on this device, use the same channel you installed it from.`
          : window.desktopBridge
            ? gt`PAC App can check for and download updates in the background. Review the version before installing and restarting.`
            : gt`Desktop updates are managed in PAC App on the device where it is installed.`
      }
    >
      <AppUpdateCard updates={updates} compact />
    </UpdateGroup>
  );
  const refresh = cloud && (
    <PillButton tone="ghost" disabled={running || checkingCatalog} onClick={reload}>
      {checkingCatalog ? <Spinner /> : !phone && <RefreshCwIcon />}
      {checkingCatalog ? (
        <T>Checking…</T>
      ) : phone ? (
        gt`Check for updates`
      ) : (
        <T>Check cloud computer for updates</T>
      )}
    </PillButton>
  );
  return (
    <SettingsPageBody title={gt`Software update`} actions={!phone && refresh}>
      {phone && !showSummary && (
        <SettingsIdentity
          picture={<PhoneSettingsLogo />}
          title={gt`PAC App`}
          subtitle={gt`Choose a cloud computer to check for updates.`}
        />
      )}
      {showSummary && (
        <div
          role="status"
          data-phone-update-status={phone ? "" : undefined}
          className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-pac-card border border-foreground/10 bg-card p-5"
        >
          {phone ? (
            <PhoneSettingsLogo />
          ) : (
            <span
              aria-hidden
              className={cn(
                "flex size-12 shrink-0 items-center justify-center rounded-full [&_svg]:size-6",
                tone === "update"
                  ? "bg-pac-action/12 text-pac-action"
                  : tone === "warn"
                    ? "bg-pac-warn/14 text-pac-warn-text"
                    : tone === "ok"
                      ? "bg-pac-ok/12 text-pac-ok"
                      : "bg-foreground/6 text-foreground",
              )}
            >
              {tone === "busy" ? (
                <Spinner />
              ) : tone === "warn" ? (
                <AlertTriangleIcon />
              ) : tone === "update" ? (
                <ArrowUpCircleIcon />
              ) : (
                <CheckCircle2Icon />
              )}
            </span>
          )}
          <div className="flex min-w-[min(100%,12rem)] flex-1 flex-col gap-1 wrap-anywhere">
            <span className="text-lg font-semibold leading-6 text-foreground">
              {running
                ? gt`Updating…`
                : (notice ??
                  (count > 0
                    ? summary
                    : cloud && !connected
                      ? gt`Computer not connected`
                      : checkingCatalog
                        ? gt`Checking…`
                        : incomplete
                          ? gt`No update information available.`
                          : phone
                            ? gt`Up to date`
                            : gt`PAC App, ACO and installed apps are up to date.`))}
            </span>
            <span className="text-pac-sm leading-5 text-muted-foreground empty:hidden">
              {requiredOnly && !running ? (
                gt`This cloud computer requires PAC App ${{ minimum: requiredOnly.minimum }} or later. You’re using ${{ current: requiredOnly.current }}.`
              ) : items && !running ? (
                items
              ) : cloud && !connected ? (
                <T>Reconnect to check ACO and installed apps.</T>
              ) : incomplete || checkingCatalog ? (
                <T>Check ACO and installed apps on the selected computer.</T>
              ) : running || toolCount > 0 ? null : (
                <T>PAC App checks for updates when you return to the app.</T>
              )}
            </span>
          </div>
          {updates.count > 0 || requiredOnly || run !== null || running || appStatusPending ? (
            <PillButton tone="primary" onClick={() => setOpenFor(source.key)}>
              {running || run !== null || appStatusPending ? (
                <T>Show progress</T>
              ) : requiredOnly ? (
                gt`Show details`
              ) : (
                gt`Update (${{ count: updates.count }})`
              )}
            </PillButton>
          ) : null}
          {toolCount > 0 ? (
            <div className="flex basis-full flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-foreground/6 pt-3">
              <div className="min-w-[min(100%,12rem)] flex-1 wrap-anywhere">
                <div className="text-sm font-medium">{toolNames}</div>
                {updates.count > 0 || running ? (
                  <p className="text-pac-sm leading-5 text-muted-foreground">
                    {gt`Update Agent tools separately.`}
                  </p>
                ) : null}
              </div>
              {viewTools}
            </div>
          ) : null}
        </div>
      )}

      {phone && appVersion}

      <UpdateGroup
        title={computerLabel ?? computer?.label ?? gt`Cloud computer`}
        tag={cloud && (computerLabel || computer.label) ? gt`Cloud computer` : null}
        action={computer && !toolCount ? viewTools : null}
      >
        {cloud ? (
          <SystemVersionBlock compact />
        ) : !computer ? (
          <UpdateRow
            icon={
              <UpdateIcon>
                <CloudIcon />
              </UpdateIcon>
            }
            title={"ACO"}
            description={gt`Choose a cloud computer to see its system version and updates.`}
          />
        ) : null}

        {showTools ? (
          <HarnessUpdates
            key={computer.environmentId}
            environmentId={computer.environmentId}
            rows={tools}
            inline
          />
        ) : (
          <UpdateRow
            id="agent-updates"
            icon={
              <UpdateIcon>
                <BotIcon />
              </UpdateIcon>
            }
            title={gt`Agent tools`}
            description={
              !computer
                ? gt`Choose a computer to view its Agent tools.`
                : computer.status !== "online"
                  ? gt`Reconnect to check Agent tool versions.`
                  : !providers
                    ? gt`Checking…`
                    : !tools.length
                      ? gt`No enabled Agents`
                      : tools.some((row) => row.status !== "current")
                        ? gt`Review tool versions and installation status.`
                        : null
            }
            status={
              computer?.status === "online" &&
              providers &&
              tools.length > 0 &&
              tools.every((row) => row.status === "current") ? (
                <StatusText tone="ok">{gt`Up to date`}</StatusText>
              ) : null
            }
          />
        )}

        {cloud ? (
          updates.apps.length > 0 ? (
            updates.apps.map((app) => (
              <UpdateRow
                key={app.id}
                icon={
                  <UpdateIcon>
                    <LayoutGridIcon />
                  </UpdateIcon>
                }
                title={app.title}
                version={`${app.from ?? "?"} → ${app.to}`}
                status={<StatusText tone="warn">{gt`Update available`}</StatusText>}
              />
            ))
          ) : (
            <UpdateRow
              icon={
                <UpdateIcon>
                  <LayoutGridIcon />
                </UpdateIcon>
              }
              title={gt`Apps`}
              description={
                checkingCatalog
                  ? gt`Checking…`
                  : catalogAvailable
                    ? null
                    : gt`No update information available.`
              }
              status={
                !checkingCatalog && catalogAvailable ? (
                  <StatusText tone="ok">{gt`Up to date`}</StatusText>
                ) : null
              }
            />
          )
        ) : null}
      </UpdateGroup>

      {!phone && appVersion}

      {cloud ? (
        <button
          type="button"
          onClick={() => void navigate({ to: pacPagePath("settings", "hardware") })}
          className="flex w-full items-center gap-4 rounded-pac-card border border-foreground/10 bg-card px-5 py-4 text-left outline-none transition-colors hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
        >
          <UpdateIcon>
            <MonitorSmartphoneIcon />
          </UpdateIcon>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-semibold leading-5 text-foreground">
              {gt`Pac on your other devices`}
            </span>
            <span className="text-xs leading-4.5 text-muted-foreground">
              {gt`Each device shows its version and update under Devices and remote control.`}
            </span>
          </span>
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ) : null}

      {phone && refresh && <div data-phone-settings-copy="">{refresh}</div>}
      <PacUpdatesDialog
        open={openFor === source.key}
        onOpenChange={(next) => {
          setOpenFor(next ? source.key : null);
          if (!next) clearPacUpdateRun(source.key);
        }}
        run={run}
        systemPhase={phase}
        connected={connected}
        liveAppProgress={liveAppProgress}
        appStatusPending={appStatusPending}
        catalogUnavailable={cloud && !catalogAvailable}
        checkingCatalog={checkingCatalog}
        liveDesktopProgress={liveDesktopProgress}
        updates={updates}
        computerLabel={computerLabel}
        onUpdateAll={updateAll}
        onApproveApp={approveApp}
      />
    </SettingsPageBody>
  );
}
