import { trackSubmission } from "../submissionAnalytics";
import {
  MEMORY_API,
  type MemoryReplayResult,
  type MemorySettings,
  type MemoryStatusDetail,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  BrainIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  MessageCircleIcon,
  MoonIcon,
  RefreshCwIcon,
  LightbulbIcon,
  UserRoundIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { PacApiError } from "../api";
import { usePacCompact } from "../shell/pacPhone";
import { usePacApi, type PacResource } from "../usePacApi";
import { applyChange, itemTitle, profileLimit, type MemoryOperation } from "./memoryPalace.logic";
import { useOpenMemoryView } from "./useMemoryNav";

function useOperationText(operation: MemoryOperation, name: string, privateBot: boolean) {
  const gt = useGT();
  switch (operation.action) {
    case "note":
      if (privateBot)
        return [
          gt`Add memory`,
          gt`Only ${{ name }} will remember this. Leave out passwords and other secrets.`,
        ];
      return [
        gt`Add memory`,
        gt`EverOS will remember this in ${{ name }}. Leave out passwords and private keys.`,
      ];
    case "personal":
      return [
        gt`Use across private projects`,
        gt`Only this text will be added to your personal profile on this computer. The original stays in this project.`,
      ];
    case "profile": {
      const help =
        operation.field === "do_not_record"
          ? gt`Excluded topics guide future profile updates. Existing episodes and profile entries stay until you delete them.`
          : gt`Changing the profile leaves the original episodes in place.`;
      if (operation.field === "pending" && !operation.remove)
        return [
          gt`Confirm as fact`,
          gt`Review the wording. Saving adds this to your stated facts.`,
        ];
      return [operation.remove ? gt`Delete this profile entry?` : gt`Edit profile`, help];
    }
    case "reset":
      return [
        gt`Reset profile?`,
        gt`This removes the summary, facts, inferred traits and pending entries in ${{ name }}. Exclusions and episodes are kept.`,
      ];
    case "episode":
      if (privateBot)
        return [
          gt`Forget this memory?`,
          gt`This removes the memory from ${{ name }}. Your chat history and everyday notes stay as they are.`,
        ];
      return [
        gt`Forget this episode?`,
        gt`This deletes the episode and its facts. Check your profile separately for any related entries.`,
      ];
    case "session":
      return [
        gt`Forget this conversation?`,
        gt`All episodes from this conversation will be removed. Your chat history and profile are kept.`,
      ];
    case "clear":
      return [
        gt`Clear memories in ${{ name }}?`,
        gt`This permanently deletes the profile, episodes, facts and learned experience in this scope. Your chats are kept.`,
      ];
    case "all":
      return [
        gt`Clear all memories on this computer?`,
        gt`All profiles, episodes, facts and learned experience in every scope will be deleted. This cannot be undone. Chats and installed skills are kept.`,
      ];
    case "reflect":
      return [
        gt`Reflect on memories now?`,
        gt`EverOS reviews past episodes in each scope on this computer. This uses API credit and normally runs weekly.`,
      ];
  }
}

export function MemoryChangeDialog({
  operation,
  scope,
  name,
  privateBot = false,
  onClose,
  onDone,
  onConflict,
}: {
  operation: MemoryOperation;
  scope: string;
  name: string;
  privateBot?: boolean;
  onClose: () => void;
  onDone: () => void;
  onConflict: () => void;
}) {
  const api = usePacApi();
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [text, setText] = useState(() =>
    "text" in operation
      ? operation.text
      : "item" in operation
        ? name + " · " + itemTitle(operation.item)
        : "",
  );
  const [title, description] = useOperationText(operation, name, privateBot);
  const edit =
    operation.action === "note" ||
    operation.action === "personal" ||
    (operation.action === "profile" && !operation.remove);
  const limit =
    operation.action === "note"
      ? 4000
      : operation.action === "profile"
        ? profileLimit(operation.field)
        : 600;
  const dangerous = !edit && operation.action !== "reflect";
  const [stale, setStale] = useState(false);
  const submit = async () => {
    if (!api || busy || stale) return;
    setBusy(true);
    setError(undefined);
    try {
      await trackSubmission(
        api,
        edit ? "memory_save" : operation.action === "reflect" ? "memory_reflect" : "memory_remove",
        () => applyChange(api, scope, operation, text),
      );
      onDone();
    } catch (reason) {
      const status = (reason as PacApiError)?.status;
      if (status === 409 && operation.action === "profile") {
        setStale(true);
        setError(gt`The profile changed. Reload it before editing again.`);
      } else if (status === 400) setError(gt`Check the text and remove any credentials.`);
      else setError(gt`Could not confirm the change. Refresh your memories before trying again.`);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup
        data-aios-popup={edit ? "edit" : "confirm"}
        className="max-w-md"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {(edit || text || error) && (
          <DialogPanel>
            {edit ? (
              <div className="space-y-2">
                <Textarea
                  aria-label={gt`Memory text`}
                  disabled={busy}
                  rows={5}
                  maxLength={limit}
                  value={text}
                  onChange={(event) => setText(event.currentTarget.value)}
                />
                <p className="text-right text-xs text-muted-foreground tabular-nums">
                  {text.length} / {limit}
                </p>
              </div>
            ) : text ? (
              <p className="whitespace-pre-wrap text-sm wrap-anywhere">
                {"item" in operation && text.length > 240 ? text.slice(0, 240) + "…" : text}
              </p>
            ) : null}
            {error && (
              <p role="alert" className="pt-2 text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            <T>Cancel</T>
          </Button>
          {stale ? (
            <Button onClick={onConflict}>
              <T>Reload profile</T>
            </Button>
          ) : (
            <Button
              variant={dangerous ? "destructive" : "default"}
              onClick={submit}
              disabled={busy || !api || (edit && (!text.trim() || text.length > limit))}
            >
              {busy
                ? gt`Working…`
                : operation.action === "reflect"
                  ? gt`Run reflection`
                  : edit
                    ? gt`Save`
                    : operation.action === "all"
                      ? gt`Clear all`
                      : operation.action === "clear"
                        ? gt`Clear scope`
                        : gt`Delete`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function allowsDreaming(settings: MemorySettings) {
  return settings.enabled && settings.autoDigest && settings.profileSummary !== false;
}

export function MemorySettingsDialog({
  canClearAll,
  settings,
  status,
  online,
  close,
  change,
  refresh,
}: {
  canClearAll: boolean;
  settings: PacResource<MemorySettings>;
  status: PacResource<MemoryStatusDetail>;
  online: boolean;
  close: () => void;
  change: (operation: MemoryOperation) => void;
  refresh: () => void;
}) {
  const api = usePacApi();
  const gt = useGT();
  const open = useOpenMemoryView();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [report, setReport] = useState<MemoryReplayResult>();
  const compact = usePacCompact();
  const update = async (key?: keyof MemorySettings, value?: boolean) => {
    if (!api || busy) return;
    setError(false);
    setBusy(true);
    try {
      if (key)
        await trackSubmission(api, "memory_settings_save", () =>
          api.put(MEMORY_API.settings, { [key]: value }, { signal: AbortSignal.timeout(45_000) }),
        );
      else
        setReport(
          await trackSubmission(api, "memory_replay_request", () =>
            api.post<MemoryReplayResult>(
              MEMORY_API.replay,
              {},
              { signal: AbortSignal.timeout(60_000) },
            ),
          ),
        );
      refresh();
    } catch {
      setError(true);
    }
    setBusy(false);
  };
  const controls = [
    [
      "enabled",
      gt`Allow memory`,
      gt`Agents on this computer can recall and save memories. Turning this off also discards pending conversations.`,
    ],
    [
      "autoDigest",
      gt`Learn from conversations`,
      gt`After ten quiet minutes, EverOS processes eligible conversations and tool activity using the memory service. Explicit requests can be saved sooner.`,
    ],
    [
      "profileSummary",
      gt`Use my profile in chat`,
      gt`Include relevant profile details at the start of a turn.`,
    ],
    [
      "dream",
      gt`Nightly dreams`,
      gt`After 30 minutes without a chat, PAC reviews new memories from private projects between 01:00 and 06:00 to update your profile. This uses API credit.`,
    ],
  ] as const;
  const disabled = (key: keyof MemorySettings) =>
    busy ||
    !api ||
    !settings.data ||
    settings.refreshing ||
    (key === "dream" && !allowsDreaming(settings.data)) ||
    (key !== "enabled" && !settings.data.enabled);
  const items = controls.filter(([key]) => key !== "dream" || settings.data?.dream !== undefined);
  if (compact) {
    const icons = {
      enabled: BrainIcon,
      autoDigest: MessageCircleIcon,
      profileSummary: UserRoundIcon,
      dream: MoonIcon,
    };
    const back = () => {
      if (!busy) close();
    };
    return (
      <Dialog open onOpenChange={(value) => !value && back()}>
        <DialogPopup data-aios-popup="settings" variant="fullscreen" showCloseButton={false}>
          <DialogHeader>
            <button
              type="button"
              data-pac-phone-circle=""
              disabled={busy}
              aria-label={gt`Back`}
              onClick={back}
            >
              <ChevronLeftIcon size={21} />
            </button>
            <DialogTitle>{gt`Memory settings`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div data-aios-preferences="">
              <div data-aios-preferences-group="">
                {items.map(([key, title, help]) => {
                  const Icon = icons[key];
                  return (
                    <div key={key} data-aios-preference="">
                      <Icon />
                      <details>
                        <summary>
                          {title}
                          {key === "dream" && status.data?.dream && (
                            <small> · {status.data.dream.timeZone}</small>
                          )}
                        </summary>
                        <p>{help}</p>
                      </details>
                      <Switch
                        aria-label={title}
                        checked={settings.data?.[key] ?? false}
                        disabled={disabled(key)}
                        onCheckedChange={(value) => void update(key, value)}
                      />
                    </div>
                  );
                })}
              </div>
              <p>{controls[0][2]}</p>
              <h2>
                {"EverOS"} {status.data?.version}
              </h2>
              <div data-aios-preferences-group="">
                <div>
                  <ActivityIcon className="text-pac-ok-text" />
                  <span>{gt`Status`}</span>
                  <small>
                    {status.loading && !status.data
                      ? gt`Loading…`
                      : online
                        ? gt`Running`
                        : gt`Offline`}
                  </small>
                </div>
                <button type="button" disabled={!online || busy} onClick={() => void update()}>
                  <RefreshCwIcon className="text-muted-foreground" />
                  <span>
                    <T>Retry failed conversations</T>
                  </span>
                  {status.data && (
                    <small>{gt`Pending ${{ count: status.data.pendingDigests ?? 0 }} · Failed ${{ failed: status.data.failedDigests ?? 0 }}`}</small>
                  )}
                </button>
                <button
                  type="button"
                  disabled={!online || busy}
                  onClick={() => change({ action: "reflect" })}
                >
                  <LightbulbIcon />
                  <span>
                    <T>Reflect now</T>
                  </span>
                </button>
              </div>
              {report && (
                <p role="status">{gt`Queued ${{ count: report.digests }} conversations and ${{ repairs: report.queued }} index repairs.`}</p>
              )}
              <div data-aios-preferences-group="">
                <button type="button" disabled={busy} onClick={() => open("instructions")}>
                  <FileTextIcon className="text-muted-foreground" />
                  <span>
                    <T>Global instructions</T>
                  </span>
                  <ChevronRightIcon />
                </button>
              </div>
              <button
                type="button"
                disabled={!api || busy || !canClearAll}
                onClick={() => change({ action: "all" })}
              >
                <T>Clear all memories</T>
              </button>
              {(error || settings.error) && (
                <p role="alert">
                  <T>Could not update memory settings.</T>
                </p>
              )}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy) close();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            <T>Memory settings</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="divide-y divide-border text-sm">
            <div className="pb-3">
              {items.map(([key, title, help]) => (
                <label key={key} className="flex min-h-11 items-start justify-between gap-6 py-2.5">
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-baseline gap-x-2 font-medium">
                      {title}
                      {key === "dream" && status.data?.dream && (
                        <span className="text-xs font-normal text-muted-foreground wrap-anywhere">
                          {status.data.dream.timeZone}
                        </span>
                      )}
                    </span>
                    <span className="block text-pac-sm leading-5 text-muted-foreground">
                      {help}
                    </span>
                  </span>
                  <Switch
                    aria-label={title}
                    checked={settings.data?.[key] ?? false}
                    onCheckedChange={(value) => void update(key, value)}
                    disabled={disabled(key)}
                  />
                </label>
              ))}
            </div>
            <div className="space-y-3 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {"EverOS"} {status.data?.version}
                </span>
                <span className="text-xs text-muted-foreground">{gt`Pending ${{ count: status.data?.pendingDigests ?? 0 }} · Failed ${{ failed: status.data?.failedDigests ?? 0 }}`}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={!online || busy} onClick={() => void update()}>
                  <T>Retry failed conversations</T>
                </Button>
                <Button
                  variant="outline"
                  disabled={!online || busy}
                  onClick={() => change({ action: "reflect" })}
                >
                  <T>Reflect now</T>
                </Button>
              </div>
              {report && (
                <p
                  role="status"
                  className="text-pac-sm text-muted-foreground"
                >{gt`Queued ${{ count: report.digests }} conversations and ${{ repairs: report.queued }} index repairs.`}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-4">
              <Button variant="ghost" disabled={busy} onClick={() => open("instructions")}>
                <T>Global instructions</T>
              </Button>
              <Button
                variant="outline"
                disabled={!api || busy || !canClearAll}
                onClick={() => change({ action: "all" })}
              >
                <T>Clear all memories</T>
              </Button>
            </div>
          </div>
          {(error || settings.error) && (
            <p role="alert" className="pt-3 text-sm text-destructive">
              <T>Could not update memory settings.</T>
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
