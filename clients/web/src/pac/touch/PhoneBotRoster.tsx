import { useLocation } from "@tanstack/react-router";
import { BotAvatar } from "@pac/mascot";
import { useGT } from "gt-react";
import { useState } from "react";

import type { PhoneBot } from "./botActivity";
import { BotFilters } from "./PhoneBotControls";

function BotRows({ bots, open }: { bots: PhoneBot[]; open: (bot: PhoneBot) => void }) {
  const gt = useGT();
  const current = useLocation({ select: (location) => location.state.pacPhoneBot?.path });
  return (
    <ul data-bot-list="">
      {bots.map((bot) => {
        const status = bot.needsYou
          ? gt`Needs review`
          : bot.running
            ? gt`In progress`
            : bot.unread
              ? gt`Unread`
              : null;
        const description =
          [bot.threads[0]?.title, bot.role, bot.project].find(
            (text) => text && text.trim() !== bot.name.trim(),
          ) ?? gt`Start a chat`;
        return (
          <li key={bot.path ?? bot.botId}>
            <button
              type="button"
              data-pac-touch-bot={bot.botId}
              aria-current={
                current &&
                (current === bot.path || bot.threads.some((thread) => thread.path === current))
                  ? "page"
                  : undefined
              }
              onClick={() => open(bot)}
              className="flex min-h-[83px] w-full items-center gap-3.75 text-start"
            >
              <span
                aria-hidden="true"
                className="flex size-14 shrink-0 items-center justify-center"
              >
                <BotAvatar
                  bot={bot}
                  skin={!bot.avatar}
                  size={65.52}
                  idleTricks={false}
                  motion={false}
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1.25">
                <span className="flex items-center justify-between gap-2">
                  <span
                    data-bot-text="tracking"
                    className="truncate text-lg leading-6 font-semibold"
                  >
                    {bot.name}
                  </span>
                  {status && (
                    <span
                      className={
                        bot.needsYou
                          ? "shrink-0 text-(--bot-waiting)"
                          : "shrink-0 text-(--pac-touch-blue)"
                      }
                    >
                      {status}
                    </span>
                  )}
                </span>
                {description && (
                  <span
                    data-bot-text="secondary"
                    className="truncate leading-5 text-muted-foreground"
                  >
                    {description}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function PhoneBotRoster({
  bots,
  open,
  action,
  query,
}: {
  bots: PhoneBot[];
  open: (bot: PhoneBot) => void;
  action: () => void;
  query: string | null;
}) {
  const gt = useGT();
  const [scope, setScope] = useState("*");
  const projects = [...new Set(bots.map((bot) => bot.project).filter((project) => !!project))];
  if (query !== null) {
    const filter = query.trim().toLocaleLowerCase();
    const results = bots.flatMap((bot) => {
      if (scope !== "*" && scope !== (bot.project ? "project:" + bot.project : "personal"))
        return [];
      if (
        [bot.name, bot.role, bot.project].some((text) => text.toLocaleLowerCase().includes(filter))
      )
        return [bot];
      // The preview, status and tap always refer to the same conversation.
      return bot.threads
        .filter((thread) => thread.title.toLocaleLowerCase().includes(filter))
        .map((thread) => ({
          ...bot,
          path: thread.path,
          threads: [thread],
          needsYou: thread.state === "attention",
          running: thread.state === "running",
          unread: !!thread.review,
        }));
    });
    return (
      <>
        <BotFilters
          label={gt`Project`}
          options={[
            { id: "*", label: gt`All` },
            { id: "personal", label: gt`Personal` },
            ...projects.map((label) => ({ id: "project:" + label, label })),
          ]}
          selected={scope}
          onSelect={setScope}
        />
        <div className="mt-7">
          {results.length ? (
            <BotRows bots={results} open={open} />
          ) : (
            <p data-bot-empty="">{gt`No results`}</p>
          )}
        </div>
      </>
    );
  }
  const groups = new Map<string, PhoneBot[]>([["pinned", []]]);
  for (const bot of bots) {
    const key = bot.pinned ? "pinned" : bot.project ? "project:" + bot.project : "personal";
    const rows = groups.get(key) ?? [];
    rows.push(bot);
    groups.set(key, rows);
  }
  return (
    <>
      {!bots.length && (
        <div data-bot-empty="">
          <p>{gt`No bots yet`}</p>
          <button type="button" className="mt-2 h-11 text-(--pac-touch-blue)" onClick={action}>
            {gt`Create assistant`}
          </button>
        </div>
      )}
      {[...groups].map(
        ([key, rows]) =>
          rows.length > 0 && (
            <section data-bot-group="" key={key}>
              <h2>
                {key === "pinned"
                  ? gt({ context: "BOTS assistant group" })`Pinned`
                  : key === "personal"
                    ? gt`Personal`
                    : rows[0]?.project}
              </h2>
              <BotRows bots={rows} open={open} />
            </section>
          ),
      )}
    </>
  );
}
