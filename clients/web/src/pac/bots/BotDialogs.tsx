import type { EnvironmentId } from "@t3tools/contracts";
import type { Bot } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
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
import { Textarea } from "~/components/ui/textarea";

import { isPacApiError } from "../api";
import { BotDialogAvatar, BotDialogPreview } from "./BotDialogAvatar";
import { BotFormPopup } from "./BotFormPopup";
import { useAvatarChoices } from "./useAvatarChoices";
import { homeAvatarSpec, portraitFor } from "@pac/mascot";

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
