

import { TouchLoading } from "../cache/PhoneLoading";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import {
  ArrowLeftIcon,
  Columns2Icon,
  Maximize2Icon,
  BotIcon,
  MessagesSquareIcon,
  PlayIcon,
  UserRoundIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState, useLayoutEffect } from "react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useAssetUrlState } from "~/assets/assetUrls";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useChatImage } from "../cache/useChatImage";
import { resolvePacModelKindFromText } from "../shell/workspaceSidebar.logic";
import { SpaceModelIcon } from "./SpaceModelIcon";
import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatFullTimestamp } from "~/timestampFormat";
import { outputKind } from "./spaceTimeline.logic";
import type { SpaceEvent, SpaceNode, SpaceOverview } from "./spaceOverview.types";

import {
  boardContext,
  compareVersion,
  versionsOf,
  canShowVersion,
  type BoardFocus,
} from "./spaceBoard.logic";

const LinkedPreview = lazy(() =>
  import("../files/PacLinkedFilePreview").then((m) => ({ default: m.PacLinkedFilePreview })),
);

interface ResultProps {
  readonly records: SpaceEvent[];
  readonly event: SpaceEvent;
  readonly focus: BoardFocus;
  readonly onFocus: (focus: BoardFocus | null) => void;
  readonly environmentId: EnvironmentId;
  readonly overview: SpaceOverview;
  readonly loading: boolean;
  readonly onQuote: (quote: SpaceEvent) => void;
  readonly onSelect: (id: string) => void;
  readonly onPreview: (node: SpaceNode, versionId?: string) => void;
}

function Capture({
  environmentId,
  image,
  title,
}: {
  environmentId: EnvironmentId;
  image: NonNullable<SpaceEvent["screenshot"]>;
  title: string;
}) {
  const gt = useGT();
  const asset = useAssetUrlState(environmentId, image);
  const cached = useChatImage(environmentId, image, asset, true, null);
  const src = cached?.src ?? (asset._tag === "Success" ? asset.url : undefined);
  const [open, setOpen] = useState(false);
  const [unavailable, setUnavailable] = useState<string>();
  if (asset._tag === "Failure" || (src && src === unavailable)) return null;
  return (
    <>
      <button
        type="button"
        aria-label={gt`Show screenshot`}
        disabled={!src}
        className="mt-3 flex aspect-video max-h-[48dvh] w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-lg bg-foreground/[0.035] disabled:cursor-wait"
        onClick={() => setOpen(true)}
      >
        {src && (
          <img
            src={src}
            className="size-full object-contain"
            loading="lazy"
            alt=""
            onError={() => setUnavailable(src)}
          />
        )}
      </button>
      {open && src && (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup data-pac-task-dialog="" className="w-full max-w-5xl">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <img src={src} className="max-h-[75dvh] w-full object-contain" alt={title} />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

type EntrySources = {
  event: SpaceEvent;
  byId: ReadonlyMap<string, SpaceNode>;
  onSelect: ResultProps["onSelect"];
};

function Sources({ event, byId, onSelect }: EntrySources) {
  const gt = useGT();
  const locale = useLocale();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const nodes = event.nodeIds.map((id) => byId.get(id));
  const session = nodes.find((n) => n?.kind === "session");
  const bot = nodes.find((n) => n?.kind === "bot");
  const actor = event.actor && event.actor !== bot?.label ? event.actor : null;
  const year = new Date(useNowMinute() + ":00Z").getFullYear();
  const date = new Date(event.date);
  const label = date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== year && { year: "numeric" }),
  });
  return (
    <footer
      data-space-source=""
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-pac-muted"
    >
      {actor && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {event.id.startsWith("memory:") && actor !== gt`You` ? null : (
            <UserRoundIcon aria-hidden size={13} className="shrink-0" />
          )}
          <span className="wrap-anywhere">{actor}</span>
        </span>
      )}
      {session && (
        <button
          type="button"
          aria-label={gt`Threads` + " · " + session.label}
          onClick={() => onSelect(session.id)}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-left hover:text-pac-focus"
        >
          <MessagesSquareIcon aria-hidden size={13} className="shrink-0" />
          <span className="line-clamp-2 wrap-anywhere">{session.label}</span>
        </button>
      )}
      {bot && (
        <button
          type="button"
          aria-label={gt`Bot` + " · " + bot.label}
          onClick={() => onSelect(bot.id)}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-left hover:text-pac-focus"
        >
          <BotIcon aria-hidden size={14} className="shrink-0" />
          <span className="wrap-anywhere">{bot.label}</span>
        </button>
      )}
      {event.model && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <SpaceModelIcon kind={resolvePacModelKindFromText([event.model])} size={13} />
          <span className="wrap-anywhere">{event.model}</span>
        </span>
      )}
      <time
        dateTime={event.date}
        className="whitespace-nowrap tabular-nums"
        aria-label={formatFullTimestamp(event.date, format)}
      >
        {label}
      </time>
    </footer>
  );
}

function OriginalMessage({
  quote,
  onQuote,
}: {
  quote: SpaceEvent;
  onQuote: ResultProps["onQuote"];
}) {
  return (
    <button
      type="button"
      onClick={() => onQuote(quote)}
      data-space-quote={quote.id}
      className="mt-3 block max-w-full border-s-2 border-pac-focus/45 ps-3 text-left text-pac-sm leading-6 text-pac-muted transition-colors hover:border-pac-focus hover:text-foreground focus-visible:outline-pac-focus"
    >
      <span className="line-clamp-3 whitespace-pre-wrap wrap-anywhere">
        {quote.actor && <span className="me-2 font-medium text-foreground">{quote.actor}</span>}
        {quote.body || quote.title}
      </span>
    </button>
  );
}

export function SpaceResultDetail(props: ResultProps) {

  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  const { focus, onFocus, event, records, onSelect, overview, environmentId } = props;
  const byId = new Map(overview.nodes.map((node) => [node.id, node]));
  const versions = versionsOf(records, event);
  const latest = versions[0]!;
  const partner = compareVersion(versions, event);
  const paired = versions.find(
    (e) => e.id === focus.compare && e !== event && canShowVersion(e, latest),
  );
  const panes = paired
    ? [event, paired].sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
    : [event];
  const { quotes, records: references, notes } = boardContext(overview, event, versions);
  const context = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the requested original message in the result panel.
  useLayoutEffect(() => {
    if (focus.context) context.current?.scrollIntoView({ block: "nearest" });
  }, [focus.context]);
  const compare = useRef<HTMLDivElement>(null);
  const [playError, setPlayError] = useState(false);
  const started = useRef(false);
  function choose(e: SpaceEvent) {
    if (paired && e !== event) onFocus({ id: e.id, compare: event.id });
  }
  function playTogether() {
    const videos = Array.from(compare.current?.querySelectorAll("video") ?? []);
    if (videos.length !== 2) {
      setPlayError(true);
      return;
    }
    setPlayError(false);
    for (const [i, video] of videos.entries()) {
      video.currentTime = 0;
      video.muted = panes[i] !== event;
    }
    void Promise.all(videos.map((video) => video.play())).catch(() => {
      for (const video of videos) video.pause();
      if (videos.every((video) => video.isConnected)) setPlayError(true);
    });
  }
  function reference(e: SpaceEvent) {
    return (
      <article key={e.id} data-space-context={e.id} className="mt-4 text-pac-sm leading-6">
        {e.screenshot ? (
          <Capture image={e.screenshot} environmentId={environmentId} title={e.title} />
        ) : (
          <p className="whitespace-pre-wrap wrap-anywhere">{e.body || e.title}</p>
        )}
        <Sources event={e} byId={byId} onSelect={onSelect} />
      </article>
    );
  }
  return (
    <div data-space-focus={event.id} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1">
        <Button size="sm" variant="ghost-muted" onClick={() => onFocus(null)}>
          <ArrowLeftIcon />
          {gt`Back`}
        </Button>
        <div className="flex-1" />
        {paired && outputKind(event) === "video" && (
          <Button size="sm" variant="ghost-muted" onClick={playTogether}>
            <PlayIcon />
            {gt`Play both`}
          </Button>
        )}
        {partner && (
          <Button
            size="sm"
            variant="ghost-muted"
            aria-pressed={!!paired}
            onClick={() =>
              onFocus(paired ? { id: event.id } : { id: event.id, compare: partner.id })
            }
          >
            <Columns2Icon />
            {paired ? gt`End comparison` : gt`Compare versions`}
          </Button>
        )}
      </div>
      <div className="min-w-0 pt-4 pb-12">
        <div
          ref={compare}
          onCanPlayCapture={(e) => {
            if (!focus.play || paired || started.current || !(e.target instanceof HTMLMediaElement))
              return;
            started.current = true;
            void e.target.play().catch(() => {
              /* The player still has manual controls. */
            });
          }}
          className={cn("grid min-w-0 gap-4", paired && "@min-[465px]/space:grid-cols-2")}
        >
          {panes.map((e) => {
            const node = e.output && byId.get(e.nodeIds[0]!);
            const available = canShowVersion(e, latest);
            const active = e === event;
            const time = formatFullTimestamp(e.date, format);
            return (
              <article
                key={e.id}
                data-space-version={e.id}
                className={cn(
                  "min-w-0 rounded-xl",
                  paired && "border p-2",
                  paired && (active ? "border-pac-focus" : "border-border"),
                )}
                onPointerDownCapture={() => choose(e)}
                onFocusCapture={() => choose(e)}
              >
                <div className="mb-3 flex items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => choose(e)}
                    disabled={!paired}
                    className="min-w-0 flex-1 text-left enabled:hover:text-pac-focus"
                  >
                    <span className="line-clamp-2 text-sm font-medium wrap-anywhere">
                      {e.title}
                    </span>
                    <time
                      className="mt-1 block text-xs text-pac-muted tabular-nums"
                      dateTime={e.date}
                    >
                      {time}
                    </time>
                  </button>
                  {node && available && (
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`Open preview`}
                      onClick={() => props.onPreview(node, e.output?.versionId)}
                    >
                      <Maximize2Icon />
                    </Button>
                  )}
                </div>
                {e.screenshot && (
                  <Capture environmentId={environmentId} image={e.screenshot} title={e.title} />
                )}
                {e.output &&
                  (available ? (
                    <div
                      className={cn(
                        "flex min-h-0 flex-col overflow-hidden rounded-lg border border-border",
                        paired ? "h-[34dvh]" : "h-[49dvh]",
                      )}
                    >
                      <Suspense
                        fallback={
                          <p className="p-3 text-sm text-pac-muted">
                            {((
                              <TouchLoading />
                            ))}
                          </p>
                        }
                      >
                        <LinkedPreview
                          source={{ device: null, path: e.output.path }}
                          versionId={e.output.versionId}
                          environmentId={environmentId}
                        />
                      </Suspense>
                    </div>
                  ) : ((
                    <p className="py-5 text-sm text-pac-muted">{gt`No snapshot is available for this version.`}</p>
                  )))}
                {e.body && e.body !== e.title && (
                  <p className="mt-3 text-pac-sm leading-6 whitespace-pre-wrap wrap-anywhere">
                    {e.body}
                  </p>
                )}
                <Sources event={e} byId={byId} onSelect={onSelect} />
              </article>
            );
          })}
        </div>
        {paired &&
          playError &&
          (((
            <p role="status" className="mt-3 text-sm text-pac-muted">{gt`Unable to load video.`}</p>
          )))}
        <div ref={context} className="mt-6">
          {quotes.length > 0 && (
            <section className="border-t border-border pt-5">
              <h3 className="text-sm font-medium">{gt`Original messages`}</h3>
              {quotes.map((quote) => (
                <OriginalMessage key={quote.id} quote={quote} onQuote={props.onQuote} />
              ))}
            </section>
          )}
          {focus.context && references.map(reference)}
          {focus.context && notes.length > 0 && (
            <section className="mt-6 border-t border-border pt-5">
              <h3 className="text-sm font-medium">{gt`Project notes`}</h3>
              {notes.map(reference)}
            </section>
          )}
          {focus.context &&
            !quotes.length &&
            (((
              <p role="status" className="mt-4 text-sm text-pac-muted">
                {props.loading ? (
                  <TouchLoading />
                ) : (
                  gt`I couldn’t find a recorded reason for this version.`
                )}
              </p>
            )))}
        </div>
      </div>
    </div>
  );
}
