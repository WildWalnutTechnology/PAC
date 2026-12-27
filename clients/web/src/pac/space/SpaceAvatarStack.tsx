import type { SpaceMember } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import { AccountAvatar } from "../account/AccountAvatar";
import { usePacSnapshot } from "../account/pacAccountStore";
import { pacAccountOf, type PacAccount } from "../shell/accountBridge";

export function useCurrentSpaceAccount(): Pick<PacAccount, "name" | "email" | "avatar"> | null {
  const snapshot = usePacSnapshot();
  return pacAccountOf(snapshot);
}

function memberInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0]?.toUpperCase() ?? "?";
}

function CollaboratorAvatarChip(props: {
  readonly member: SpaceMember;
  readonly isSelf: boolean;
  readonly account: Pick<PacAccount, "name" | "email" | "avatar"> | null;
  readonly sizeClass: string;
}) {
  if (props.isSelf) {
    return (
      <AccountAvatar
        account={
          props.account ?? {
            name: props.member.name,
            email: "",
            avatar: props.member.avatar ?? null,
          }
        }
        className={props.sizeClass}
      />
    );
  }
  const picture = props.member.avatar?.trim() || null;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-sidebar-foreground/12 bg-muted font-medium text-foreground",
        props.sizeClass,
      )}
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          className="size-full object-cover"
        />
      ) : (
        memberInitial(props.member.name)
      )}
    </span>
  );
}

/**
 * Renders the signed-in user's real avatar stacked with any invited Space collaborators.
 * Always leads with the user's own avatar so every project/space clearly represents "You + collaborators".
 */
export function SpaceAvatarStack(props: {
  readonly members?: readonly SpaceMember[] | undefined;
  readonly selfMemberId?: string | undefined;
  readonly isShared?: boolean | undefined;
  readonly size?: "xs" | "sm" | "md";
  readonly maxVisible?: number;
  readonly showNames?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const account = useCurrentSpaceAccount();
  if (!PAC_SPACE_COLLABORATION_ENABLED) return null;
  const size = props.size ?? "sm";
  const maxVisible = props.maxVisible ?? 4;
  const sizeClass =
    size === "xs" ? "size-5 text-2xs" : size === "md" ? "size-7 text-xs" : "size-6 text-2xs";

  const rawMembers = props.members ?? [];
  const selfName = account?.name || gt`You`;

  const resolved: Array<{ readonly member: SpaceMember; readonly isSelf: boolean }> =
    rawMembers.length > 0
      ? rawMembers
          .map((member) => {
            const isSelf =
              props.selfMemberId !== undefined
                ? member.id === props.selfMemberId
                : !props.isShared && member.role === "owner";
            return { member, isSelf };
          })
          .toSorted((left, right) => Number(right.isSelf) - Number(left.isSelf))
      : [{ member: { id: "self", name: selfName, role: "owner" }, isSelf: true }];

  const visible = resolved.slice(0, maxVisible);
  const overflow = Math.max(0, resolved.length - visible.length);

  return (
    <span
      data-pac-collaborator-stack={resolved.length}
      className={cn("inline-flex items-center", props.className)}
    >
      <span className="inline-flex items-center">
        {visible.map((item, offset) => (
          <span
            key={item.member.id}
            data-pac-avatar-ring=""
            className={cn("inline-flex rounded-full", offset > 0 && "-ml-1.5")}
          >
            <CollaboratorAvatarChip
              member={item.member}
              isSelf={item.isSelf}
              account={account}
              sizeClass={sizeClass}
            />
          </span>
        ))}
        {overflow > 0 ? (
          <span
            data-pac-avatar-ring=""
            className={cn(
              "-ml-1.5 inline-flex items-center justify-center rounded-full border border-border bg-muted font-medium text-muted-foreground tabular-nums",
              sizeClass,
            )}
          >
            +{overflow}
          </span>
        ) : null}
      </span>
      {props.showNames ? (
        <span className="ml-2 truncate text-xs text-muted-foreground">
          {resolved.length === 1
            ? resolved[0]!.member.name
            : gt`${{ count: resolved.length }} collaborators`}
        </span>
      ) : null}
    </span>
  );
}

/** Single collaborator avatar for member rows in dialogs and sidebars. */
export function SpaceMemberAvatar(props: {
  readonly member: SpaceMember;
  readonly isSelf: boolean;
  readonly sizeClass?: string;
}) {
  const account = useCurrentSpaceAccount();
  return (
    <CollaboratorAvatarChip
      member={props.member}
      isSelf={props.isSelf}
      account={account}
      sizeClass={props.sizeClass ?? "size-7 text-xs"}
    />
  );
}
