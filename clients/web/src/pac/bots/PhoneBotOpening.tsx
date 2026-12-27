import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { EllipsisIcon, LoaderCircleIcon, XIcon } from "lucide-react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { PacPageFrame } from "../PacPageFrame";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneLibraryMenu } from "../touch/PhoneLibraryMenu";
import { requestPhoneLibrary, touchSectionPath } from "../touch/navigation";
import { usePacComputer } from "../usePacApi";

export function usePhoneBotEntry(path: string) {
  const router = useRouter();
  const { computer } = usePacComputer();
  const hint = useLocation({ select: (location) => location.state.pacPhoneBot });
  const entry =
    hint && hint.environmentId === computer?.environmentId && hint.path === path ? hint : null;
  const back = useStableCallback(() => {
    if (entry?.fromTasks) {
      void router.navigate({ to: touchSectionPath("work"), hash: "task-overview" });
    } else if (!requestPhoneLibrary("assistants")) {
      void router.navigate({ to: touchSectionPath("assistants") });
    }
  });
  return { entry, back };
}

export function PhoneBotHeader({
  title,
  bot,
  fromTasks,
  panel,
  toggle,
}: {
  title: string;
  bot: string | null;
  fromTasks?: boolean | undefined;
  panel?: boolean;
  toggle?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <header
      data-pac-phone-detail-header=""
      data-phone-bot-header=""
      className="grid h-13 shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-3 px-4.5 text-(--pac-touch-ink)"
    >
      <PhoneLibraryMenu section="assistants" bot={bot} fromTasks={fromTasks ?? false} />
      <h1 dir="auto" className="truncate text-center leading-6 font-semibold">
        {title}
      </h1>
      <button
        type="button"
        aria-label={panel ? gt`Close` : gt`More`}
        data-pac-phone-circle=""
        aria-expanded={Boolean(panel)}
        disabled={!toggle}
        onClick={toggle}
      >
        {panel ? <XIcon size={21} /> : <EllipsisIcon size={22} strokeWidth={2.3} />}
      </button>
    </header>
  );
}

export function PhoneBotPending() {
  const gt = useGT();
  return (
    <div
      data-pac-phone-bot-opening=""
      className="absolute inset-0 grid place-items-center bg-(--pac-touch-canvas) text-(--pac-touch-quiet)"
      role="status"
    >
      <LoaderCircleIcon aria-hidden size={20} className="motion-safe:animate-spin" />
      <span className="sr-only">{gt`Loading…`}</span>
    </div>
  );
}

export function PhoneBotOpening({ path }: { path: string }) {
  const gt = useGT();
  const { entry, back } = usePhoneBotEntry(path);
  usePhonePageBack(back);
  return (
    <PacPageFrame className="bg-(--pac-touch-canvas)">
      <PhoneBotHeader title={entry?.name || gt`BOTS`} bot={null} fromTasks={entry?.fromTasks} />
      <div className="relative flex-1">
        <PhoneBotPending />
      </div>
    </PacPageFrame>
  );
}
