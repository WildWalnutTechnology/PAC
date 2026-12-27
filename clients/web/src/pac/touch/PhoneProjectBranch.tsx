import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSourceControlWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CloudIcon, GitBranchIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { sanitizeNewRefName, toBranchActionErrorMessage } from "~/components/BranchToolbar.logic";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";

export function PhoneProjectBranch(props: {
  environmentId: EnvironmentId;
  cwd: string;
  current: string;
  close: () => void;
  onChanged: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, cwd } = props;
  const [creating, setCreating] = useState(false);
  const [term, setTerm] = useState("");
  const [choice, setChoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const query = useDebouncedValue(sanitizeNewRefName(term), 160);
  const refs = useEnvironmentQuery(
    creating
      ? null
      : vcsEnvironment.listRefs({
          environmentId,
          input: { cwd, limit: 200, ...(query && { query }) },
        }),
    messages,
  );
  const switchRef = useAtomCommand(vcsEnvironment.switchRef, { reportFailure: false });
  const createRef = useAtomCommand(vcsEnvironment.createRef, { reportFailure: false });
  const refName = creating ? sanitizeNewRefName(term) : choice;
  const submit = async () => {
    if (!refName || busy || !readEnvironmentScope(environmentId, AuthSourceControlWriteScope))
      return;
    setBusy(true);
    setFailure(null);
    const result = creating
      ? await createRef({ environmentId, input: { cwd, refName, switchRef: true } })
      : await switchRef({ environmentId, input: { cwd, refName } });
    setBusy(false);
    if (result._tag === "Success") {
      props.onChanged();
      props.close();
    } else if (!isAtomCommandInterrupted(result)) {
      setFailure(toBranchActionErrorMessage(squashAtomCommandFailure(result), messages));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.close()}>
      <DialogPopup showCloseButton={false} data-phone-branches="">
        <div data-work-safe="" className="flex max-h-[76dvh] flex-col px-5 pt-4">
          <header className="mb-6 flex shrink-0 items-center gap-3">
            <button
              type="button"
              data-pac-phone-circle=""
              aria-label={gt`Cancel`}
              disabled={busy}
              onClick={props.close}
            >
              <XIcon size={20} />
            </button>
            <DialogTitle className="min-w-0 flex-1">
              <span className="block text-center">
                {creating ? gt`Create branch` : gt`Switch branch`}
              </span>
            </DialogTitle>
            <button
              type="button"
              aria-label={gt`Done`}
              data-pac-phone-circle="solid"
              disabled={busy || !refName || refName === props.current}
              className="disabled:opacity-40"
              onClick={() => void submit()}
            >
              <CheckIcon size={22} />
            </button>
          </header>
          <label
            data-work-search-fill=""
            className="mb-4 flex h-12 shrink-0 items-center gap-2 rounded-full px-4"
          >
            {creating ? <GitBranchIcon size={21} /> : <SearchIcon size={21} />}
            <input
              data-work-body=""
              type={creating ? "text" : "search"}
              className="min-w-0 flex-1 bg-transparent outline-none"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={term}
              aria-label={creating ? gt`Branch name` : gt`Search branches`}
              placeholder={creating ? gt`Branch name` : gt`Search branches`}
              disabled={busy}
              onChange={(event) => {
                setTerm(event.currentTarget.value);
                setChoice(null);
                setFailure(null);
              }}
            />
          </label>
          {failure && (
            <p role="alert" className="mb-3 text-sm wrap-anywhere text-destructive">
              {failure}
            </p>
          )}
          {!creating && (
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              {refs.error ? (
                <button
                  type="button"
                  className="min-h-11 text-sm text-(--pac-touch-blue)"
                  onClick={refs.refresh}
                >
                  {refs.error} · {gt`Retry`}
                </button>
              ) : refs.isPending ? (
                <p role="status">{gt`Loading…`}</p>
              ) : (
                !refs.data?.refs?.length && <p role="status">{gt`No branches found`}</p>
              )}
              {([false, true] as const).map((remote) => {
                const rows = refs.data?.refs?.filter((ref) => Boolean(ref.isRemote) === remote);
                if (!rows?.length) return null;
                const Icon = remote ? CloudIcon : GitBranchIcon;
                return (
                  <section key={remote ? "remote" : "local"} className="mt-5">
                    <h2 className="mb-2 ms-3 text-sm text-muted-foreground">
                      {remote ? gt`Remote branches` : gt`Local branches`}
                    </h2>
                    <div className="divide-y divide-border rounded-3xl bg-(--pac-touch-sheet) px-4">
                      {rows.map((ref) => {
                        const selected = (choice ?? props.current) === ref.name;
                        return (
                          <button
                            type="button"
                            key={ref.name}
                            aria-pressed={selected}
                            disabled={busy || Boolean(ref.worktreePath && !ref.current)}
                            data-work-body=""
                            className="flex min-h-13 w-full items-center gap-3 text-start disabled:opacity-50"
                            onClick={() => {
                              setChoice(ref.name);
                              setFailure(null);
                            }}
                          >
                            <Icon size={19} />
                            <span className="min-w-0 flex-1 truncate">{ref.name}</span>
                            {selected && (
                              <CheckIcon size={20} className="text-(--pac-touch-blue)" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
              {refs.data?.nextCursor != null && (
                <p className="mt-4 text-sm text-muted-foreground">{gt`Search to narrow results`}</p>
              )}
              <button
                type="button"
                data-work-body=""
                disabled={busy}
                className="my-7 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-(--pac-touch-sheet)"
                onClick={() => {
                  setCreating(true);
                  setFailure(null);
                }}
              >
                <PlusIcon size={19} />
                {gt`Create branch`}
              </button>
            </div>
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
