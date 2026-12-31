

import { BotAvatar } from "@pac/mascot";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, CrownIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, GitBranchIcon, ListChecksIcon, MessagesSquareIcon, PlusIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { cn } from "~/lib/utils";
import { PacStatusDot } from "./ComputerBadge";
import type { PacWorkspaceSource } from "@t3tools/pac-contracts";
import { WorkspaceSourceList } from "./WorkspaceSources";
import type { PacNewProjectMode } from "./newProjectDialog.logic";

export type WorkspaceStep = 0 | 1 | 2;
export type WorkspacePickerFocus = "source" | "destination" | "files" | null;
type Source = PacNewProjectMode | "new";

interface WorkspaceStepsProps {
  space: boolean;
  items: PacWorkspaceSource[];
  changeItems: (items: PacWorkspaceSource[]) => void;
  selectItems: () => void;
  pickerFocus: WorkspacePickerFocus;
  step: WorkspaceStep;
  goTo: (step: WorkspaceStep) => void;
  lead: boolean;
  setLead: (lead: boolean) => void;
  goal: string;
  setGoal: (value: string) => void;
  name: string;
  duplicateName: boolean;
  setName: (value: string) => void;
  onlineCount: number;
  placeRows: ReactNode;
  hostPicker: ReactNode;
  device: boolean;
  computer: string;
  place: string;
  source: Source;
  setSource: (value: Source) => void;
  folderName: string;
  setFolderName: (value: string) => void;
  folderValid: boolean;
  repository: string;
  setRepository: (value: string) => void;
  destination: string;
  pickFolder: () => void;
  ready: boolean;
  busy: boolean;
  pending: boolean;
  error: string | null;
  progress: string | null;
  submit: () => void;
  close: () => void;
}

export function WorkspaceSteps(props: WorkspaceStepsProps) {
  const gt = useGT();
  const { step, lead, onlineCount, source, destination, busy, pending, progress } = props;
  const sources = {
    empty: { label: gt`Empty folder`, Icon: FolderIcon },
    new: { label: gt`New folder`, Icon: FolderPlusIcon },
    folder: { label: gt`Open a folder`, Icon: FolderOpenIcon },
    clone: { label: gt`Clone a repository`, Icon: GitBranchIcon },
  };
  const sourceLabel = gt`Source folder`;
  const managedHint = gt`Managed by PAC`;
  const nameLabel = props.space ? gt`Project name` : gt`Workspace name`;
  const steps = [
    {
      label: gt`Supervisor bot`,
      Icon: CrownIcon,
      detail: lead ? gt`Create a supervisor` : gt`Skip for now`,
    },
    { label: gt`Computer and files`, Icon: FolderIcon, detail: sources[source].label },
    {
      label: props.space ? gt`Project details` : gt`Workspace details`,
      Icon: ListChecksIcon,
      detail: props.name.trim(),
    },
  ] as const;

  const active = steps[step];
  const nameLong = lead && props.name.trim().length > 80;
  const locked = pending || busy;
  const closeButton = (
    <button
      type="button"
      disabled={busy}
      aria-label={gt({ context: "button, closes the dialog" })`Close`}
      onClick={props.close}
      className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      <XIcon size={15} />
    </button>
  );
  return (
    <form
      aria-busy={busy}
      data-workspace-steps=""
      className="flex h-full min-h-0 flex-1 flex-col sm:flex-row"
      onSubmit={(event) => {
        event.preventDefault();
        props.submit();
      }}
    >
      <aside className="flex shrink-0 flex-col border-b border-border bg-muted/35 sm:w-[16.5rem] sm:border-r sm:border-b-0 dark:bg-foreground/[0.025]">
        <div className="flex items-start justify-between gap-2 px-5 pt-5 pb-3">
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle>{props.space ? <T>New project</T> : <T>New workspace</T>}</DialogTitle>
            <DialogDescription>
              <span className="flex items-center gap-1.5 text-xs">
                <PacStatusDot status={onlineCount ? "online" : "offline"} />
                {gt`${plural({ count: onlineCount }, { one: part`${{ count: onlineCount }} online`, other: part`${{ count: onlineCount }} online` })}`}
              </span>
            </DialogDescription>
          </div>
          <div className="sm:hidden">{closeButton}</div>
        </div>
        <ol className="flex gap-1 px-3 pb-3 sm:flex-col sm:pt-2">
          {steps.map(({ label, detail, Icon }, index) => (
            <li key={label} className="min-w-0 max-sm:flex-1">
              <button
                type="button"
                aria-current={index === step ? "step" : undefined}
                disabled={locked || index >= step}
                onClick={() => props.goTo(index as WorkspaceStep)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus max-sm:justify-center sm:min-h-14",
                  index === step
                    ? "border-foreground/15 bg-card text-foreground shadow-xs dark:border-foreground/18 dark:bg-foreground/10 dark:shadow-none"
                    : "border-transparent enabled:hover:bg-foreground/5",
                  index > step && "text-muted-foreground",
                )}
              >
                <span className="hidden size-8 shrink-0 place-items-center rounded-lg border border-border bg-popover sm:grid">
                  <Icon size={16} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-xs font-medium sm:text-sm">{label}</span>
                  <span className="hidden truncate text-2xs text-muted-foreground sm:block">
                    {index <= step && detail ? detail : gt`Step ${{ number: index + 1 }}`}
                  </span>
                </span>
                {index < step && <CheckIcon size={15} className="hidden shrink-0 sm:block" />}
              </button>
            </li>
          ))}
        </ol>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-popover">
        {((
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-6 py-4">
            <div className="flex items-center gap-2.5">
              <span className="grid size-8 place-items-center rounded-lg border border-border bg-card">
                <active.Icon size={16} />
              </span>
              <div aria-live="polite">
                <h3 className="text-sm font-semibold">{active.label}</h3>
                <p className="text-xs text-muted-foreground">{step + 1} / 3</p>
              </div>
            </div>
            <div className="hidden sm:block">{closeButton}</div>
          </header>
        ))}
        <div key={step} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
          <div className="flex flex-col gap-4" inert={locked}>
            {step === 0 && (
              <>
                <h4 className="text-sm font-medium">
                  <T>Who coordinates the sessions?</T>
                </h4>
                {[true, false].map((create) => (
                  <button
                    key={String(create)}
                    type="button"
                    aria-pressed={lead === create}
                    onClick={() => props.setLead(create)}
                    className={cn(
                      "flex items-center gap-3 rounded-xl border p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                      lead === create
                        ? "border-foreground/25 bg-foreground/6"
                        : "border-border hover:bg-foreground/4",
                    )}
                  >
                    <span className="grid size-11 shrink-0 place-items-center">
                      {create ? (
                        <BotAvatar
                          bot={{ botId: "workspace-supervisor" }}
                          size={44}
                          motion={false}
                        />
                      ) : (
                        <MessagesSquareIcon size={26} strokeWidth={1.5} />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-sm font-medium">
                        {create ? gt`Create a supervisor` : gt`Skip for now`}
                      </span>
                      <span className="text-xs leading-5 text-muted-foreground">
                        {create
                          ? props.space
                            ? gt`The bot takes the project name, coordinates sessions and summarizes progress.`
                            : gt`The bot takes the workspace name, coordinates sessions and summarizes progress.`
                          : props.space
                            ? gt`You can add a supervisor later.`
                            : gt`Start with a session. You can add a supervisor later.`}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded-full border",
                        lead === create
                          ? "border-pac-action bg-pac-action text-pac-ink"
                          : "border-muted-foreground",
                      )}
                    >
                      {lead === create && <CheckIcon size={12} strokeWidth={2.5} />}
                    </span>
                  </button>
                ))}
              </>
            )}
            {step === 1 && (
              <div className="flex min-w-0 flex-col gap-2.5">
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-medium">{sourceLabel}</h4>
                    {props.placeRows}
                  </div>
                  {props.hostPicker}
                  <div
                    role="group"
                    aria-label={sourceLabel}
                    className="flex min-w-0 flex-col gap-0.5 rounded-2xl border border-border p-1"
                  >
                    {(["new", "empty", "folder", "clone"] as const).map((key) => {
                      const { Icon, label } = sources[key];
                      const disabled = !props.computer || (props.device && key !== "folder");
                      const selected =
                        !disabled && source === key && (key !== "folder" || !!destination);
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={disabled}
                          aria-label={label}
                          aria-description={
                            key === "empty" && !disabled
                              ? managedHint
                              : key === "folder" && selected
                                ? destination
                                : undefined
                          }
                          aria-pressed={selected}
                          autoFocus={key === "folder" && props.pickerFocus === "source"}
                          onClick={() => props.setSource(key)}
                          className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-sm transition-colors disabled:opacity-45"
                        >
                          <Icon
                            size={18}
                            strokeWidth={1.6}
                            className="shrink-0 text-muted-foreground"
                          />
                          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                            <span className="font-medium">{label}</span>
                            {key === "empty" && !disabled && (
                              <span className="text-xs text-muted-foreground">{managedHint}</span>
                            )}
                            {key === "folder" && selected && (
                              <span className="flex min-w-0 flex-1 text-xs text-muted-foreground">
                                <MiddleTruncate value={destination} />
                              </span>
                            )}
                          </span>
                          {selected ? (
                            <CheckIcon size={16} className="shrink-0" />
                          ) : key === "folder" ? (
                            <ChevronRightIcon
                              size={16}
                              className="shrink-0 text-muted-foreground"
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {props.computer && (source === "new" || source === "clone") && (
                  <div className="flex min-w-0 flex-col gap-2.5">
                    {source === "clone" && (
                      <label className="flex flex-col gap-2 text-xs font-medium">
                        <T>Repository URL</T>
                        <Input
                          autoFocus={props.pickerFocus === null}
                          font="mono"
                          aria-label={gt`Repository URL`}
                          placeholder="github.com/owner/repository"
                          spellCheck={false}
                          value={props.repository}
                          onChange={(event) => props.setRepository(event.target.value)}
                        />
                      </label>
                    )}
                    {source === "new" && (
                      <label className="flex flex-col gap-2 text-xs font-medium">
                        <T>Folder name</T>
                        <Input
                          autoFocus={props.pickerFocus === null}
                          aria-label={gt`Folder name`}
                          value={props.folderName}
                          onChange={(event) => props.setFolderName(event.target.value)}
                        />
                        {props.folderName && !props.folderValid && (
                          <span role="alert">
                            <T>Enter a single folder name.</T>
                          </span>
                        )}
                      </label>
                    )}
                    <div
                      data-pac-destination
                      className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card/60 px-3.5 py-2"
                    >
                      <FolderIcon size={18} />
                      <span className="flex min-w-0 flex-1 text-xs">
                        {destination ? (
                          <MiddleTruncate value={destination} />
                        ) : source === "new" ? (
                          gt`Choose a parent folder`
                        ) : (
                          gt`Choose a folder`
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        autoFocus={props.pickerFocus === "destination"}
                        onClick={props.pickFolder}
                      >
                        <T>Browse</T>
                      </Button>
                    </div>
                  </div>
                )}
                <div>
                  {props.items.length > 0 ? (
                    <WorkspaceSourceList
                      items={props.items}
                      change={props.changeItems}
                      edit={props.selectItems}
                      focusEdit={props.pickerFocus === "files"}
                    />
                  ) : (
                    <button
                      type="button"
                      autoFocus={props.pickerFocus === "files"}
                      onClick={props.selectItems}
                      className="-mx-2 inline-flex min-h-9 items-center gap-2 rounded-xl px-2 text-sm text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground pointer-coarse:min-h-11"
                    >
                      <PlusIcon size={16} />
                      {gt`Add files or folders`}
                    </button>
                  )}
                </div>
              </div>
            )}
            {step === 2 && (
              <>
                <label className="flex flex-col gap-2 text-xs font-medium">
                  {props.space ? <T>Project name</T> : <T>Workspace name</T>}
                  <Input
                    autoFocus
                    aria-label={nameLabel}
                    placeholder={nameLabel}
                    value={props.name}
                    onChange={(event) => props.setName(event.target.value)}
                  />
                  {nameLong && (
                    <span role="alert">
                      <T>Use at most 80 characters for a supervisor name.</T>
                    </span>
                  )}
                  {props.duplicateName && (
                    <span role="alert" className="text-destructive-foreground">
                      {gt`“${{ name: props.name.trim() }}” already exists here`}
                    </span>
                  )}
                </label>
                {!props.space && (
                  <label className="flex flex-col gap-2 text-xs font-medium">
                    <T>Goal (optional)</T>
                    <Textarea
                      rows={2}
                      value={props.goal}
                      placeholder={gt`What would you like to accomplish?`}
                      onChange={(event) => props.setGoal(event.target.value)}
                    />
                    <span className="font-normal text-muted-foreground">
                      <T>
                        This will be a draft in the first conversation. Nothing is sent
                        automatically.
                      </T>
                    </span>
                  </label>
                )}
                <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 rounded-xl border border-border bg-card/60 p-4 text-xs">
                  <dt className="text-muted-foreground">{steps[0].label}</dt>
                  <dd className="truncate">
                    {lead && props.name.trim() ? props.name : steps[0].detail}
                  </dd>
                  <dt className="text-muted-foreground">
                    <T>Runs on</T>
                  </dt>
                  <dd className="truncate">{props.computer}</dd>
                  <dt className="text-muted-foreground">{gt`Working directory`}</dt>
                  <dd className="min-w-0">
                    {sources[source].label}
                    {destination && (
                      <span className="mt-1 flex min-w-0 gap-1 text-muted-foreground">
                        {props.device && <span className="max-w-1/3 truncate">{props.place}</span>}
                        <MiddleTruncate value={destination} />
                      </span>
                    )}
                  </dd>
                </dl>
                {props.items.length > 0 && <WorkspaceSourceList items={props.items} />}
              </>
            )}
          </div>
          {!props.computer && step > 0 && (
            <p role="alert" className="text-xs text-muted-foreground">
              <T>Choose an online computer to continue.</T>
            </p>
          )}
          {props.error &&
            (((
              <p role="alert" className="text-xs wrap-anywhere text-destructive-foreground">
                {pending && !props.space && <T>Workspace created. </T>}
                {props.error}
              </p>
            )))}
          {progress && (
            <p role="status" className="text-xs text-muted-foreground">
              {progress}
            </p>
          )}
        </div>
        <footer
          data-phone-dialog-actions={(undefined)}
          className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-muted/35 px-6 py-3.5"
        >
          {(step > 0) && !pending && (
            <div className="mr-auto">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => props.goTo(step === 2 ? 1 : 0)}
              >
                <T>Back</T>
              </Button>
            </div>
          )}
          {((
            <Button type="button" variant="outline" disabled={busy} onClick={props.close}>
              {pending
                ? gt({ context: "button, closes the dialog" })`Close`
                : (gt`Cancel`)}
            </Button>
          ))}
          <Button
            type="submit"
            disabled={
              busy ||
              !!progress ||
              (step > 0 && !props.ready) ||
              (step === 2 && (!props.name.trim() || nameLong || props.duplicateName))
            }
          >

            {busy && step === 2 ? (
              gt`Creating…`
            ) : pending ? (
              gt`Retry`
            ) : step === 2 ? (
              props.space ? (
                gt`Create project`
              ) : (
                gt`Create workspace`
              )
            ) : (
              <T>Next</T>
            )}
          </Button>
        </footer>
      </div>
    </form>
  );
}
