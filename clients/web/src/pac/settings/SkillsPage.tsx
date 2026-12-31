import { trackDesktopSubmission } from "../submissionAnalytics";
import {
  CAPABILITY_PACKS,
  MCP_SERVER_PRESETS,
  MEMORY_API,
  type SkillInfo,
  type SkillListReport,
  type SkillUpdateReview,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ExtensionIcon } from "./ExtensionIcon";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";

import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import { DiscoverButton } from "../memory/DiscoverButton";
import { HarnessSkills } from "./HarnessAdded";
import { skillImportBody, skillOrigin, visibleSkills, type SkillFilter } from "./data.logic";
import type { PacSettingsPageProps } from "./index";
import { InlineError, PillButton, ScopeTag, Segmented, SettingsNote, SettingsPageBody } from "./ui";

/** 技能 (09 · 9.7): packaged ways of working, from pac-skills/ and your own, as folders in ~/.pac/skills. */
export default function SkillsPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const skills = usePacResource<SkillListReport>(MEMORY_API.skills, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const [filter, setFilter] = useState<SkillFilter>("all");
  const [installing, setInstalling] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const api = usePacApi();
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<unknown>(null);
  const registry = skills.data?.registry;
  const all = skills.data?.skills ?? [];
  const shown = visibleSkills(all, filter);
  const unavailable = skills.data === undefined && skills.error !== null;

  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings section" })`Skills`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      actions={
        <>
          <DiscoverButton kind="skill" />
          <PillButton disabled={unavailable} onClick={() => setInstalling(true)}>
            <PlusIcon />
            <T>Install skill</T>
          </PillButton>
        </>
      }
    >
      <div className="flex flex-col">
        <div
          data-pac-settings-title=""
          className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/6 pb-3"
        >
          <h2 className="text-lg font-semibold leading-6.5">
            {gt`Installed · ${{ count: all.length }}`}
          </h2>
          <Segmented
            label={gt`Show`}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: gt`All` },
              { value: "enabled", label: gt`On` },
              { value: "disabled", label: gt`Off` },
            ]}
          />
        </div>
        {shown.map((skill) => {
          const id = `${skill.shared ? "s" : "u"}:${skill.name}`;
          return (
            <SkillRow
              key={id}
              skill={skill}
              open={open === id}
              onToggleOpen={() => setOpen(open === id ? null : id)}
              onChanged={skills.reload}
            />
          );
        })}
        {skills.data && shown.length === 0 ? (
          <div className="mt-3 flex flex-col items-center gap-3 rounded-pac-card border border-dashed border-foreground/12 px-5 py-8 text-center">
            <p className="text-sm text-muted-foreground">
              {all.length === 0 ? (
                <T>
                  No skills installed yet. Install a skill from a Git repository or paste a SKILL.md
                  file to teach Agents reusable workflows.
                </T>
              ) : (
                <T>No skills match this filter.</T>
              )}
            </p>
          </div>
        ) : null}
        <InlineError error={skills.error} />
      </div>
      {registry ? (
        <div className="flex flex-col gap-2 text-sm text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <span>{gt`AIOS shared skills · ${{ count: registry.linked.length }} Agent links`}</span>
            <PillButton
              disabled={syncing || !api}
              onClick={async () => {
                if (!api) return;
                setSyncing(true);
                setSyncError(null);
                try {
                  await api.post("/pac/memory/skills/registry", { action: "sync" });
                  skills.reload();
                } catch (error) {
                  setSyncError(error);
                } finally {
                  setSyncing(false);
                }
              }}
            >
              <T>Sync Agent links</T>
            </PillButton>
          </div>
          {registry.conflicts.length ? (
            <p className="break-all">
              <T>Name conflicts · existing files kept</T> {registry.conflicts.join(", ")}
            </p>
          ) : null}
          {registry.missing.length ? (
            <p className="break-all">
              <T>Missing links</T> {registry.missing.join(", ")}
            </p>
          ) : null}
          {registry.unavailable.length ? (
            <p>
              <T>Unavailable</T>{" "}
              {registry.unavailable
                .map((source) => {
                  const issue = registry.rootIssues?.[source];
                  if (issue === "external-link")
                    return gt`${{ source }} (linked to another folder)`;
                  if (issue === "unresolved-link")
                    return gt`${{ source }} (link target unavailable)`;
                  return source;
                })
                .join(", ")}
            </p>
          ) : null}
          <InlineError error={syncError} />
        </div>
      ) : null}
      <HarnessSkills
        pacNames={new Set(all.map((skill) => skill.name))}
        state={filter}
        onPublished={registry ? skills.reload : undefined}
      />
      {installing ? (
        <InstallSkillDialog
          report={skills.data}
          reportError={skills.error}
          onClose={() => setInstalling(false)}
          onInstalled={() => {
            setInstalling(false);
            skills.reload();
          }}
        />
      ) : null}
    </SettingsPageBody>
  );
}

function SkillRow(props: {
  readonly skill: SkillInfo;
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { skill } = props;
  const [removing, setRemoving] = useState(false);
  const origin = { builtin: gt`Built in`, shared: gt`Shared`, mine: gt`Made by you` }[
    skillOrigin(skill)
  ];
  const act = async (request: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await request();
      props.onChanged();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  // A guide a capability installed goes with it: removing it here would leave the capability broken.
  const pack = skill.shared
    ? CAPABILITY_PACKS.find((entry) => entry.skill === skill.name)
    : undefined;
  const capability = pack
    ? (MCP_SERVER_PRESETS.find((entry) => entry.id === pack.id)?.title ?? pack.id)
    : undefined;
  // 更新: the first press only fetches and shows what would change; applying it names that version.
  const [review, setReview] = useState<SkillUpdateReview | "current" | null>(null);
  const update = (confirm?: string) =>
    act(async () => {
      const result = await api!.post<SkillInfo | { review: SkillUpdateReview }>(
        MEMORY_API.skillUpdate(skill.name),
        { shared: skill.shared, ...(confirm ? { confirm } : {}) },
      );
      if (!("review" in result)) return setReview(null);
      const { added, changed, removed } = result.review;
      setReview(added.length + changed.length + removed.length === 0 ? "current" : result.review);
    });
  return (
    <div data-pac-settings-row="" className="border-b border-foreground/6">
      <div className="flex min-h-[64px] items-center gap-4 py-3">
        <ExtensionIcon kind="skill" id={skill.name} size="row" />
        <button
          type="button"
          aria-expanded={props.open}
          onClick={props.onToggleOpen}
          className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="text-sm font-medium text-foreground">{skill.name}</span>
          <span className="line-clamp-2 text-sm leading-5.5 text-muted-foreground">
            {skill.description}
          </span>
        </button>
        <span className="text-xs text-muted-foreground">{origin}</span>
        <Switch
          size="pac"
          checked={skill.enabled}
          disabled={busy || api === null}
          onCheckedChange={(enabled) =>
            void act(() =>
              api!.put(MEMORY_API.skillState(skill.name), { enabled, shared: skill.shared }),
            )
          }
          aria-label={gt`Turn ${{ name: skill.name }} on or off`}
        />
      </div>
      {props.open ? (
        <div className="flex flex-col gap-2 pb-3 @sm:pl-12 text-sm leading-5.5 text-muted-foreground">
          {skill.uri ? <span className="break-all font-mono">{skill.uri}</span> : null}
          {skill.requires && skill.requires.length > 0 ? (
            <span>{gt`Needs tools: ${{ tools: skill.requires.join(", ") }}`}</span>
          ) : null}
          {skill.missingTools && skill.missingTools.length > 0 ? (
            <span className="text-warning">
              {gt`Not available right now: ${{ tools: skill.missingTools.join(", ") }}`}
            </span>
          ) : null}
          {skill.git ? <span className="break-all font-mono">{skill.git}</span> : null}
          {capability ? (
            <span>{gt`The guide of the ${{ name: capability }} capability. Remove the capability in the App Center to remove it.`}</span>
          ) : null}
          {!skill.builtin && !capability ? (
            <div className="flex flex-wrap gap-2">
              {skill.git && skill.enabled ? (
                <PillButton disabled={busy} onClick={() => void update()}>
                  {gt({
                    context: "verb, fetches an installed skill again from its Git address",
                  })`Update`}
                </PillButton>
              ) : null}
              <PillButton tone="danger" disabled={busy || !api} onClick={() => setRemoving(true)}>
                <T>Remove</T>
              </PillButton>
              <Dialog open={removing} onOpenChange={setRemoving}>
                <DialogPopup data-pac-task-dialog="" className="max-w-lg">
                  <DialogHeader>
                    <DialogTitle>{gt`Remove ${{ name: skill.name }}?`}</DialogTitle>
                    <DialogDescription>
                      {skill.shared
                        ? gt`This permanently deletes the shared skill and its files for all Agents on this computer.`
                        : gt`This permanently deletes this skill and its files from this computer.`}
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setRemoving(false)}>
                      <T>Cancel</T>
                    </Button>
                    <Button
                      variant="destructive"
                      disabled={busy || !api}
                      onClick={() => {
                        if (!api || busy) return;
                        setRemoving(false);
                        void act(() =>
                          api.delete(MEMORY_API.skill(skill.name), {
                            query: { shared: skill.shared ? "1" : "0" },
                          }),
                        );
                      }}
                    >
                      <T>Remove</T>
                    </Button>
                  </DialogFooter>
                </DialogPopup>
              </Dialog>
            </div>
          ) : null}
          {review === "current" ? (
            <span>
              <T>Already up to date.</T>
            </span>
          ) : review ? (
            <div className="flex flex-col gap-2 rounded-lg border border-foreground/8 p-3">
              <span className="text-foreground">
                <T>
                  Review what this update changes before applying it. A skill's files are
                  instructions your Agents follow.
                </T>
              </span>
              {review.added.length > 0 ? (
                <span className="break-all">{gt`Added: ${{ files: review.added.join(", ") }}`}</span>
              ) : null}
              {review.changed.length > 0 ? (
                <span className="break-all">
                  {gt`Changed: ${{ files: review.changed.join(", ") }}`}
                </span>
              ) : null}
              {review.removed.length > 0 ? (
                <span className="break-all">
                  {gt`Removed: ${{ files: review.removed.join(", ") }}`}
                </span>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <PillButton disabled={busy} onClick={() => void update(review.version)}>
                  <T>Apply update</T>
                </PillButton>
                <PillButton disabled={busy} onClick={() => setReview(null)}>
                  <T>Cancel</T>
                </PillButton>
              </div>
            </div>
          ) : null}
          <InlineError error={error} />
        </div>
      ) : error ? (
        <InlineError error={error} />
      ) : null}
    </div>
  );
}

export function InstallSkillDialog(props: {
  readonly initialGit?: string;
  readonly report: SkillListReport | undefined;
  readonly reportError: unknown;
  readonly onClose: () => void;
  readonly onInstalled: (name: string) => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const [text, setText] = useState(props.initialGit ?? "");
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const source = skillImportBody(text, shared);
  const needsFolders =
    source && "git" in source && /^https:\/\/github\.com\/[^/]+\/[^/]+\/tree\//iu.test(source.git);
  const body = needsFolders && !props.report?.githubFolders ? null : source;
  const install = async () => {
    if (api === null || body === null) return;
    setBusy(true);
    setError(null);
    try {
      const installed = await trackDesktopSubmission(api, "skill_install", () =>
        api.post<SkillInfo>(MEMORY_API.skills, body),
      );
      props.onInstalled(installed.name);
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogPopup data-pac-task-dialog="" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Install a skill</T>
          </DialogTitle>
          <DialogDescription>
            {props.initialGit
              ? gt`Only the selected skill and its files will be installed.`
              : gt`Paste SKILL.md content, an HTTPS Git URL or a GitHub folder that contains SKILL.md.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div>
              <ScopeTag scope="computer" computer={computer} />
            </div>
            <textarea
              aria-label={gt`Paste SKILL.md here, or a git address`}
              value={text}
              readOnly={props.initialGit !== undefined}
              disabled={busy}
              rows={props.initialGit ? 3 : 8}
              onChange={(event) => setText(event.target.value)}
              placeholder={gt`Paste SKILL.md here, or a git address`}
              className="w-full resize-y rounded-2xl border border-input bg-background p-3 font-mono text-sm leading-5.5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
            {needsFolders && !props.report ? (
              props.reportError ? (
                <InlineError error={props.reportError} />
              ) : (
                <SettingsNote>{gt`Checking whether this computer supports GitHub folders…`}</SettingsNote>
              )
            ) : needsFolders && !props.report?.githubFolders ? (
              <SettingsNote
                boxed
              >{gt`Update ACO to install a single skill from a GitHub folder.`}</SettingsNote>
            ) : body && "git" in body ? (
              <SettingsNote>{gt`Review the repository before installing. A skill can include instructions and scripts for Agents.`}</SettingsNote>
            ) : text.trim() && !source ? (
              <SettingsNote>{gt`Use an HTTPS Git URL without credentials, query parameters or a fragment.`}</SettingsNote>
            ) : null}
            <label className="flex min-h-8 items-center gap-2 text-sm leading-5.5 text-muted-foreground">
              <Checkbox
                checked={shared}
                disabled={busy}
                onCheckedChange={(checked) => setShared(checked === true)}
              />
              <T>Share with every Agent and Bot on this computer</T>
            </label>
            <InlineError error={error} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={busy || body === null || api === null} onClick={() => void install()}>
            {busy ? <Spinner size="sm" /> : null}
            <T>Install</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
