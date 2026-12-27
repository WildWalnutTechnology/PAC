import { BotAvatar } from "@pac/mascot";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, OrbitIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useProjects, useServerConfigs } from "~/state/entities";
import { BotDialogAvatar, BotDialogPreview } from "../bots/BotDialogAvatar";
import { isBotProject } from "../bots/botProjects.logic";

import { useProjectBotList } from "../bots/ProjectBotRows";
import { BOT_ROLE_PRESETS, type BotRolePreset } from "../bots/rolePresets";
import { useAvatarChoices } from "../bots/useAvatarChoices";
import { useBotModelChoices } from "../bots/useBotModelChoices";
import { createBot } from "../bots/useBotsData";
import { currentPacApi } from "../cache/pacCache";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { usePacApiFor } from "../usePacApi";
import { PhoneBotModelSetup } from "./PhoneBotModelSetup";
import { BotFilters, BotSearch } from "./PhoneBotControls";

function Roles({
  selected,
  choose,
}: {
  selected: string;
  choose: (preset: BotRolePreset, label: string, avatar?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string>("routine");
  const detail: Record<string, { text: string; avatar: string }> = {
    editor: { text: gt`Write, revise and proofread documents`, avatar: "cast:lavender" },
    pm: { text: gt`Organize requirements and priorities`, avatar: "cast:diver" },
    data: { text: gt`Analyze data and create charts`, avatar: "cast:coral" },
    designer: { text: gt`Explore layouts and review visual details`, avatar: "cast:mint" },
    assistant: { text: gt`Schedule meetings and reminders`, avatar: "cast:lemon" },
    operation: { text: gt`Plan and publish content`, avatar: "cast:beret" },
  };
  const filter = query.trim().toLocaleLowerCase();
  const label = (preset: BotRolePreset) =>
    preset.id === "editor"
      ? gt({ context: "BOTS assistant role" })`Writing assistant`
      : preset.id === "assistant"
        ? gt`Scheduling assistant`
        : m(preset.label);
  const primary = Object.keys(detail);
  const order = (preset: BotRolePreset) =>
    primary.includes(preset.id) ? primary.indexOf(preset.id) : primary.length;
  const roles = BOT_ROLE_PRESETS.filter((preset) =>
    filter
      ? [label(preset), ...preset.keywords].some((text) =>
          text.toLocaleLowerCase().includes(filter),
        )
      : preset.group === group || (group === "routine" && preset.id === "designer"),
  ).toSorted((a, b) => order(a) - order(b));
  return (
    <div className="mt-[30px] flex flex-col gap-6">
      <BotSearch label={gt`Search roles`} value={query} change={setQuery} />
      {!filter && (
        <BotFilters
          segmented
          label={gt`Role`}
          options={[
            { id: "routine", label: gt({ context: "BOTS role group" })`Daily` },
            { id: "engineering", label: gt({ context: "BOTS role group" })`Engineering` },
            { id: "external", label: gt({ context: "BOTS role group" })`Collaboration` },
          ]}
          selected={group}
          onSelect={setGroup}
        />
      )}
      <ul data-bot-list="">
        {roles.map((preset) => {
          const name = label(preset);
          const example = detail[preset.id];
          return (
            <li key={preset.id}>
              <button
                type="button"
                className="flex min-h-[91px] w-full items-center gap-3.75 text-start"
                onClick={() => choose(preset, name, example?.avatar)}
                aria-pressed={selected === name}
              >
                <span className="flex size-16 shrink-0 items-center justify-center">
                  <BotAvatar
                    bot={{ botId: preset.id, name, avatar: example?.avatar ?? preset.portraitSpec }}
                    skin={false}
                    size={66}
                    idleTricks={false}
                    motion={false}
                  />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1.25">
                  <span className="truncate text-lg leading-6 font-semibold">{name}</span>
                  <span className="truncate text-muted-foreground">
                    {example?.text ?? m(preset.suggestedName)}
                  </span>
                </span>
                {selected === name && (
                  <CheckIcon aria-hidden size={22} className="me-3 text-(--bot-purple)" />
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {!roles.length && <p data-bot-empty="">{gt`No results`}</p>}
    </div>
  );
}

type Panel = "role" | "avatar" | "model" | "project";
export function PhoneBotForm({
  environmentId,
  close,
  open,
  onCreated,
}: {
  environmentId: EnvironmentId;
  close: () => void;
  open: (path: string) => void;
  onCreated: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const api = usePacApiFor(environmentId);
  const seed = useId();
  const profiles = useProjectBotList(environmentId);
  const config = useServerConfigs().get(environmentId);
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      !isBotProject(project) &&
      !isScratchProject(project, config?.scratchWorkspaceRoot),
  );
  const [panel, setPanel] = useState<Panel | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [instructions, setInstructions] = useState("");
  const [path, setPath] = useState("");
  const [avatar, setAvatar] = useState<string>();
  const appearance = useAvatarChoices(seed, avatar ?? "cast:lavender", "cast");
  const choices = useBotModelChoices(environmentId);
  const [key, setKey] = useState("");
  const [effort, setEffort] = useState("");
  const options = choices.options.filter((model) => !model.blocked);
  const active = options.find((model) => model.key === (key || choices.defaultKey)) ?? options[0];
  const project = projects.find((item) => item.workspaceRoot === path);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = !!api && !!name.trim() && !!active && !busy;
  const back = () => {
    if (busy) return;
    if (panel) setPanel(null);
    else close();
  };
  usePhonePageBack(back);
  const submit = async () => {
    if (!ready || !active || !api) return;
    setBusy(true);
    setError("");
    try {
      const bot = await createBot(api, {
        name: name.trim(),
        role: role.trim(),
        instructions: instructions.trim(),
        avatar: appearance.value,
        ...(project && { defaultProjectPath: project.workspaceRoot }),
        harness: active.harness,
        model: active.model,
        ...(active.reasoning?.choices.some((item) => item.value === effort) && { effort }),
      });
      if (currentPacApi(api) !== api) {
        setError(gt`Connection changed. Check your assistants before trying again.`);
      } else {
        profiles.addCreated(bot);
        onCreated();
        open(bot.botId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Something went wrong.`);
    }
    setBusy(false);
  };
  const panels = {
    role: gt`Choose a role`,
    avatar: gt({ context: "BOTS assistant profile" })`Change appearance`,
    model: gt`Model and reasoning`,
    project: gt({ context: "BOTS assistant profile" })`Project`,
  };
  return (
    <div data-bot-form={panel ?? "profile"} className="flex min-h-0 flex-1 flex-col">
      <header className="relative mx-[18px] mt-1 grid h-11 shrink-0 place-items-center">
        <button
          type="button"
          data-pac-phone-circle=""
          className="absolute start-0"
          aria-label={panel ? gt`Back` : gt`Close`}
          onClick={back}
          disabled={busy}
        >
          {panel ? <ChevronLeftIcon size={21} /> : <XIcon size={21} strokeWidth={1.8} />}
        </button>
        <h1 data-bot-text="body" className="max-w-2/3 truncate font-semibold">
          {panel ? panels[panel] : gt`Create assistant`}
        </h1>
      </header>
      <div
        key={panel ?? "profile"}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-5 pb-6"
      >
        {panel === "role" ? (
          <Roles
            selected={role}
            choose={(preset, label, suggested) => {
              setRole(label);
              if (!name) setName(m(preset.suggestedName));
              if (!avatar && appearance.handDrawn) setAvatar(appearance.pick(preset.portraitSpec));
              else if (
                !avatar &&
                suggested &&
                appearance.choices.some((item) => item.spec === suggested)
              )
                setAvatar(appearance.pick(suggested));
              back();
            }}
          />
        ) : panel === "avatar" ? (
          <div className="mt-8 flex flex-col gap-5">
            <BotDialogPreview seed={seed} name={name} appearance={appearance} creating />
            <BotDialogAvatar
              appearance={appearance}
              onPick={(spec) => setAvatar(appearance.pick(spec))}
              onColor={(color) => setAvatar(appearance.recolor(color))}
            />
            <button type="button" data-bot-submit="" onClick={back}>{gt`Done`}</button>
          </div>
        ) : panel === "project" ? (
          <div data-bot-fields="" className="mt-9">
            {[{ title: gt`Personal`, workspaceRoot: "" }, ...projects].map((item) => (
              <button
                type="button"
                key={item.workspaceRoot}
                onClick={() => {
                  setPath(item.workspaceRoot);
                  back();
                }}
              >
                <span className="truncate">{item.title}</span>
                {path === item.workspaceRoot && (
                  <CheckIcon size={20} className="ms-auto text-(--bot-purple)" />
                )}
              </button>
            ))}
          </div>
        ) : panel === "model" ? (
          <>
            {active?.reasoning?.choices.length ? (
              <>
                <h2>{gt`Reasoning`}</h2>
                <div data-bot-fields="">
                  {active.reasoning.choices.map((choice) => (
                    <button
                      key={choice.value}
                      type="button"
                      onClick={() => setEffort(choice.value)}
                    >
                      <span className="truncate">{choice.label}</span>
                      {(effort || active.reasoning?.defaultValue) === choice.value && (
                        <CheckIcon size={20} className="ms-auto text-(--bot-purple)" />
                      )}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            <h2>{gt`Model`}</h2>
            <div data-bot-fields="">
              {options.map((model) => (
                <button
                  key={model.key}
                  type="button"
                  onClick={() => {
                    setKey(model.key);
                    setEffort("");
                  }}
                >
                  <span className="flex min-w-0 flex-col py-2">
                    <span className="truncate">{model.name}</span>
                    <span className="truncate text-sm text-muted-foreground">{model.provider}</span>
                  </span>
                  {active?.key === model.key && (
                    <CheckIcon size={20} className="ms-auto text-(--bot-purple)" />
                  )}
                </button>
              ))}
              <PhoneBotModelSetup environmentId={environmentId} empty={!options.length} />
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              data-bot-appearance=""
              disabled={busy}
              className="mt-[35px] flex shrink-0 flex-col items-center gap-1 text-base font-medium text-(--bot-purple)"
              onClick={() => setPanel("avatar")}
            >
              <BotDialogPreview seed={seed} name={name} appearance={appearance} creating />
              {gt({ context: "BOTS assistant profile" })`Change appearance`}
            </button>
            <h2>{gt`Basic info`}</h2>
            <div data-bot-fields="">
              <label>
                {gt`Name`}
                <input
                  disabled={busy}
                  value={name}
                  maxLength={80}
                  placeholder={gt`Name`}
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent text-end text-muted-foreground outline-none"
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </label>
              <button type="button" disabled={busy} onClick={() => setPanel("role")}>
                {gt`Role`}
                <span className="ms-auto truncate text-muted-foreground">
                  {role || gt`Choose a role`}
                </span>
                <ChevronRightIcon size={15} />
              </button>
              <button type="button" disabled={busy} onClick={() => setPanel("project")}>
                {gt`Project`}
                <span className="ms-auto truncate text-muted-foreground">
                  {project?.title ?? gt`Personal`}
                </span>
                <ChevronRightIcon size={15} />
              </button>
            </div>
            <h2>
              <label htmlFor={seed}>{gt`Assistant instructions`}</label>
            </h2>
            <textarea
              id={seed}
              value={instructions}
              onChange={(event) => setInstructions(event.currentTarget.value)}
              maxLength={8000}
              data-bot-text="body"
              className="min-h-[122px] resize-none rounded-(--bot-radius) bg-(--pac-touch-card) px-4 py-3.75 leading-6.5 outline-none"
              disabled={busy}
            />
            <div data-bot-fields="" className="mt-5">
              <button type="button" disabled={busy} onClick={() => setPanel("model")}>
                <OrbitIcon size={20} className="me-2 text-(--bot-purple)" />
                {gt`Model and reasoning`}
                <span className="ms-auto truncate text-muted-foreground">
                  {active?.name ?? gt`No models available`}
                </span>
                <ChevronRightIcon size={15} />
              </button>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-destructive">
                {error}
              </p>
            )}
            <div className="mt-auto pt-8">
              <button
                type="button"
                data-bot-submit=""
                disabled={!ready}
                onClick={() => void submit()}
              >
                {busy ? gt`Creating…` : gt`Create assistant`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
