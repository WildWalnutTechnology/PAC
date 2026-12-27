import { BotAvatar } from "@pac/mascot";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  FolderIcon,
  ListChecksIcon,
  MessageCircleIcon,
  MonitorIcon,
  PanelsTopLeftIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Sheet, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { phoneBotLink } from "../bots/phoneBotNavigation";
import { pacPagePath } from "../pages.logic";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { ThemeLogo } from "../shell/ThemeLogo";
import { requestPhoneLibrary, touchSectionPath, useTouchNavigation } from "./navigation";
import { usePhoneBots } from "./usePhoneBots";
import type { DockSection } from "./TouchIcon";
import "./phoneLibraryMenu.css";

type Library = Exclude<DockSection, "files">;

function BotShortcuts({
  selected,
  close,
  fromTasks,
}: {
  selected: string | null;
  close: () => void;
  fromTasks: boolean;
}) {
  const router = useRouter();
  const { computer, bots } = usePhoneBots();
  if (!bots?.length) return null;
  return (
    <div data-phone-menu-bots="">
      {bots
        .filter((bot) => bot.path)
        .toSorted((a, b) => Number(b.pinned) - Number(a.pinned))
        .map((bot) => (
          <button
            type="button"
            key={bot.botId}
            aria-current={bot.botId === selected ? "page" : undefined}
            onClick={() => {
              close();
              if (bot.botId !== selected && bot.path)
                void router.navigate(
                  phoneBotLink(computer?.environmentId, bot.path, bot.name, fromTasks),
                );
            }}
          >
            <span className="grid size-6 shrink-0 place-content-center" aria-hidden>
              <BotAvatar bot={bot} skin={!bot.avatar} size={30} idleTricks={false} motion={false} />
            </span>
            <span className="min-w-0 flex-1 truncate" dir="auto">
              {bot.name}
            </span>
            {bot.botId === selected && <CheckIcon size={17} aria-hidden />}
          </button>
        ))}
    </div>
  );
}

/** The phone drawer is shared by the three top-level lists and the embedded conversation. */
export function PhoneLibraryMenu({
  section,
  bot,
  fromTasks = false,
}: {
  section: Library;
  bot?: string | null;
  fromTasks?: boolean;
}) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  usePhonePageBack(open ? close : null);
  const title = gt`Navigation`;
  const home = gt({ context: "PAC phone tab: the app desktop" })`Desktop`;
  const sections = [
    ["chats", gt({ context: "PAC phone tab: conversations" })`Chats`, MessageCircleIcon],
    ["assistants", gt`BOTS`, BotIcon],
    [
      "work",
      gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`,
      PanelsTopLeftIcon,
    ],
    ["files", gt({ context: "PAC phone tab: files" })`Files`, FolderIcon],
  ] as const;
  return (
    <>
      <button
        type="button"
        ref={trigger}
        data-pac-phone-circle=""
        data-phone-menu-trigger=""
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!requestPhoneLibrary(section)) setOpen(true);
        }}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path
            d="M3.5 8.25h17M3.5 15.75h11.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup
          data-phone-library-menu=""
          side="left"
          showCloseButton={false}
          ref={drawer}
          initialFocus={drawer}
          finalFocus={(type) => (type === "keyboard" ? trigger.current : false)}
        >
          <SheetTitle className="sr-only">{title}</SheetTitle>
          <header>
            <button
              type="button"
              aria-label={home}
              onClick={() => {
                close();
                nav.home();
              }}
            >
              <ThemeLogo width={45} />
              <span>{home}</span>
            </button>
            <button type="button" aria-label={gt`Close`} onClick={close}>
              <XIcon size={21} />
            </button>
          </header>
          <div data-phone-menu-scroll="">
            <nav aria-label={title}>
              {sections.map(([value, label, Icon]) => (
                <button
                  key={value}
                  type="button"
                  aria-current={section === value && bot === undefined ? "page" : undefined}
                  onClick={() => {
                    close();
                    if (section !== value || bot !== undefined) nav.section(value);
                  }}
                >
                  <Icon size={22} aria-hidden />
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  close();
                  void router.navigate({ to: touchSectionPath("work"), hash: "task-overview" });
                }}
              >
                <ListChecksIcon size={22} aria-hidden />
                {gt`Task overview`}
              </button>
            </nav>
            {section === "assistants" && (
              <BotShortcuts selected={bot ?? null} close={close} fromTasks={fromTasks} />
            )}
          </div>
          <footer>
            <button
              type="button"
              onClick={() => {
                close();
                void router.navigate({ to: pacPagePath("computers") });
              }}
            >
              <MonitorIcon size={22} aria-hidden />
              {gt`Computers`}
            </button>
            <button
              type="button"
              onClick={() => {
                close();
                void router.navigate({ to: pacPagePath("settings") });
              }}
            >
              <SettingsIcon size={22} aria-hidden />
              {gt`Settings`}
            </button>
          </footer>
        </SheetPopup>
      </Sheet>
    </>
  );
}
