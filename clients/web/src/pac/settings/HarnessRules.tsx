import {
  HARNESS,
  PAC_HARNESS_ACTIONS,
  type PacActionLevel,
  type PacClaudePermissions,
  type PacHarnessAction,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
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
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

import { usePacApi, usePacResource } from "../usePacApi";
import { InlineError, PacSelect, PillButton, SettingsLine, SettingsNote } from "./ui";

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** 按操作设定 and 命令清单 for Claude Code, written into its own permission rules. */
export function ClaudeRules() {
  const gt = useGT();
  const api = usePacApi();
  const rules = usePacResource<PacClaudePermissions>(HARNESS.claudePermissions);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const data = rules.data;
  const save = async (patch: Partial<PacClaudePermissions>) => {
    if (api === null) return false;
    setError(null);
    try {
      await api.put(HARNESS.claudePermissions, patch);
      rules.reload();
      return true;
    } catch (cause) {
      setError(cause);
      return false;
    }
  };
  const levels: ReadonlyArray<{ value: PacActionLevel; label: string }> = [
    { value: "default", label: gt`By session mode` },
    {
      value: "allow",
      label: gt({ context: "permission level: allowed without asking" })`Automatic`,
    },
    { value: "ask", label: gt`Ask me first` },
    { value: "deny", label: gt`Never` },
  ];
  const titles: Record<PacHarnessAction, string> = {
    command: gt`Run commands`,
    files: gt`Change files`,
    network: gt`Use the network`,
  };
  return (
    <>
      {PAC_HARNESS_ACTIONS.map((action) => (
        <SettingsLine
          key={action}
          title={titles[action]}
          description={
            action === "files" && data && data.directories.length > 0
              ? gt`Also writable: ${{ folders: data.directories.join(", ") }}`
              : action === "network"
                ? gt`Web pages and web search.`
                : undefined
          }
          control={
            <PacSelect
              label={titles[action]}
              width={150}
              disabled={!data || api === null}
              value={data?.actions[action] ?? "default"}
              options={levels}
              onChange={(level) => void save({ actions: { ...data!.actions, [action]: level } })}
            />
          }
        />
      ))}
      <SettingsLine
        title={gt`Command list`}
        description={
          data
            ? gt`${{ allow: data.commands.allow.length }} allowed · ${{ deny: data.commands.deny.length }} blocked${{
                example:
                  data.commands.deny.length > 0
                    ? gt`, e.g. ${{ commands: data.commands.deny.slice(0, 2).join(", ") }}`
                    : "",
              }}`
            : gt`Commands that always run, or never.`
        }
        control={
          <PillButton disabled={!data} onClick={() => setEditing(true)}>
            <T>Edit list</T>
          </PillButton>
        }
      />
      <SettingsNote>
        <T>
          Saved as Claude Code's own permission rules on this computer. Blocked commands stay
          blocked in every mode.
        </T>
      </SettingsNote>
      <InlineError error={error ?? rules.error} />
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogPopup data-pac-task-dialog="" className="max-w-lg">
          {editing && data ? (
            <CommandListForm
              initial={data}
              onSave={async (patch) => {
                if (await save(patch)) setEditing(false);
              }}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function CommandListForm(props: {
  readonly initial: PacClaudePermissions;
  readonly onSave: (patch: Partial<PacClaudePermissions>) => Promise<void>;
}) {
  const gt = useGT();
  const [allow, setAllow] = useState(props.initial.commands.allow.join("\n"));
  const [deny, setDeny] = useState(props.initial.commands.deny.join("\n"));
  const [directories, setDirectories] = useState(props.initial.directories.join("\n"));
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void props
          .onSave({
            commands: { allow: lines(allow), deny: lines(deny) },
            directories: lines(directories),
          })
          .finally(() => setBusy(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{gt`Command list`}</DialogTitle>
        <DialogDescription>
          {gt`One command per line; it matches everything that starts with it.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium">{gt`Always allowed`}</span>
          <Textarea
            variant="code"
            rows={4}
            value={allow}
            onChange={(event) => setAllow(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium">{gt`Never allowed`}</span>
          <Textarea
            variant="code"
            rows={4}
            value={deny}
            onChange={(event) => setDeny(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium">
            {gt`Folders outside the project it may change`}
          </span>
          <Textarea
            variant="code"
            rows={2}
            value={directories}
            onChange={(event) => setDirectories(event.target.value)}
          />
        </label>
      </DialogPanel>
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {busy ? <Spinner size="sm" /> : null}
          <T>Save</T>
        </Button>
      </DialogFooter>
    </form>
  );
}
