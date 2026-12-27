import type { EnvironmentId } from "@t3tools/contracts";
import type { Bot } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { DownloadIcon, FolderIcon } from "lucide-react";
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
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import { isPacApiError } from "../api";
import {
  botFileName,
  cronFromPlan,
  describeCron,
  looksLikeCron,
  OTHER_GROUP,
} from "./botsPage.logic";
import { BotDialogAvatar, BotDialogPreview } from "./BotDialogAvatar";
import { BotFormPopup } from "./BotFormPopup";
import { useAvatarChoices } from "./useAvatarChoices";
import { homeAvatarSpec, portraitFor } from "@pac/mascot";
import type { BotActions } from "./useBotsData";
import { useCronLabel, useGroupLabel } from "./botsCopy";

const GROUP_CHOICES = ["routine", "engineering", "external", OTHER_GROUP] as const;

function GroupPicker(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const groupLabel = useGroupLabel();
  const builtIn = (GROUP_CHOICES as readonly string[]).includes(props.value);
  const [custom, setCustom] = useState(builtIn ? "" : props.value);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{gt({ context: "bot list category" })`Category`}</span>
      <div className="flex flex-wrap gap-2">
        {GROUP_CHOICES.map((key) => (
          <Button
            key={key}
            type="button"
            size="sm-pill"
            variant={props.value === key ? "default" : "outline"}
            onClick={() => props.onChange(key)}
          >
            {groupLabel(key)}
          </Button>
        ))}
      </div>
      <Input
        value={custom}
        onChange={(event) => {
          setCustom(event.target.value);
          props.onChange(event.target.value.trim() || OTHER_GROUP);
        }}
        placeholder={gt`Or a category of your own`}
        aria-label={gt`Or a category of your own`}
      />
    </div>
  );
}

export interface BotProfileInput {
  readonly name: string;
  readonly avatar: string;
  readonly harness?: string | null;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly speed?: string | null;
}

/** ⋯ → 编辑 Bot: name and avatar (the AI assistant and model live in Run settings). */
export function EditBotDialog(props: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (patch: Partial<BotProfileInput>) => Promise<void>;
}) {
  const gt = useGT();
  const { bot } = props;
  const [name, setName] = useState(bot.name);
  const [initialAvatar] = useState(
    () =>
      bot.avatar ||
      (bot.homeLook && homeAvatarSpec(bot.homeLook)) ||
      portraitFor(bot.homeLook?.id ?? bot.botId).spec,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avatar, setAvatar] = useState(initialAvatar);
  const appearance = useAvatarChoices(bot.botId, avatar, undefined, bot.homeLook?.id);
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.onSave({ name: name.trim(), ...(avatar !== initialAvatar && { avatar }) });
      props.onOpenChange(false);
    } catch (failure) {
      setError(isPacApiError(failure) ? failure.message : String(failure));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!busy) props.onOpenChange(open);
      }}
    >
      <BotFormPopup
        title={gt`Edit ${{ name: bot.name }}`}
        busy={busy}
        ready={Boolean(name.trim())}
        error={error}
        submitLabel={gt`Save`}
        onSubmit={() => void save()}
        onCancel={() => props.onOpenChange(false)}
        sidebar={
          <>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {gt`Name`}
              <Input
                value={name}
                maxLength={80}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className="grid flex-1 place-items-center">
              <BotDialogPreview seed={bot.botId} name={name} appearance={appearance} />
            </div>
          </>
        }
      >
        <BotDialogAvatar
          appearance={appearance}
          onPick={(spec) => setAvatar(appearance.pick(spec))}
          onColor={(color) => setAvatar(appearance.recolor(color))}
        />
      </BotFormPopup>
    </Dialog>
  );
}

/** ⋯ → 编辑人设: saves a new persona version (the conversation shows the change with 撤销). */
export function PersonaDialog(props: {
  readonly bot: Bot;
  readonly initial: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (instructions: string) => Promise<void>;
}) {
  const gt = useGT();
  const [text, setText] = useState(props.initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={props.initial !== null} onOpenChange={props.onOpenChange}>
      <DialogPopup data-pac-task-dialog="">
        <DialogHeader>
          <DialogTitle>{gt`Instructions for ${{ name: props.bot.name }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            rows={10}
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-label={gt`Instructions`}
          />
          <p className="text-xs text-muted-foreground">
            {gt`Saving makes a new version. A task already running keeps the version it started with.`}
          </p>
          {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void props
                .onSave(text)
                .then(
                  () => props.onOpenChange(false),
                  (failure: unknown) =>
                    setError(isPacApiError(failure) ? failure.message : String(failure)),
                )
                .finally(() => setBusy(false));
            }}
          >
            {gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function GroupDialog(props: {
  readonly bot: Bot | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (group: string) => Promise<void>;
}) {
  const gt = useGT();
  const [group, setGroup] = useState(props.bot?.group || OTHER_GROUP);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={props.bot !== null} onOpenChange={props.onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Change category`}</DialogTitle>
          <DialogDescription>
            {gt`Where the bot is listed on the Bot page. Group chats are set up separately.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <GroupPicker value={group} onChange={setGroup} />
          {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void props
                .onSave(group === OTHER_GROUP ? "" : group)
                .then(
                  () => props.onOpenChange(false),
                  (failure: unknown) =>
                    setError(isPacApiError(failure) ? failure.message : String(failure)),
                )
                .finally(() => setBusy(false));
            }}
          >
            {gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export interface ScheduleDraft {
  readonly triggerId: string | null;
  readonly cron: string;
  readonly prompt: string;
  readonly enabled: boolean;
}

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

export function ScheduleTimePicker(props: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const [rawHour = "09", rawMinute = "00"] = props.value.split(":");
  const hour = HOURS.includes(rawHour) ? rawHour : "09";
  const minute = /^\d{2}$/.test(rawMinute) ? rawMinute : "00";
  const minuteChoices = MINUTES.includes(minute) ? MINUTES : [...MINUTES, minute].toSorted();
  return (
    <div className="inline-flex items-center gap-1 tabular-nums" role="group" aria-label={gt`Time`}>
      <Select
        value={hour}
        disabled={props.disabled}
        onValueChange={(next) => {
          if (typeof next === "string") props.onChange(`${next}:${minute}`);
        }}
      >
        <SelectTrigger size="sm" aria-label={gt`Hour`} className="w-[70px]">
          <SelectValue>
            <span className="tabular-nums">{hour}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {HOURS.map((h) => (
            <SelectItem key={h} value={h}>
              <span className="tabular-nums">{h}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <span aria-hidden className="text-xs font-medium text-muted-foreground">
        :
      </span>
      <Select
        value={minute}
        disabled={props.disabled}
        onValueChange={(next) => {
          if (typeof next === "string") props.onChange(`${hour}:${next}`);
        }}
      >
        <SelectTrigger size="sm" aria-label={gt`Minute`} className="w-[70px]">
          <SelectValue>
            <span className="tabular-nums">{minute}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {minuteChoices.map((min) => (
            <SelectItem key={min} value={min}>
              <span className="tabular-nums">{min}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

/** 下次运行 / 设置定时运行: when the bot runs on its own and what it does then. */
export function ScheduleDialog(props: {
  readonly draft: ScheduleDraft | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (draft: ScheduleDraft) => Promise<void>;
}) {
  const gt = useGT();
  const cronLabel = useCronLabel();
  const initial = describeCron(props.draft?.cron ?? "0 9 * * 1-5");
  const custom =
    initial.kind !== "daily" && initial.kind !== "weekdays" && initial.kind !== "weekly";
  const [plan, setPlan] = useState<"daily" | "weekdays" | "weekly" | "cron">(
    initial.kind === "daily" || initial.kind === "weekly" || initial.kind === "weekdays"
      ? initial.kind
      : props.draft
        ? "cron"
        : "weekdays",
  );
  const [cron, setCron] = useState(props.draft?.cron ?? "0 9 * * 1-5");
  const [error, setError] = useState<string | null>(null);
  const [time, setTime] = useState("time" in initial ? initial.time : "09:00");
  const [weekday, setWeekday] = useState(initial.kind === "weekly" ? initial.weekday : 1);
  const [prompt, setPrompt] = useState(props.draft?.prompt ?? "");
  const [enabled, setEnabled] = useState(props.draft?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const weekdays = [
    gt`Sunday`,
    gt`Monday`,
    gt`Tuesday`,
    gt`Wednesday`,
    gt`Thursday`,
    gt`Friday`,
    gt`Saturday`,
  ];
  const planLabels = {
    daily: gt`Every day`,
    weekdays: gt`Every weekday`,
    weekly: gt`Once a week`,
    cron: gt`Custom (advanced)`,
  };
  const nextCron = plan === "cron" ? cron.trim() : cronFromPlan(plan, time, weekday);
  return (
    <Dialog open={props.draft !== null} onOpenChange={props.onOpenChange}>
      <DialogPopup data-pac-task-dialog="">
        <DialogHeader>
          <DialogTitle>{props.draft?.triggerId ? gt`Edit schedule` : gt`New schedule`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {custom && props.draft && plan !== "cron" ? (
            <p className="text-xs text-muted-foreground">
              {gt`Now: ${{ cron: cronLabel(props.draft.cron) }}. Saving replaces it.`}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Select value={plan} onValueChange={(value) => setPlan(value as typeof plan)}>
              <SelectTrigger size="sm" aria-label={gt`How often`} className="w-36">
                <SelectValue>{planLabels[plan]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {(["daily", "weekdays", "weekly", "cron"] as const).map((key) => (
                  <SelectItem key={key} value={key}>
                    {planLabels[key]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {plan === "weekly" ? (
              <Select value={String(weekday)} onValueChange={(value) => setWeekday(Number(value))}>
                <SelectTrigger size="sm" aria-label={gt`Day of the week`} className="w-28">
                  <SelectValue>{weekdays[weekday]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {weekdays.map((label, index) => (
                    <SelectItem key={label} value={String(index)}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            {plan === "cron" ? (
              <Input
                size="sm"
                value={cron}
                onChange={(event) => setCron(event.target.value)}
                aria-label={gt`Advanced schedule`}
                placeholder="0 9 * * 1-5"
                spellCheck={false}
                className="w-40"
              />
            ) : (
              <ScheduleTimePicker value={time} onChange={setTime} />
            )}
          </div>
          {plan === "cron" ? (
            <p className="text-xs text-muted-foreground">
              {gt`Five fields in cron format: minute, hour, day of month, month, weekday, in this computer's time. For example 0 9 * * 1-5 is 09:00 on weekdays.`}
            </p>
          ) : null}
          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium">{gt`What to do each time`}</span>
            <Textarea rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
          </label>
          {props.draft?.triggerId ? (
            <label className="flex items-center justify-between gap-3">
              <span className="text-sm">{gt`Runs on schedule`}</span>
              <Switch checked={enabled} onCheckedChange={setEnabled} />
            </label>
          ) : null}
          {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={busy || !prompt.trim() || props.draft === null || !looksLikeCron(nextCron)}
            onClick={() => {
              if (!props.draft) return;
              setBusy(true);
              setError(null);
              void props
                .onSave({
                  triggerId: props.draft.triggerId,
                  cron: nextCron,
                  prompt: prompt.trim(),
                  enabled,
                })
                .then(
                  () => props.onOpenChange(false),
                  (failure: unknown) =>
                    setError(isPacApiError(failure) ? failure.message : String(failure)),
                )
                .finally(() => setBusy(false));
            }}
          >
            {gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * 分享: the bot's definition as a .pacbot.json, downloaded to this device or saved in 文稿. Someone
 * imports it with 导入 Bot. Keys, connections and the conversation stay here.
 */
export function ShareBotDialog(props: {
  readonly bot: Bot | null;
  readonly actions: BotActions | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenFile: (homePath: string) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { bot, actions } = props;
  const fail = (failure: unknown) =>
    setError(isPacApiError(failure) ? failure.message : String(failure));
  const download = () => {
    if (!bot || !actions) return;
    setBusy(true);
    setError(null);
    void actions
      .exportBot(bot.botId)
      .then((data) => {
        const url = URL.createObjectURL(
          new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json" }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = botFileName(bot.name);
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }, fail)
      .finally(() => setBusy(false));
  };
  const save = () => {
    if (!bot || !actions) return;
    setBusy(true);
    setError(null);
    void actions
      .saveBotFile(bot.botId)
      .then((result) => setSaved(result.path), fail)
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={bot !== null} onOpenChange={props.onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Share ${{ name: bot?.name ?? "" }}`}</DialogTitle>
          <DialogDescription>
            {gt`Shares how the bot is set up: name, category, instructions, schedule and avatar. Keys, connected apps and the conversation stay on this computer. Others add it with Import bot.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {saved ? (
            <button
              type="button"
              className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-accent"
              onClick={() => props.onOpenFile(saved)}
            >
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {gt`Saved to ${{ path: `~/${saved}` }}`}
              </span>
            </button>
          ) : null}
          {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy || !actions} onClick={save}>
            <FolderIcon />
            {gt`Save to Documents`}
          </Button>
          <Button disabled={busy || !actions} onClick={download}>
            <DownloadIcon />
            {gt`Download file`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
