
import { trackSubmission } from "../submissionAnalytics";
import { useRouter } from "@tanstack/react-router";
import { pacPagePath } from "../pages.logic";
import { toastManager } from "~/components/ui/toast";
import {
  SPACE,
  type SpaceDetail,
  type SpaceInvite,
  type SpaceInviteRole,
  type SpaceRole,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { UsersRoundIcon, UserPlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";

import type { PacApi } from "../api";
import { SpaceAvatarStack, SpaceMemberAvatar, useCurrentSpaceAccount } from "./SpaceAvatarStack";

function SpaceRoleLabel({ role }: { readonly role: SpaceRole }) {
  const gt = useGT();
  return role === "owner" ? gt`Owner` : role === "editor" ? gt`Can edit` : gt`Can view`;
}

export function SpaceMembers(props: {
  readonly space: SpaceDetail | undefined;
  readonly touch?: boolean;
  readonly phone?: boolean;
  readonly hideTrigger?: boolean;
  readonly emptyProject: boolean;
  readonly isShared?: boolean | undefined;
  readonly ensureSpace: () => Promise<SpaceDetail>;
  readonly api: PacApi;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onChange: () => void;
}) {
  const gt = useGT();
  const account = useCurrentSpaceAccount();
  const [role, setRole] = useState<SpaceInviteRole>("viewer");
  const [code, setCode] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  function chooseRole(value: string | null) {
    if ((value === "editor" || value === "viewer") && value !== role) {
      setRole(value);
      setCode(null);
      setCopied(false);
      setError(null);
    }
  }
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { space, api } = props;
  const owner = space?.role === "owner" || props.emptyProject;
  const members =
    space?.members ??
    (props.emptyProject
      ? [{ id: "self", name: account?.name || gt`You`, role: "owner" as const }]
      : []);
  const selfMemberId = space?.memberId ?? (props.emptyProject ? "self" : undefined);
  // Closing the dialog resets the role to viewer. A late editor invite must
  // never appear under that new selection, even when the project is unchanged.
  const generation = useRef(0);
  const operate = (operation: (current: () => boolean) => Promise<void>) => {
    if (busy) return;
    const started = ++generation.current;
    const current = () => generation.current === started;
    setBusy(true);
    setError(null);
    void operation(current)
      .catch((failure: unknown) => {
        if (current()) setError(String(failure));
      })
      .finally(() => {
        if (current()) setBusy(false);
      });
  };
  return (
    <Dialog
      {...(props.open !== undefined ? { open: props.open } : {})}
      onOpenChange={(open) => {
        props.onOpenChange?.(open);
        if (!open) {
          generation.current++;
          setBusy(false);
          setRole("viewer");
          setRemoving(null);
          setCode(null);
          setCopied(false);
          setError(null);
        }
      }}
    >
      {!props.hideTrigger && (
        <DialogTrigger
          render={
            <button
              type="button"
              data-pac-phone-circle={props.phone ? "" : undefined}
              aria-label={gt`Space members`}
              className={
                props.touch
                  ? "grid size-11 place-items-center rounded-full"
                  : "inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-border bg-card pr-3 pl-1.5 text-xs text-foreground outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              }
            />
          }
        >
          {!props.touch && (
            <SpaceAvatarStack
              members={space?.members}
              selfMemberId={selfMemberId}
              isShared={props.isShared}
              size="md"
              maxVisible={3}
            />
          )}
          {props.phone ? (
            <UsersRoundIcon size={22} />
          ) : (
            <UserPlusIcon size={16} aria-hidden className="text-muted-foreground" />
          )}
        </DialogTrigger>
      )}
      <DialogPopup
        data-pac-task-dialog=""
        variant="solid"
        data-pac-members={props.touch ? "touch" : undefined}
        className={cn(
          "overflow-hidden [&>button]:end-4 [&>button]:top-4 [&>button]:z-20",
          owner ? "sm:max-w-[600px]" : "sm:max-w-md",
        )}
      >
        <div
          data-pac-members-body=""
          className={cn(
            "grid min-h-0 overflow-y-auto overscroll-contain",
            owner && "sm:grid-cols-[224px_minmax(0,1fr)]",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 flex-col gap-4 p-5 sm:p-6",
              owner ? "bg-muted/50 sm:border-e" : "pb-0 sm:pb-0",
            )}
          >
            <DialogTitle
              className={owner ? "max-sm:me-8" : "me-8"}
            >{gt`Space members`}</DialogTitle>
            {owner && (
              <>
                <form
                  data-pac-space-invite=""
                  className="flex flex-col gap-3 [&_button]:h-9 [&_[data-slot=select-trigger]]:rounded-full"
                  onSubmit={(event) => {
                    event.preventDefault();
                    operate(async (current) => {
                      const target = space ?? (await props.ensureSpace());
                      const invitation = await api.post<SpaceInvite>(SPACE.invites(target.id), {
                        role,
                      });
                      props.onChange();
                      if (current()) {
                        setCode(invitation.code);
                        setCopied(false);
                      }
                    });
                  }}
                >
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <span className="text-sm font-medium">{gt`Invite access`}</span>
                    {props.touch ? (
                      <div data-pac-touch-segments="" role="group" aria-label={gt`Invite access`}>
                        {(["viewer", "editor"] as const).map((entry) => (
                          <button
                            type="button"
                            key={entry}
                            aria-pressed={role === entry}
                            disabled={busy}
                            onClick={() => chooseRole(entry)}
                          >
                            <SpaceRoleLabel role={entry} />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <Select value={role} disabled={busy} onValueChange={chooseRole}>
                        <SelectTrigger aria-label={gt`Invite access`} className="w-full">
                          <SelectValue>
                            <SpaceRoleLabel role={role} />
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup alignItemWithTrigger={false}>
                          <SelectItem value="viewer">{gt`Can view`}</SelectItem>
                          <SelectItem value="editor">{gt`Can edit`}</SelectItem>
                        </SelectPopup>
                      </Select>
                    )}
                  </div>
                  <Button size="sm" type="submit" disabled={busy}>
                    {gt`Create invite`}
                  </Button>
                </form>
                {code && (
                  <div className="flex min-w-0 flex-col gap-2">
                    <Input aria-label={gt`Invite code`} value={code} readOnly className="min-w-0" />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        operate(async (current) => {
                          await navigator.clipboard.writeText(code);
                          if (current()) setCopied(true);
                        })
                      }
                    >
                      {copied ? gt`Copied` : gt`Copy`}
                    </Button>
                  </div>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-xs wrap-anywhere text-pac-bad-text">
                {error}
              </p>
            )}
          </div>
          <div data-pac-member-list="" className="flex min-w-0 flex-col gap-3 p-5 sm:p-6">
            <DialogDescription className="me-8 flex items-center">
              {props.touch && space && (
                <strong className="me-auto truncate pe-2 text-foreground">{space.name}</strong>
              )}
              {gt`${{ count: members.length }} members`}
            </DialogDescription>
            {members.length > 0 && (
              <ul className="min-h-0 max-h-[min(54dvh,360px)] overflow-y-auto overscroll-contain">
                {members.map((member) => (
                  <li
                    key={member.id}
                    className="flex min-h-12 items-center gap-2.5 rounded-lg py-2"
                  >
                    <SpaceMemberAvatar member={member} isSelf={member.id === selfMemberId} />
                    <span className="min-w-0 flex-1 wrap-anywhere text-sm text-foreground">
                      {props.touch && member.id === selfMemberId ? gt`You` : member.name}
                    </span>
                    <span className="inline-flex min-h-6 shrink-0 items-center rounded-full bg-foreground/5 px-2.5 text-xs text-pac-muted">
                      <SpaceRoleLabel role={member.role} />
                    </span>
                    {space &&
                      owner &&
                      member.role !== "owner" &&
                      (props.touch && removing !== member.id ? (
                        <Button
                          size="xs"
                          variant="ghost-destructive"
                          disabled={busy}
                          onClick={() => setRemoving(member.id)}
                        >{gt`Remove`}</Button>
                      ) : (
                        <div className="flex items-center gap-1">
                          {props.touch && (
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setRemoving(null)}
                            >
                              {(gt`Cancel`)}
                            </Button>
                          )}
                          <Button
                            size="xs"
                            variant="ghost-destructive"
                            disabled={busy}
                            onClick={() =>
                              operate(async (current) => {
                                await api.request("DELETE", SPACE.member(space.id, member.id));
                                if (current()) setRemoving(null);
                                props.onChange();
                              })
                            }
                          >
                            {props.touch ? gt`Confirm` : gt`Remove`}
                          </Button>
                        </div>
                      ))}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

export function JoinSpaceDialog({
  api,
  ownerName,
  onJoined,
  onClose,
}: {
  api: PacApi;
  ownerName: string;
  onJoined: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const [inviteCodeInput, setInviteCodeInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(false);
  const handleJoin = async () => {
    const value = inviteCodeInput.trim();
    if (!value || submitting) return;
    const location = router.state.location;
    setSubmitting(true);
    try {
      const joined = await trackSubmission(api, "space_join", () =>
        api.post<SpaceDetail>(SPACE.join, {
          code: value,
          memberName: ownerName,
        }),
      );
      if (mounted.current && router.state.location === location) {
        onJoined();
        void router.navigate({ to: pacPagePath("space", joined.id), search: {} });
      }
    } catch (error) {
      if (!mounted.current) return;
      toastManager.add({
        type: "error",
        title: gt`Could not join Space`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup data-pac-join="" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Join Space`}</DialogTitle>
          <DialogDescription>
            {gt`Enter the invitation code shared by the space owner.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel
          ref={(node) => {
            mounted.current = !!node;
          }}
        >
          <Input
            value={inviteCodeInput}
            onChange={(e) => setInviteCodeInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleJoin();
              }
            }}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label={gt`Invite code`}
            placeholder={gt`Invite code`}
          />
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {(gt`Cancel`)}
          </Button>
          <Button
            type="button"
            disabled={submitting || !inviteCodeInput.trim()}
            onClick={() => void handleJoin()}
          >
            {gt`Join`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
