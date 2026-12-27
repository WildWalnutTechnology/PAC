import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { PAC_SPACE_NAME, usePacSpaceEnabled } from "../spaceFeature";
import { pacPagePath } from "../pages.logic";
import { ThemedRailIcon } from "../themes/ThemeIconImage";
import { PacAccountMenu } from "./PacAccountMenu";
import { ApplicationsIcon, ComputerLinkIcon, SpaceIcon } from "./icons";

function HeaderButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      onClick={props.onClick}
      className="grid size-11 shrink-0 place-items-center rounded-xl text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:bg-foreground/8 motion-reduce:transition-none"
    >
      {props.children}
    </button>
  );
}

/**
 * The top of the phone's Desktop tab (docs/design/23, prototypes/mobile-app.html): the page title,
 * then what the Mac App keeps in its icon rail — computers, Applications, Space, and the account menu
 * with Settings.
 */
export function PacPhoneDesktopHeader({ onReturn }: { readonly onReturn: () => void }) {
  const gt = useGT();
  const router = useRouter();
  // Like the Mac App's rail, Space shows only while the feature is on.
  const spaceEnabled = usePacSpaceEnabled();
  const go = (to: string) => void router.navigate({ to });
  return (
    <header
      data-pac-phone-desktop-header=""
      className="relative z-10 flex h-14 shrink-0 items-center gap-1 px-4"
    >
      <HeaderButton label={gt`Home`} onClick={onReturn}>
        <ChevronLeftIcon size={22} />
      </HeaderButton>
      <h1 className="min-w-0 flex-1 truncate text-pac-mobile-heading font-bold text-foreground">
        {gt({ context: "PAC phone tab: the app desktop" })`Desktop`}
      </h1>
      <HeaderButton label={gt`Computers`} onClick={() => go(pacPagePath("computers"))}>
        <ThemedRailIcon slot="computers" size={21}>
          <ComputerLinkIcon size={21} />
        </ThemedRailIcon>
      </HeaderButton>
      <HeaderButton label={gt`Applications`} onClick={() => go(pacPagePath("create"))}>
        <ThemedRailIcon slot="create" size={21}>
          <ApplicationsIcon size={21} />
        </ThemedRailIcon>
      </HeaderButton>
      {spaceEnabled ? (
        <HeaderButton label={PAC_SPACE_NAME} onClick={() => go(pacPagePath("space"))}>
          <ThemedRailIcon slot="space" size={21}>
            <SpaceIcon size={21} />
          </ThemedRailIcon>
        </HeaderButton>
      ) : null}
      <PacAccountMenu
        popupSide="bottom"
        settingsActive={false}
        onOpenSettings={() => go(pacPagePath("settings"))}
      />
    </header>
  );
}
