
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, TerminalIcon } from "lucide-react";
import { useRef, useState } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "~/components/ui/autocomplete";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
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
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";

import { isPacApiError } from "../api";
import { pacPagePath } from "../pages.logic";
import { botCliChoices } from "./botCli.logic";
import { firstTaskDraft, type BotFirstTask, type FirstTaskChoices } from "./botCreation.logic";
import { ScheduleTimePicker } from "./BotDialogs";
import { BOT_MODEL_BLOCKS } from "./BotModelSelect";
import { BotDialogAvatar, BotDialogPreview } from "./BotDialogAvatar";
import { useAvatarChoices } from "./useAvatarChoices";
import { BOT_ROLE_PRESETS, matchRolePreset, type BotRolePreset } from "./rolePresets";
import { useBotModelChoices } from "./useBotModelChoices";

export type { BotFirstTask } from "./botCreation.logic";

export interface CreateBotInput {
  readonly name: string;
  readonly avatar: string;
  readonly harness: string;
  readonly model: string;
  readonly role?: string;
  readonly group?: string;
  readonly instructions?: string;
}

export function CreateBotDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly allowFirstTask?: boolean;
  readonly workspaceRole?: "lead" | "member";
  readonly projectTitle?: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRetry?: () => Promise<void>;
  readonly onCreate: (input: CreateBotInput, firstTask?: BotFirstTask) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const modelChoices = useBotModelChoices(props.environmentId);
  const cliChoices = botCliChoices(modelChoices);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(props.environmentId);
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);

  const [seed] = useState(() => `new-bot-${Math.random().toString(36).slice(2, 8)}`);
  const [request, setRequest] = useState("");
  const [taskChoices, setTaskChoices] = useState<FirstTaskChoices>({});
  const description = props.allowFirstTask ? request.trim() : "";
  const draft = firstTaskDraft(description, taskChoices);
  const topic = draft.task?.prompt ?? description;
  const suggestion = topic
    ? (matchRolePreset(topic, m) ?? BOT_ROLE_PRESETS.find((preset) => preset.id === "assistant"))
    : null;
  const [editedName, setName] = useState<string | undefined>(() =>
    props.workspaceRole === "lead" ? props.projectTitle?.slice(0, 80) : undefined,
  );
  const [editedRole, setRole] = useState<string>();
  const name =
    editedName ??
    (suggestion
      ? /简报|日报|周报|新闻|briefing|digest|news/i.test(topic)
        ? gt`Briefing assistant`
        : m(suggestion.suggestedName)
      : "");
  const role = editedRole ?? (suggestion ? m(suggestion.label) : "");
  const [expanded, setExpanded] = useState(false);
  const [saved, setAvatar] = useState<string>();
  const appearance = useAvatarChoices(seed, saved);
  const { handDrawn, value: avatar, pick, recolor } = appearance;
  const [avatarManual, setAvatarManual] = useState(false);
  const [pickedHarness, setPickedHarness] = useState<string | null>(null);
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const matchedPreset = matchRolePreset(role, m);

  const activeCli = (() => {
    const targetHarness = pickedHarness ?? cliChoices.defaultHarness;
    const candidate = targetHarness
      ? cliChoices.clis.find((cli) => cli.harness === targetHarness)
      : cliChoices.clis.find((cli) => !cli.blocked);
    return candidate && !candidate.blocked ? candidate : null;
  })();
  const cliModels = activeCli?.models ?? [];
  const activeOption = (() => {
    if (!activeCli) return null;
    const candidate = pickedModel
      ? (cliModels.find((item) => item.model === pickedModel) ?? null)
      : (activeCli.defaultModel ?? cliModels.find((item) => !item.blocked) ?? null);
    return candidate && !candidate.blocked ? candidate : null;
  })();

  const iconFor = (harness: string | null) => {
    if (!harness)
      return <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    const entry = instanceEntries.find((item) => item.instanceId === harness);
    if (!entry) {
      return <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    }
    return (
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={entry.displayName}
        accentColor={entry.accentColor}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        size="compact"
      />
    );
  };

  const isLead = props.workspaceRole === "lead";
  const title = isLead
    ? gt`Create a supervisor`
    : props.workspaceRole === "member"
      ? gt`New sub-bot`
      : gt`New bot`;
  const trimmedName = name.trim();
  const ready =
    trimmedName.length > 0 &&
    activeOption !== null &&
    !busy &&
    (draft.mode === "profile" || draft.task !== undefined);
  const chooseSpec = (spec: string) => {
    setAvatarManual(true);
    setAvatar(pick(spec));
  };

  const suggestPortrait = (text: string) => {
    if (!handDrawn || avatarManual) return;
    const preset = matchRolePreset(text, m);
    setAvatar(preset ? pick(preset.portraitSpec) : undefined);
  };

  const chooseHair = (color?: string) => {
    setAvatarManual(true);
    setAvatar(recolor(color));
  };

  const submitting = useRef(false);
  async function handleCreate() {
    if (submitting.current || (props.onRetry ? busy : !ready)) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (props.onRetry) {
        await props.onRetry();
      } else if (activeOption) {
        const trimmedRole = role.trim().slice(0, 80);
        const input: CreateBotInput = {
          name: trimmedName.slice(0, 80),
          avatar,
          harness: activeOption.harness,
          model: activeOption.model,
          ...(trimmedRole || draft.instructions ? { role: trimmedRole } : {}),
          ...(matchedPreset?.group ? { group: matchedPreset.group } : {}),
          ...(draft.instructions ? { instructions: draft.instructions } : {}),
        };
        if (draft.task) await props.onCreate(input, draft.task);
        else await props.onCreate(input);
      }
      props.onOpenChange(false);
    } catch (cause) {
      setError(
        isPacApiError(cause)
          ? cause.message
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!busy) props.onOpenChange(open);
      }}
    >
      <DialogPopup aria-busy={busy} data-pac-task-dialog="" className="sm:max-w-[440px]">
        {/* Enter can commit IME input in any field. Only activate creation from its button. */}
        <div className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {props.projectTitle ? (
              <DialogDescription>{props.projectTitle}</DialogDescription>
            ) : null}
          </DialogHeader>

          <div
            inert={Boolean(props.onRetry)}
            className="-mt-2 flex min-h-0 flex-1 flex-col gap-4.5 overflow-y-auto px-6 pt-2 pb-4.5"
          >
            {props.allowFirstTask ? (
              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-2">
                  <span className="text-sm font-medium">{gt`What should this bot do?`}</span>
                  <Textarea
                    autoFocus
                    rows={3}
                    value={request}
                    placeholder={gt`Every weekday at 9 am, send me a project briefing.`}
                    disabled={busy}
                    onChange={(event) => {
                      const value = event.target.value;
                      setRequest(value);
                      if (editedRole === undefined) suggestPortrait(value);
                      if (!value.trim()) setTaskChoices({});
                      if (error) setError("");
                    }}
                  />
                </label>
                {description ? (
                  <FirstTaskFields
                    draft={draft}
                    busy={busy}
                    request={description}
                    onChoose={(change) => {
                      setTaskChoices({ ...taskChoices, ...change });
                      if (error) setError("");
                    }}
                  />
                ) : null}
              </div>
            ) : null}

            <div className="grid w-full gap-2 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">{gt`Name`}</span>
                <Input
                  size="lg"
                  type="text"
                  autoFocus={!props.allowFirstTask}
                  maxLength={80}
                  value={name}
                  disabled={busy}
                  aria-label={gt`Name`}
                  placeholder={gt`Give your bot a name`}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (error) setError("");
                  }}
                />
              </label>
              <div className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">{gt`Role`}</span>
                <Autocomplete
                  items={BOT_ROLE_PRESETS}
                  value={role}
                  disabled={busy}
                  itemToStringValue={(item) => m(item.label)}
                  filter={(item, query) => {
                    const q = query.trim().toLowerCase();
                    if (!q || (matchedPreset && m(matchedPreset.label).toLowerCase() === q))
                      return true;
                    return (
                      m(item.label).toLowerCase().includes(q) ||
                      item.keywords.some((kw) => kw.includes(q) || q.includes(kw))
                    );
                  }}
                  onValueChange={(nextValue) => {
                    setRole(nextValue);
                    suggestPortrait(nextValue);
                    if (error) setError("");
                  }}
                >
                  <AutocompleteInput
                    size="lg"
                    showTrigger
                    maxLength={80}
                    aria-label={gt`Role`}
                    placeholder={gt`Optional`}
                  />
                  <AutocompletePopup>
                    <AutocompleteList scrollAreaClassName="max-h-52">
                      {(preset: BotRolePreset) => (
                        <AutocompleteItem key={preset.id} value={preset}>
                          {m(preset.label)}
                        </AutocompleteItem>
                      )}
                    </AutocompleteList>
                  </AutocompletePopup>
                </Autocomplete>
              </div>
            </div>

            <div className="flex w-full flex-col gap-2">
              <button
                type="button"
                aria-label={gt`More settings`}
                aria-expanded={expanded}
                disabled={busy}
                className="flex min-h-8 items-center gap-2 rounded-md text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => setExpanded(!expanded)}
              >
                <ChevronDownIcon
                  className={cn("size-4 shrink-0 text-muted-foreground", expanded && "rotate-180")}
                  aria-hidden
                />
                <span className="shrink-0 font-medium">{gt`More settings`}</span>
                {activeOption && !expanded ? (
                  <span className="ms-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    {iconFor(activeOption.harness)}
                    <span className="truncate">{activeOption.name}</span>
                  </span>
                ) : null}
              </button>
              {expanded ? (
                <div className="grid w-full grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)] gap-2">
                  <Select
                    value={activeCli?.harness ?? ""}
                    disabled={busy || cliChoices.clis.length === 0}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      const picked = cliChoices.clis.find((cli) => cli.harness === value);
                      if (picked && !picked.blocked) {
                        setPickedHarness(picked.harness);
                        setPickedModel(null);
                        if (error) setError("");
                      }
                    }}
                  >
                    <SelectTrigger size="lg" aria-label={gt`Provider`} className="w-full">
                      <SelectValue>
                        {activeCli ? (
                          <span className="flex min-w-0 items-center gap-1.5">
                            {iconFor(activeCli.harness)}
                            <span className="truncate">{activeCli.name}</span>
                          </span>
                        ) : cliChoices.clis.length === 0 ? (
                          gt`No provider`
                        ) : (
                          gt`Provider`
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      {cliChoices.clis.map((cli) => (
                        <SelectItem
                          key={cli.harness}
                          value={cli.harness}
                          disabled={cli.blocked !== undefined}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            {iconFor(cli.harness)}
                            <span className="truncate">{cli.name}</span>
                            {cli.blocked ? (
                              <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                                {m(BOT_MODEL_BLOCKS[cli.blocked])}
                              </span>
                            ) : null}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>

                  <Select
                    value={activeOption?.model ?? ""}
                    disabled={busy || !activeCli || cliModels.length === 0}
                    onValueChange={(value) => {
                      if (typeof value !== "string" || !activeCli) return;
                      const picked = cliModels.find((item) => item.model === value);
                      if (picked && !picked.blocked) {
                        setPickedHarness(activeCli.harness);
                        setPickedModel(picked.model);
                        if (error) setError("");
                      }
                    }}
                  >
                    <SelectTrigger size="lg" aria-label={gt`Model`} className="w-full">
                      <SelectValue>
                        {activeOption ? (
                          <span className="truncate">{activeOption.name}</span>
                        ) : cliModels.length === 0 ? (
                          gt`No models yet`
                        ) : (
                          gt`Choose a model`
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {cliModels.map((option) => (
                        <SelectItem
                          key={option.model}
                          value={option.model}
                          disabled={option.blocked !== undefined}
                        >
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="truncate">{option.name}</span>
                            {option.blocked ? (
                              <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                                {m(BOT_MODEL_BLOCKS[option.blocked])}
                              </span>
                            ) : null}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              {!activeOption || cliChoices.clis.some((cli) => cli.blocked) ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {cliChoices.clis.length === 0
                    ? gt`Install an Agent tool and sign in to load its models.`
                    : gt`For unavailable models, check the Agent’s installation and sign-in.`}{" "}
                  <button
                    type="button"
                    disabled={busy}
                    className="font-medium text-foreground underline underline-offset-2"
                    onClick={() => void navigate({ to: pacPagePath("settings", "agents/tools") })}
                  >
                    {gt`Settings · Models & Agents`}
                  </button>
                </p>
              ) : null}
            </div>

            {expanded ? (
              <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
                <BotDialogAvatar appearance={appearance} onPick={chooseSpec} onColor={chooseHair}>
                  <BotDialogPreview
                    seed={seed}
                    name={trimmedName || title}
                    appearance={appearance}
                    creating
                  />
                </BotDialogAvatar>
              </fieldset>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="px-6 pb-2 text-sm text-pac-bad-text">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => props.onOpenChange(false)}
            >
              {(gt`Cancel`)}
            </Button>
            <Button
              type="button"
              disabled={props.onRetry ? busy : !ready}
              onClick={() => void handleCreate()}
            >
              {props.onRetry
                ? gt`Retry`
                : busy
                  ? gt`Creating…`
                  : draft.mode === "schedule"
                    ? gt`Create and schedule`
                    : draft.mode === "now"
                      ? gt`Create and run`
                      : gt`Create`}
            </Button>
          </DialogFooter>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function FirstTaskFields(props: {
  readonly draft: ReturnType<typeof firstTaskDraft>;
  readonly busy: boolean;
  readonly request: string;
  readonly onChoose: (choice: FirstTaskChoices) => void;
}) {
  const gt = useGT();
  const { mode, task, plan, time, weekday, unresolvedSchedule } = props.draft;
  const modes = {
    now: gt`Run now`,
    schedule: gt`Schedule`,
    profile: gt`Save as instructions`,
  };
  const plans = { daily: gt`Every day`, weekdays: gt`Every weekday`, weekly: gt`Once a week` };
  const days = [
    gt`Sunday`,
    gt`Monday`,
    gt`Tuesday`,
    gt`Wednesday`,
    gt`Thursday`,
    gt`Friday`,
    gt`Saturday`,
  ];
  return (
    <div className="flex flex-col gap-2">
      <div
        role="group"
        aria-label={gt`After creation`}
        className="flex flex-wrap gap-1 rounded-2xl border border-input p-1 sm:rounded-full"
      >
        {(["now", "schedule", "profile"] as const).map((choice) => (
          <Button
            key={choice}
            type="button"
            size="sm-pill"
            className="grow"
            variant={choice === mode ? "default" : "ghost-muted"}
            aria-pressed={choice === mode}
            disabled={props.busy}
            onClick={() => props.onChoose({ mode: choice })}
          >
            {modes[choice]}
          </Button>
        ))}
      </div>
      {mode === "schedule" && !unresolvedSchedule ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={plan}
              disabled={props.busy}
              onValueChange={(next) => {
                if (next === "daily" || next === "weekdays" || next === "weekly")
                  props.onChoose({ plan: next });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`How often`} className="w-36">
                <SelectValue>{plans[plan]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {(["daily", "weekdays", "weekly"] as const).map((key) => (
                  <SelectItem key={key} value={key}>
                    {plans[key]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {plan === "weekly" ? (
              <Select
                value={String(weekday)}
                disabled={props.busy}
                onValueChange={(next) => {
                  if (typeof next === "string") props.onChoose({ weekday: Number(next) });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Day of the week`} className="w-28">
                  <SelectValue>{days[weekday]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {days.map((day, index) => (
                    <SelectItem key={day} value={String(index)}>
                      {day}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <ScheduleTimePicker
              value={time}
              disabled={props.busy}
              onChange={(next) => props.onChoose({ time: next })}
            />
          </div>
          <p className="text-xs text-muted-foreground">{gt`Uses the local time on the bot’s computer.`}</p>
        </>
      ) : null}
      {mode === "profile" ? (
        <p className="text-xs text-muted-foreground">
          {gt`Saved for future chats. No task will run or be scheduled.`}
        </p>
      ) : !task ? (
        <p role="status" className="text-xs text-muted-foreground">
          {unresolvedSchedule
            ? gt`Enter one time, or remove the schedule from your request and set it manually.`
            : gt`Add a task after the time.`}
        </p>
      ) : task.prompt !== props.request ? (
        <p className="text-sm wrap-anywhere">
          <span className="text-muted-foreground">
            {mode === "schedule" ? gt`What to do each time` : gt`First task`}
          </span>{" "}
          {task.prompt}
        </p>
      ) : null}
    </div>
  );
}
