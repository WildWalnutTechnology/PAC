import { T, useGT } from "gt-react";
import { ChevronUpIcon, LogOutIcon } from "lucide-react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";

import type { PacAccount } from "../shell/accountBridge";
import { AccountAvatar } from "./AccountAvatar";

export function SetupAccountDetails(props: {
  readonly compact?: boolean;
  readonly account: Pick<PacAccount, "name" | "email" | "avatar"> | null;
  readonly onSignOut: () => void;
}) {
  const gt = useGT();
  const email = props.account?.email?.trim();

  return (
    <div
      className={
        props.compact
          ? "flex min-w-0"
          : "flex shrink-0 justify-center px-6 pt-3 pb-10 [@media(max-height:620px)]:pb-6"
      }
    >
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              aria-label={email || gt`Account`}
              className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-full px-2 text-xs text-pac-muted outline-none hover:bg-pac-fg/8 hover:text-pac-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            />
          }
        >
          <AccountAvatar account={props.account} className="size-8 text-xs" />
          {email ? <span className="truncate">{email}</span> : null}
          <ChevronUpIcon aria-hidden className="size-3.5 shrink-0" />
        </MenuTrigger>
        <MenuPopup side="top">
          <MenuItem onClick={props.onSignOut}>
            <LogOutIcon aria-hidden />
            <T>Sign out</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
