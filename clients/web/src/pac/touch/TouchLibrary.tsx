import { useGT } from "gt-react";
import { useRouter } from "@tanstack/react-router";
import { BotAvatar } from "@pac/mascot";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { PacWorkspaceSidebar } from "../shell/PacWorkspaceSidebar";
import { usePacCompact } from "../shell/pacPhone";
import { WorkProjectSidebar } from "../shell/WorkProjectSidebar";
import { tellBotApp } from "../bots/botRoster";
import { pacPagePath } from "../pages.logic";
import { useTouchBots } from "./useTouchBots";
import { PhoneBots } from "./PhoneBots";
import { PhoneLibraryBar, TouchBackBar } from "./TouchStatus";
import type { DockSection } from "./TouchIcon";

export function TouchLibrary({ section }: { readonly section: Exclude<DockSection, "files"> }) {
  const compact = usePacCompact();
  return (
    <div data-pac-touch-library={section} className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {compact ? section === "chats" && <PhoneLibraryBar /> : <TouchBackBar />}
      <div data-pac-library-columns="" className="flex min-h-0 min-w-0 flex-1">
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            {section === "work" ? (
              <WorkProjectSidebar />
            ) : section === "assistants" ? (
              compact ? (
                <PhoneBots />
              ) : (
                <BotList />
              )
            ) : (
              <PacWorkspaceSidebar />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function BotList() {
  const gt = useGT();
  const router = useRouter();
  const list = useTouchBots();
  const [query, setQuery] = useState<string | null>(null);
  const open = (id = "chats") => void router.navigate({ to: pacPagePath("bots", id) });
  const create = async () => {
    await router.navigate({ to: pacPagePath("bots", "chats") });
    tellBotApp({ type: "create" });
  };
  const filter = query?.toLocaleLowerCase().trim() ?? "";
  const rows = list.data?.bots.filter((bot) => bot.name.toLocaleLowerCase().includes(filter));
  return (
    <div data-pac-touch-bots="" className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-1 ps-5 pe-2">
        <h1 className="mr-auto min-w-0 truncate text-pac-mobile-heading font-bold">{gt`BOTS`}</h1>
        <button
          type="button"
          className="grid size-11 place-items-center"
          aria-expanded={query !== null}
          aria-label={gt`Search`}
          onClick={() => setQuery(query === null ? "" : null)}
        >
          {query === null ? <SearchIcon size={20} /> : <XIcon size={20} />}
        </button>
        <button
          type="button"
          aria-label={gt`Create bot`}
          className="grid size-11 place-items-center rounded-full active:bg-foreground/5"
          onClick={() => void create()}
        >
          <PlusIcon size={23} />
        </button>
      </header>
      {query !== null && (
        <div className="mx-4 mb-2 flex h-11 shrink-0 items-center gap-2 rounded-full border border-border bg-card px-4">
          <SearchIcon size={16} />
          <input
            type="search"
            ref={(field) => {
              if (field && !field.value) field.focus();
            }}
            aria-label={gt`Search`}
            placeholder={gt`Search`}
            value={query}
            className="min-w-0 flex-1 appearance-none bg-transparent text-base outline-none"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6">
        {list.loading && !rows ? (
          <p role="status" className="py-5 text-sm text-muted-foreground">{gt`Loading…`}</p>
        ) : list.error && !rows ? (
          <div className="flex flex-col items-start gap-3 py-6">
            <p role="alert" className="text-sm text-muted-foreground">
              {list.error.message}
            </p>
            <Button variant="outline" onClick={list.reload}>{gt`Try again`}</Button>
            <Button onClick={() => open()}>{gt`Open Bots`}</Button>
          </div>
        ) : !rows?.length ? (
          <div className="flex flex-col items-start gap-4 py-5">
            <p className="text-sm text-muted-foreground">
              {filter ? gt`No results` : gt`No bots yet`}
            </p>
            {!filter && <Button onClick={() => void create()}>{gt`Create bot`}</Button>}
          </div>
        ) : (
          <ul className="mt-1">
            {rows.map((bot) => (
              <li key={bot.botId}>
                <button
                  type="button"
                  data-pac-touch-bot={bot.botId}
                  className="flex min-h-19 w-full items-center gap-3.5 rounded-2xl text-left active:bg-foreground/5"
                  onClick={() => open(bot.path ?? bot.botId)}
                >
                  <span className="grid size-14 shrink-0 place-items-center rounded-full bg-foreground/5">
                    <BotAvatar
                      bot={bot}

                      size={50}
                      motion={false}
                      idleTricks={false}
                    />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-base font-semibold">
                    {bot.name}
                  </span>
                  {bot.needsYou ? (
                    <span className="text-xs font-medium text-pac-warn">{gt({
                      context: "bot status",
                    })`Needs you`}</span>
                  ) : bot.running || bot.unread ? (
                    <span className="text-xs font-medium text-pac-focus">
                      {bot.running ? gt`Running` : gt`Unread`}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
