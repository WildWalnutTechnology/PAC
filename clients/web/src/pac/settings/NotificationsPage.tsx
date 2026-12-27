import {
  NOTIFICATIONS,
  PAC_EMAIL_EVENTS,
  PAC_NOTIFICATION_EVENTS,
  inQuietHours,
  type PacNotificationEvent,
  type PacNotificationPrefs,
  type PacNotificationPrefsInfo,
} from "@t3tools/pac-contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  GaugeIcon,
  LockIcon,
  ShieldCheckIcon,
  WifiOffIcon,
} from "lucide-react";
import { usePacCompact } from "../shell/pacPhone";
import { SettingsTile } from "./PhoneSettingsRows";
import { type ReactNode, useEffect, useId, useState } from "react";

import { Checkbox } from "~/components/ui/checkbox";
import { Switch } from "~/components/ui/switch";
import { useNowMinute } from "~/hooks/useNowMinute";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "~/threadNotifications";

import { pacBridge } from "../account/pacAccountStore";
import { useAccountDetails } from "../account/useAccountDetails";
import { pacCache } from "../cache/pacCache";
import type { PacComputer } from "../workspace/computers.logic";
import { usePacApi, usePacComputer, usePacResource, type PacResource } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { notificationPrefsKey } from "./notificationPrefs";
import {
  InlineError,
  PacSelect,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
  StatusDot,
} from "./ui";

const HALF_HOURS = Array.from({ length: 48 }, (_, index) => index * 30);
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** 通知: per-event system and mail switches and quiet hours, kept on the computer's runtime. */
export default function NotificationsPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const api = usePacApi();
  const saved = usePacResource<PacNotificationPrefsInfo>(NOTIFICATIONS.preferences, {
    reportRefreshErrors: true,
  });
  const { details } = useAccountDetails();
  const emailBlocked =
    pacBridge() === null
      ? gt`Open PAC App to manage email alerts for your PAC account.`
      : details !== null && !details.email.available
        ? (details.email.reason ?? gt`Mail is not set up.`)
        : saved.data && !saved.data.canSendEmail
          ? gt`This computer cannot reach PAC to send email.`
          : null;
  return (
    <SettingsPageBody title={gt({ context: "PAC settings section" })`Notifications`}>
      <ComputerNotifications
        key={computer?.environmentId}
        computer={computer}
        saved={saved}
        emailBlocked={emailBlocked}
        emailAvailable={details?.email.available === true}
        onSave={
          api && computer
            ? async (next) => {
                const key = notificationPrefsKey(computer.environmentId);
                const before = pacCache.read(key);
                const stored = await api.put<PacNotificationPrefsInfo>(
                  NOTIFICATIONS.preferences,
                  next,
                );
                // Switching can cancel the reload. Do not revive a cleared cache after sign-out.
                if (before && pacCache.read(key) === before) pacCache.write(key, stored);
                return stored;
              }
            : null
        }
      />
    </SettingsPageBody>
  );
}

function notificationPermission() {
  return typeof Notification !== "undefined" &&
    (window.isSecureContext || window.__pacFormFactor !== undefined)
    ? Notification.permission
    : "unsupported";
}

function useDeviceNotifications() {
  const gt = useGT();
  const mode = useClientSettings((settings) => settings.notificationMode);
  const [permission, setPermission] = useState(notificationPermission);
  const [requesting, setRequesting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the user can revoke permission in the browser or OS while this page is open.
  useEffect(() => {
    const refresh = () => setPermission(notificationPermission());
    window.addEventListener("focus", refresh);
    window.addEventListener("pac:notification-permission", refresh);
    document.addEventListener("visibilitychange", refresh);
    let active = true;
    let status: PermissionStatus | undefined;
    void navigator.permissions?.query?.({ name: "notifications" }).then(
      (result) => {
        if (!active) return;
        status = result;
        status.addEventListener("change", refresh);
      },
      () => undefined,
    );
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pac:notification-permission", refresh);
      document.removeEventListener("visibilitychange", refresh);
      status?.removeEventListener("change", refresh);
    };
  }, []);

  const change = async (next: typeof mode) => {
    if (requesting) return;
    setMessage(null);
    if (hasNotificationSound(next)) unlockNotificationAudio();
    if (hasDesktopNotifications(next)) {
      const current = notificationPermission();
      setPermission(current);
      if (current === "unsupported" || current === "denied") return;
      if (current === "default") {
        setRequesting(true);
        let result: NotificationPermission | undefined;
        try {
          result = await Notification.requestPermission();
          setPermission(result);
          if (result === "default")
            setMessage(gt`Permission request dismissed. You can try again.`);
        } catch {
          setMessage(
            gt`Could not request permission. Check your notification settings and try again.`,
          );
        }
        setRequesting(false);
        if (result !== "granted") return;
      }
    }
    await updateClientSettings({ notificationMode: next });
  };
  return { mode, permission, requesting, message, change };
}

interface DeliveryStatus {
  readonly tone: "warn" | "ok" | "off";
  readonly title: string;
  readonly description: string;
  readonly label?: string;
  readonly action?: ReactNode;
}

function useDeliveryStatus(
  device: ReturnType<typeof useDeviceNotifications>,
  prefs: PacNotificationPrefs | null,
) {
  const gt = useGT();
  const minute = useNowMinute();
  const { mode, permission } = device;
  const sound = hasNotificationSound(mode);
  const openSettings = pacBridge()?.openNotificationSettings;
  const enable = (
    <PillButton
      disabled={device.requesting}
      onClick={() => void device.change(sound ? "notifications-and-sound" : "notifications")}
    >
      {device.requesting ? gt`Requesting access…` : gt`Enable on this device`}
    </PillButton>
  );
  const quiet: DeliveryStatus | null =
    prefs && inQuietHours(prefs, new Date(`${minute}:00Z`))
      ? {
          tone: "warn",
          label: gt`Do not disturb`,
          title: gt`Do not disturb until ${{ end: clock(prefs.quietHours.end) }} (${{ zone: prefs.timeZone }})`,
          description: gt`System alerts, sounds and email are paused. Enabled approval and subscription alerts are exempt.`,
          action: (
            <PillButton onClick={() => document.getElementById("quiet-hours")?.focus()}>
              <T>Edit quiet hours</T>
            </PillButton>
          ),
        }
      : null;

  // A saved mode cannot override the OS. Keep event preferences editable while delivery is blocked.
  const deviceStatus = (): DeliveryStatus => {
    if (permission === "unsupported") {
      return {
        tone: "warn",
        label: gt`Unavailable`,
        title: gt`System notifications are unavailable here`,
        description: gt`Use PAC App or a supported browser over HTTPS. Sound only is still available.`,
      };
    }
    if (permission === "denied") {
      return {
        tone: "warn",
        label: gt`Blocked`,
        title: gt`System notifications are blocked on this device`,
        description: gt`Allow notifications for PAC App or this site in your system or browser settings.`,
        action: openSettings && (
          <PillButton onClick={() => void openSettings()}>{gt`Open settings`}</PillButton>
        ),
      };
    }
    if (permission === "default") {
      return {
        tone: "warn",
        label: gt`Permission required`,
        title: gt`Allow system notifications on this device`,
        description: gt`Allow notifications to receive alerts while PAC App is in the background.`,
        action: enable,
      };
    }
    if (!hasDesktopNotifications(mode)) {
      return {
        tone: "off",
        label: gt`Off`,
        title: sound
          ? gt`Sound only on this device`
          : gt`System notifications are off on this device`,
        description: gt`Turn on system notifications to see alerts while PAC App is in the background.`,
        action: enable,
      };
    }
    if (prefs && !PAC_NOTIFICATION_EVENTS.some((event) => prefs.events[event].system)) {
      return {
        tone: "off",
        title: gt`No system events selected`,
        description: gt`Check an event below to receive alerts for it.`,
      };
    }
    return (
      quiet ?? {
        tone: "ok",
        title: gt`System notifications are on for this device`,
        description: gt`Selected session alerts appear while PAC App is open in the background. Your system may silence them.`,
      }
    );
  };
  const local = deviceStatus();
  // Quiet hours still affect email and sounds when system notifications are disabled.
  return { local, quietReminder: local === quiet ? null : quiet };
}

function DeliveryTitle({ status }: { readonly status: DeliveryStatus }) {
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-2 text-pac-sm font-medium ${status.tone === "warn" ? "text-pac-warn-text" : "text-foreground"}`}
    >
      <StatusDot tone={status.tone} />
      {status.title}
    </span>
  );
}

export function ComputerNotifications({
  computer,
  saved,
  emailBlocked,
  emailAvailable,
  onSave,
}: {
  readonly computer: PacComputer | null;
  readonly saved: Pick<
    PacResource<PacNotificationPrefsInfo>,
    "data" | "error" | "loading" | "reload"
  >;
  readonly emailBlocked: string | null;
  readonly emailAvailable: boolean;
  readonly onSave: ((prefs: PacNotificationPrefs) => Promise<PacNotificationPrefsInfo>) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const device = useDeviceNotifications();
  const inApp = useClientSettings((settings) => settings.inAppNotificationsEnabled);
  const [draft, setDraft] = useState<PacNotificationPrefs | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [committed, setCommitted] = useState<{
    base: PacNotificationPrefsInfo | undefined;
    value: PacNotificationPrefsInfo;
  } | null>(null);
  const prefs =
    draft ?? (committed && committed.base === saved.data ? committed.value : saved.data) ?? null;
  const locked = onSave === null || !prefs || draft !== null || saved.loading || !!saved.error;

  const rows: Record<PacNotificationEvent, { title: string; description: string }> = {
    "task-finished": {
      title: gt`Task finished`,
      description: gt`An Agent or a bot finished a task.`,
    },
    approval: {
      title: gt`Waiting for approval`,
      description: gt`An Agent needs you to confirm an action or answer a question.`,
    },
    "task-failed": { title: gt`Task failed`, description: gt`A task failed or stopped.` },
    "usage-limit": {
      title: gt`Usage limit reached`,
      description: gt`An Agent account reached its usage limit.`,
    },
    "computer-offline": {
      title: gt`Computer offline`,
      description: gt`A computer has been unreachable for more than 5 minutes.`,
    },
  };

  const emailReason = (event: PacNotificationEvent) =>
    emailBlocked ??
    (PAC_EMAIL_EVENTS.includes(event)
      ? null
      : event === "computer-offline"
        ? gt`A computer that is offline cannot send mail.`
        : gt`Only as a system notification.`);

  const save = async (next: PacNotificationPrefs) => {
    if (onSave === null || locked) return;
    setDraft(next);
    setError(null);
    try {
      const stored = await onSave({
        events: next.events,
        quietHours: next.quietHours,
        timeZone: next.timeZone,
      });
      // Keep the committed value visible until the shared, per-computer cache refreshes.
      setCommitted({ base: saved.data, value: stored });
      setDraft(null);
      saved.reload();
    } catch (cause) {
      setDraft(null);
      setError(cause);
    }
  };
  const setEvent = (event: PacNotificationEvent, channel: "system" | "email", on: boolean) => {
    if (prefs === null) return;
    void save({
      ...prefs,
      events: { ...prefs.events, [event]: { ...prefs.events[event], [channel]: on } },
    });
  };
  const setQuiet = (patch: Partial<PacNotificationPrefs["quietHours"]>) => {
    if (prefs === null) return;
    void save({
      ...prefs,
      timeZone:
        patch.enabled === true ? Intl.DateTimeFormat().resolvedOptions().timeZone : prefs.timeZone,
      quietHours: { ...prefs.quietHours, ...patch },
    });
  };
  const timeOptions = HALF_HOURS.map((minute) => ({ value: String(minute), label: clock(minute) }));
  const phone = usePacCompact();
  const [channel, setChannel] = useState<"system" | "email">("system");
  const statusId = useId();
  const preferenceLabel = draft ? gt`Saving…` : gt`Saved preferences`;
  const { local, quietReminder } = useDeliveryStatus(device, prefs);
  const systemStatus = local.label;
  const statusLabel = systemStatus && (
    <span
      id={statusId}
      className={`block wrap-anywhere text-xs leading-4.5 ${local.tone === "warn" ? "text-pac-warn-text" : "text-muted-foreground"}`}
    >
      {systemStatus}
    </span>
  );

  return (
    <>
      <SettingsBlock title={gt`On this device`}>
        <SettingsLine
          id="thread-notifications"
          className="@max-md:[&_[data-pac-settings-copy]]:basis-full"
          title={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {gt`Thread notifications`}
              <DeliveryTitle status={local} />
            </div>
          }
          description={
            <>
              {local.description}
              {device.permission === "default" && device.message && (
                <InlineError error={device.message} />
              )}
            </>
          }
          control={
            <div className="flex max-w-full flex-wrap items-center gap-2 @md:flex-col @md:items-end">
              <PacSelect
                label={gt`Thread notifications`}
                disabled={device.requesting}
                value={device.mode}
                options={(Object.keys(NOTIFICATION_MODE_LABELS) as Array<typeof device.mode>).map(
                  (mode) => ({
                    value: mode,
                    label: m(NOTIFICATION_MODE_LABELS[mode]),
                  }),
                )}
                onChange={(mode) => void device.change(mode)}
              />
              {local.action}
            </div>
          }
        />
        <SettingsLine
          id="in-app-notifications"
          title={gt`Inside the App`}
          description={gt`Show a banner for other sessions while using PAC App, even during quiet hours.`}
          control={
            <Switch
              size="pac"
              checked={inApp}
              onCheckedChange={(checked) =>
                void updateClientSettings({ inAppNotificationsEnabled: checked })
              }
              aria-label={gt`Inside the App`}
            />
          }
        />
      </SettingsBlock>
      <SettingsBlock
        id="notification-events"
        title={
          phone && computer
            ? computer.label + " · " + gt`Event notifications`
            : gt`Event notifications`
        }
        action={phone ? null : <ScopeTag scope="computer" computer={computer} />}
      >
        {quietReminder && (
          <SettingsLine
            title={<DeliveryTitle status={quietReminder} />}
            description={quietReminder.description}
            control={quietReminder.action}
          />
        )}
        {prefs && (!phone || channel === "system") && (
          <SettingsNote>{gt`Sounds follow the system notification choices. Email and in-app banners are separate.`}</SettingsNote>
        )}
        {onSave === null && (
          <SettingsNote>
            <T>Reconnect this computer to change events and quiet hours.</T>
          </SettingsNote>
        )}
        {draft !== null && (
          <span role="status" className="sr-only">
            <T>Saving…</T>
          </span>
        )}
        {saved.loading && !prefs ? (
          <SettingsNote>
            <T>Loading event preferences…</T>
          </SettingsNote>
        ) : null}
        {emailBlocked && prefs && (!phone || channel === "email") ? (
          <SettingsNote>{emailBlocked}</SettingsNote>
        ) : null}
        {prefs && phone && (
          <>
            <SettingsLine
              title={gt`Notification delivery`}
              description={
                <>
                  {preferenceLabel}
                  {channel === "system" && statusLabel}
                </>
              }
              control={
                <PacSelect
                  label={gt`Notification delivery`}
                  value={channel}
                  options={[
                    { value: "system", label: gt`System notification` },
                    { value: "email", label: gt`Email` },
                  ]}
                  onChange={setChannel}
                />
              }
            />
            {PAC_NOTIFICATION_EVENTS.map((event) => {
              const reason = channel === "email" ? emailReason(event) : null;
              const tiles = {
                "task-finished": <SettingsTile icon={CheckIcon} tone="green" />,
                approval: <SettingsTile icon={ShieldCheckIcon} tone="orange" />,
                "task-failed": <SettingsTile icon={CircleAlertIcon} tone="red" />,
                "usage-limit": <SettingsTile icon={GaugeIcon} tone="violet" />,
                "computer-offline": <SettingsTile icon={WifiOffIcon} tone="teal" />,
              };
              return (
                <SettingsLine
                  key={event}
                  leading={tiles[event]}
                  title={rows[event].title}
                  description={reason && !emailBlocked ? reason : undefined}
                  control={
                    <Switch
                      size="pac"
                      aria-describedby={channel === "system" && systemStatus ? statusId : undefined}
                      aria-label={
                        channel === "system"
                          ? gt`${{ event: rows[event].title }}: system notification`
                          : gt`${{ event: rows[event].title }}: email`
                      }
                      disabled={locked || reason !== null}
                      checked={prefs.events[event][channel]}
                      onCheckedChange={(on) => setEvent(event, channel, on)}
                    />
                  }
                />
              );
            })}
            <SettingsLine
              leading={<SettingsTile icon={LockIcon} tone="gray" />}
              title={gt`Subscription ending`}
              description={gt`7 days and 1 day before it ends. Its data is removed then, so this cannot be turned off.`}
              control={
                <Switch
                  size="pac"
                  aria-label={gt`Subscription ending`}
                  checked={channel === "system" || emailAvailable}
                  disabled
                />
              }
            />
          </>
        )}
        {prefs && !phone && (
          <table className="w-full table-fixed border-collapse text-left">
            <thead className="border-b border-foreground/10 text-xs leading-4 text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 font-medium">
                  {preferenceLabel}
                </th>
                <th scope="col" className="w-20 px-1 py-2 text-center font-medium @sm:w-28">
                  <T>System notification</T>
                  {statusLabel}
                </th>
                <th scope="col" className="w-14 px-1 py-2 text-center font-medium @sm:w-20">
                  <T>Email</T>
                  {emailBlocked && (
                    <span className="block wrap-anywhere text-xs leading-4.5 text-pac-warn-text">{gt`Unavailable`}</span>
                  )}
                </th>
              </tr>
            </thead>
            <tbody>
              {PAC_NOTIFICATION_EVENTS.map((event) => {
                const reason = emailReason(event);
                return (
                  <NotificationRow
                    key={event}
                    title={rows[event].title}
                    description={
                      reason !== null && emailBlocked === null
                        ? `${rows[event].description} ${reason}`
                        : rows[event].description
                    }
                    system={
                      <Checkbox
                        aria-label={gt`${{ event: rows[event].title }}: system notification`}
                        aria-describedby={systemStatus ? statusId : undefined}
                        disabled={locked}
                        checked={prefs.events[event].system}
                        onCheckedChange={(on) => setEvent(event, "system", on === true)}
                      />
                    }
                    email={
                      <Checkbox
                        aria-label={gt`${{ event: rows[event].title }}: email`}
                        disabled={locked || reason !== null}
                        checked={prefs.events[event].email}
                        onCheckedChange={(on) => setEvent(event, "email", on === true)}
                      />
                    }
                  />
                );
              })}
              <NotificationRow
                title={
                  <span className="flex items-center gap-1.5">
                    {gt`Subscription ending`}
                    <LockIcon className="size-3 text-muted-foreground" />
                  </span>
                }
                description={gt`7 days and 1 day before it ends. Its data is removed then, so this cannot be turned off.`}
                system={<Checkbox aria-label={gt`Subscription ending`} checked disabled />}
                email={
                  <Checkbox
                    aria-label={gt`Subscription ending: email`}
                    checked={emailAvailable}
                    disabled
                  />
                }
              />
            </tbody>
          </table>
        )}
        <InlineError error={error ?? saved.error} />
        {saved.error && (
          <PillButton disabled={saved.loading} onClick={saved.reload} className="self-start">
            <T>Retry</T>
          </PillButton>
        )}
      </SettingsBlock>

      <SettingsBlock
        id="quiet-hours"
        title={gt`Do not disturb`}
        action={<ScopeTag scope="computer" computer={computer} />}
      >
        {prefs && (
          <SettingsLine
            title={gt`Quiet hours`}
            description={
              prefs.quietHours.enabled
                ? prefs.quietHours.start === prefs.quietHours.end
                  ? gt`Choose different start and end times. Equal times do not mute alerts.`
                  : gt`Times use ${{ zone: prefs.timeZone }}. Approval requests are exempt.`
                : gt`Pause system alerts, sounds and email except approval requests. Uses this device’s time zone when enabled.`
            }
            control={
              <>
                <PacSelect
                  label={gt`Quiet hours start`}
                  width={96}
                  disabled={locked || !prefs.quietHours.enabled}
                  value={String(prefs.quietHours.start)}
                  options={timeOptions}
                  onChange={(value) => setQuiet({ start: Number(value) })}
                />
                <span className="text-xs text-muted-foreground">
                  <T>to</T>
                </span>
                <PacSelect
                  label={gt`Quiet hours end`}
                  width={96}
                  disabled={locked || !prefs.quietHours.enabled}
                  value={String(prefs.quietHours.end)}
                  options={timeOptions}
                  onChange={(value) => setQuiet({ end: Number(value) })}
                />
                <Switch
                  size="pac"
                  aria-label={gt`Quiet hours`}
                  disabled={locked}
                  checked={prefs.quietHours.enabled}
                  onCheckedChange={(enabled) => setQuiet({ enabled })}
                />
              </>
            }
          />
        )}
      </SettingsBlock>
    </>
  );
}

function NotificationRow(props: {
  readonly title: ReactNode;
  readonly description: string;
  readonly system: ReactNode;
  readonly email: ReactNode;
}) {
  const cell =
    "text-center align-middle [&_[data-slot=checkbox]]:after:absolute [&_[data-slot=checkbox]]:after:inset-1/2 [&_[data-slot=checkbox]]:after:size-8 [&_[data-slot=checkbox]]:after:-translate-1/2 pointer-coarse:[&_[data-slot=checkbox]]:after:size-11";
  return (
    <tr className="border-b border-foreground/6">
      <th scope="row" className="py-2.5 pr-3 text-sm leading-5.5 font-normal">
        <div className="font-semibold">{props.title}</div>
        <div className="text-pac-sm leading-5 text-muted-foreground">{props.description}</div>
      </th>
      <td className={cell}>{props.system}</td>
      <td className={cell}>{props.email}</td>
    </tr>
  );
}
