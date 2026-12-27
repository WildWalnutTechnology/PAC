import { UserRoundIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { pacAccountInitial, type PacAccount } from "../shell/accountBridge";

/** The account's own picture; its initial when it has none or the picture cannot be read. */
export function AccountAvatar(props: {
  readonly account: Pick<PacAccount, "name" | "email" | "avatar"> | null;
  readonly className: string;
}) {
  const { account } = props;
  const [failed, setFailed] = useState<string | null>(null);
  const picture = account?.avatar?.trim() || null;
  const initial = pacAccountInitial(account);
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-sidebar-foreground/12 bg-sidebar-control-surface text-sidebar-foreground",
        props.className,
      )}
    >
      {picture !== null && failed !== picture ? (
        <img
          src={picture}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setFailed(picture)}
        />
      ) : (
        (initial ?? (
          <UserRoundIcon aria-hidden size={16} className="text-sidebar-muted-foreground" />
        ))
      )}
    </span>
  );
}
