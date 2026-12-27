import { useGT } from "gt-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { postToBotFrame } from "./botFrame";
import type { MemoryInputs, MemoryInputState } from "./BotMemory";
import { observeResize } from "~/lib/observeResize";
import { PacPageMessage, PacRightPanel } from "../PacPageFrame";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";

const Computer = lazy(() =>
  import("../desktop/ComputerWindow").then(({ ComputerWindow }) => ({ default: ComputerWindow })),
);
const Memory = lazy(() => import("./BotMemory").then(({ BotMemory }) => ({ default: BotMemory })));

type Bot = { botId: string; name: string; homeId?: string };

// Only a one-to-one mapping can authorize a private read. Undefined allows legacy link lookup.
function resolveSelection(bots: Bot[] | undefined, id: string | undefined) {
  if (!bots || !id) return undefined;
  const matches = bots.filter((bot) => bot.homeId === id);
  const match = matches[0];
  if (!match) return undefined;
  return matches.length === 1 && bots.filter((bot) => bot.botId === match.botId).length === 1
    ? match
    : null;
}

export type BotSelection = { id: string; name: string };
export type BotPane = "computer" | "memory";
/** The Bot app's names for its own two panel tabs. */
export type BotTabLabels = { details: string; library: string };

const TAB =
  "h-6.5 min-w-0 shrink truncate rounded-full px-3 text-pac-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-pac-focus focus-visible:ring-inset aria-selected:bg-foreground/10 aria-selected:font-medium aria-selected:text-foreground";

interface BotPanelProps {
  pane: BotPane | null;
  body: { top: number; width: number } | null;
  selection: BotSelection | null;
  /** The app's own tabs, when it shows PAC's tabs on its panel too. */
  tabs: BotTabLabels | null;
  show: (pane: BotPane) => void;
  openTab: (tab: keyof BotTabLabels) => void;
  close: () => void;
}

/** The host keys this by computer and selection. Only the active pane owns subscriptions. */
export function BotPanel(props: BotPanelProps) {
  const inputs = useState<MemoryInputs>();
  const search = inputs[0]?.submitted?.request;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel a model lookup when replaced or when its owning panel closes
  useEffect(() => search?.cancel, [search]);
  return props.pane && <ActiveBotPanel {...props} pane={props.pane} inputs={inputs} />;
}

/** Keep the embedded Bot header in place. Older ACO versions and rooms need a full panel. */
function ActiveBotPanel(
  props: BotPanelProps & {
    pane: BotPane;
    inputs: MemoryInputState;
  },
) {
  const gt = useGT();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const list = usePacResource<{ bots: Bot[] }>("/pac/omb/bots", {
    persist: false,
    reportRefreshErrors: true,
  });
  const [chosen, choose] = useState("");
  const [verification, verify] = useState<{ bots: Bot[]; homeId: string; bot: Bot | null }>();
  // A saved mapping may refer to a Bot that has since been removed or reassigned.
  const bots = props.pane === "memory" && list.loading ? undefined : list.data?.bots;
  const selection = props.selection;
  const direct = resolveSelection(bots, selection?.id);
  // ACO versions without homeId expose the mapping only in a validated deep link. Never
  // attach a desktop by display name alone. A room has no single desktop to take over.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- verify the identity on the selected computer
  useEffect(() => {
    if (!selection || direct !== undefined || !api || !bots) return;
    const abort = new AbortController();
    const candidates = bots.filter((item) => !item.homeId && item.name === selection.name);
    const finish = (bot: Bot | null) => {
      if (!abort.signal.aborted) verify({ bots, homeId: selection.id, bot });
    };
    void (async () => {
      let match: Bot | null = null;
      for (const bot of candidates) {
        const session = await api.post<{ query?: string }>(
          "/pac/omb/session",
          { botId: bot.botId },
          { signal: abort.signal },
        );
        if (abort.signal.aborted) return;
        if (new URLSearchParams(session.query).get("bot") === selection.id) {
          if (match) return finish(null);
          match = bot;
        }
      }
      finish(match);
    })().catch(() => finish(null));
    return () => abort.abort();
  }, [api, direct, selection, bots]);
  const known =
    direct !== undefined
      ? direct
      : verification && verification.bots === bots && verification.homeId === selection?.id
        ? verification.bot
        : undefined;
  const privateMemory = props.pane === "memory";
  const bot = privateMemory ? known : (bots?.find((item) => item.botId === chosen) ?? known);
  const heading = privateMemory ? selection : chosen ? null : known;
  const labels = {
    memory: gt({ context: "AIOS saved memories" })`Memory`,
    computer: gt`Computer`,
  };
  const picker = (
    <select
      aria-label={gt`Choose a bot`}
      className="min-w-0 flex-1 truncate rounded-lg bg-muted px-2 py-1 text-pac-sm"
      value={bot?.botId ?? ""}
      onChange={(event) => choose(event.target.value)}
    >
      <option value="" disabled>{gt`Choose a bot`}</option>
      {list.data?.bots.map((item) => (
        <option key={item.botId} value={item.botId}>
          {item.name}
        </option>
      ))}
    </select>
  );
  return (
    <aside
      aria-label={labels[props.pane]}
      data-pac-bot-panel=""
      onKeyDown={(event) => {
        // A remote desktop owns its keys. A memory dialog or search gets Escape first.
        if (
          props.pane !== "memory" ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.stopPropagation();
        event.preventDefault();
        props.close();
      }}
      style={props.body ?? undefined}
      className={
        props.body
          ? "absolute right-0 bottom-0 z-10 flex max-w-full flex-col bg-background"
          : "absolute inset-y-0 right-0 z-10 flex w-100 max-w-full flex-col border-l border-border bg-background @max-3xl/bots:shadow-pac-side-panel"
      }
    >
      {props.body ? (
        !privateMemory && list.data && !heading ? (
          <div className="flex px-4 pb-2">{picker}</div>
        ) : null
      ) : (
        <header className="flex shrink-0 flex-col gap-2 border-b border-border px-3 pt-2 pb-2.5">
          <div className="flex h-8 items-center gap-2">
            {/* Only the computer panel lets a person pick a member in a room. */}
            {privateMemory && !selection ? (
              <span className="flex-1" />
            ) : heading ? (
              <span className="min-w-0 flex-1 truncate px-1 text-pac-md font-semibold text-foreground">
                {heading.name}
              </span>
            ) : (
              picker
            )}
            <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.close}>
              <XIcon />
            </Button>
          </div>
          <div role="tablist" className="flex justify-center">
            <div className="flex min-w-0 gap-0.5 rounded-full bg-foreground/5 p-0.75">
              {props.tabs &&
                (["details", "library"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={false}
                    className={TAB}
                    onClick={() => props.openTab(tab)}
                  >
                    {props.tabs?.[tab]}
                  </button>
                ))}
              {(["memory", "computer"] as const).map((pane) => (
                <button
                  key={pane}
                  type="button"
                  role="tab"
                  aria-selected={props.pane === pane}
                  className={TAB}
                  onClick={() => props.show(pane)}
                >
                  {labels[pane]}
                </button>
              ))}
            </div>
          </div>
        </header>
      )}
      <Suspense fallback={<PacPageMessage busy />}>
        {privateMemory && !selection ? (
          <PacPageMessage title={gt`Open a private chat to see that assistant’s memories.`} />
        ) : list.error || (privateMemory && known === null) ? (
          <PacPageMessage
            title={gt`Could not load bots`}
            action={<Button onClick={() => list.reload()}>{gt`Try again`}</Button>}
          />
        ) : !bot ? (
          <PacPageMessage
            busy={!list.data || privateMemory}
            title={list.data && !privateMemory ? gt`Choose a bot` : undefined}
          />
        ) : props.pane === "computer" ? (
          // The Bot's screen sits in a drawn monitor; watching is the default, a click on it takes over.
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-7 pb-5">
            <Computer
              key={bot.botId}
              api={api}
              environmentId={computer?.environmentId ?? null}
              desktopId={`bot:${bot.botId}`}
              compact
              device
              visible
              takeOverOnOpen={false}
            />
          </div>
        ) : (
          <Memory
            key={JSON.stringify([computer?.environmentId, bot.botId, selection?.id])}
            botId={bot.botId}
            name={bot.name}
            homeId={selection?.id}
            inputs={props.inputs}
          />
        )}
      </Suspense>
    </aside>
  );
}

// Only the shared resize handle receives pointer events. The frame owns the panel
// content and reports its actual bounds for the computer and memory overlays.
// The embedded layout fits a 300px panel beside a 380px chat at its 680px breakpoint.
function syncPanelWidth(element: HTMLDivElement | null) {
  if (!element) return;
  return observeResize(element, () => {
    postToBotFrame({ type: "panel-width", width: element.offsetWidth });
  });
}

export function BotPanelResize() {
  const gt = useGT();
  return (
    <PacRightPanel
      ariaLabel={gt`BOTS`}
      defaultWidth={300}
      contentMinWidth={380}
      resizeKey="pac.bots.panel.width"
      className="pointer-events-none absolute inset-y-0 right-0 z-20 max-w-full border-0 bg-transparent [&>[role=separator]]:pointer-events-auto"
    >
      <div ref={syncPanelWidth} className="w-full" />
    </PacRightPanel>
  );
}
