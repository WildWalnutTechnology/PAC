import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpIcon, BotIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { PacApi } from "../api";
import { pacPagePath } from "../pages.logic";
import { useChatNavigation } from "../shell/chatNavigation";
import { ChatsIcon, FilesIcon, SearchIcon, WorkspaceIcon } from "../shell/icons";
import { PacStatusDot } from "../shell/PacStatusDot";
import { useStartWebChat } from "../web/useStartWebChat";
import { useDesktopConversations } from "./DesktopActivityWidgets";
import { PAC_APP_IDS } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";

export interface WebDesktopStartProps {
  readonly api: PacApi | null;
  readonly environmentId: EnvironmentId | null;
  readonly online: boolean;
  readonly onOpenApps: () => void;
}

function WebDesktopActivity({ environmentId }: Pick<WebDesktopStartProps, "environmentId">) {
  const gt = useGT();
  const router = useRouter();
  const { work, latest } = useDesktopConversations(environmentId);
  const needsYou = work.filter(({ status }) => status === "decision" || status === "plan");
  const count = needsYou.length;
  const running = work.length - needsYou.length;
  // ACO can create a blank bootstrap conversation before the owner sends anything.
  const recent = latest?.latestUserMessageAt || latest?.latestRun ? latest : undefined;
  const thread = (needsYou[0] ?? work[0])?.thread ?? recent;
  if (!thread) return null;
  return (
    <button
      type="button"
      data-pac-home-control="activity"
      className="inline-flex min-h-9 max-w-full cursor-pointer items-center gap-2 rounded-full border px-3 text-pac-sm text-pac-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus @max-md:-order-1 @max-md:w-full pointer-coarse:min-h-11"
      onClick={() =>
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
        })
      }
    >
      {count > 0 && (
        <>
          <PacStatusDot status="decision" />
          <span className="shrink-0">
            {gt({ context: "bot status" })`Needs you`} {count}
          </span>
        </>
      )}
      {running > 0 && (
        <>
          <PacStatusDot status="running" />
          <span className="shrink-0">
            {gt`Running`} {running}
          </span>
        </>
      )}
      {!work.length && <ChatsIcon />}
      <span className="truncate text-start text-pac-muted @max-md:flex-1">{thread.title}</span>
      <ChevronRightIcon aria-hidden size={14} className="shrink-0" />
    </button>
  );
}

export function WebDesktopStart(props: WebDesktopStartProps & { children: ReactNode }) {
  const gt = useGT();
  const router = useRouter();
  const paths = useChatNavigation();
  const startChat = useStartWebChat();
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [searching, setSearching] = useState(false);
  const submit = async () => {
    if (pending || !props.online) return;
    setPending(true);
    await startChat(prompt.trim()).then(
      () => setPrompt(""),
      () => toastManager.add({ type: "error", title: gt`Couldn’t open the chat. Try again.` }),
    );
    setPending(false);
  };
  const shortcuts = [
    {
      label: gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`,
      icon: <WorkspaceIcon size={18} />,
      open: () => void router.navigate({ to: pacPagePath("bots", "work") }),
    },
    {
      label: gt`BOTS`,
      icon: <BotIcon aria-hidden size={18} strokeWidth={1.75} />,
      open: () => void router.navigate({ href: paths.multi }),
    },
    {
      label: gt({ context: "PAC section name" })`Files`,
      icon: <FilesIcon size={18} />,
      open: () => void router.navigate({ to: pacPagePath("files") }),
    },
    {
      label: gt`App center`,
      icon: (
        <DesktopGlyph kind="app-center" appId={PAC_APP_IDS.appCenter} size={18} variant="glyph" />
      ),
      open: props.onOpenApps,
    },
  ];
  const placeholder = gt`What should your agent do?`;
  const searchLabel = gt`Global search`;
  const chatLabel = gt`Open conversation`;
  return (
    <div data-pac-web-start="" className="flex w-full max-w-2xl flex-col items-center gap-3">
      {searching ? (
        <div
          className="flex w-full items-center gap-2"
          ref={(node) => node?.querySelector("input")?.focus()}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) setSearching(false);
          }}
        >
          {props.children}
          <Button
            size="icon-xl"
            variant="glass"
            aria-label={gt`Close`}
            onClick={() => setSearching(false)}
          >
            <XIcon />
          </Button>
        </div>
      ) : (
        <form
          data-pac-home-control="agent"
          className="flex min-h-16 w-full items-center gap-2 rounded-2xl border p-2 ps-4 text-pac-fg [--control-radius:999px] focus-within:ring-2 focus-within:ring-inset focus-within:ring-pac-focus"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <textarea
            rows={1}
            aria-label={placeholder}
            placeholder={placeholder}
            value={prompt}
            disabled={!props.online || pending}
            className="max-h-24 min-w-0 flex-1 resize-none bg-transparent text-base leading-6 outline-none [field-sizing:content] placeholder:text-pac-muted"
            onChange={(event) => setPrompt(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void submit();
            }}
          />
          <Button
            type="button"
            size="icon-xl"
            variant="ghost-muted"
            aria-label={searchLabel}
            onClick={() => setSearching(true)}
          >
            <SearchIcon />
          </Button>
          <Button
            type="submit"
            size="icon-xl"
            aria-label={chatLabel}
            disabled={pending || !props.online}
          >
            <ArrowUpIcon />
          </Button>
        </form>
      )}
      <WebDesktopActivity environmentId={props.environmentId} />
      <div
        data-pac-home-control="shortcuts"
        className="grid w-full grid-cols-4 gap-1 rounded-2xl border p-1 @md:flex @md:w-auto @md:max-w-full"
      >
        {shortcuts.map(({ label, icon, open }) => (
          <button
            key={label}
            type="button"
            className="flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl p-1 text-xs font-medium text-pac-fg outline-none transition-colors hover:bg-pac-fg/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus @md:min-h-9 @md:flex-row @md:gap-2 @md:px-3 @md:text-pac-sm pointer-coarse:min-h-11"
            onClick={open}
          >
            {icon}
            <span className="max-w-full truncate">{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
