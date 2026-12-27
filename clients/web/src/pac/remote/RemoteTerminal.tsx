import { appUsage } from "../analytics";
import { pacApiScope } from "../cache/pacCache";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { COMPUTER_LINK, type PacLinkedDevice } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { PlusIcon, TerminalIcon, XIcon } from "lucide-react";
import { type ComponentProps, useEffect, useEffectEvent, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useEnvironmentScope } from "~/state/session";
import type { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { isPacApiError, type PacApi } from "../api";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import {
  PhoneTerminalBar,
  PhoneTerminalEnded,
  TerminalKeyboardButton,
  TerminalKeys,
} from "../touch/TerminalKeys";
import { PillButton } from "../settings/ui";
import { pacLinkPath } from "../workspace/computerLink.logic";

function loadTerminal() {
  return Promise.all([
    import("@t3tools/terminal-ghostty/surface"),
    import("~/components/ThreadTerminalDrawer"),
  ]);
}

interface Target {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly device: PacLinkedDevice;
}

export function useTerminalAccess({
  environmentId,
  device,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly device: PacLinkedDevice | null | undefined;
}) {
  const operate = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  const readTerminal = useEnvironmentScope(environmentId ?? null, AuthTerminalReadScope);
  const writeTerminal = useEnvironmentScope(environmentId ?? null, AuthTerminalOperateScope);
  return (
    operate &&
    readTerminal &&
    writeTerminal &&
    device?.ready === true &&
    device.online &&
    device.controlEnabled
  );
}

const button =
  "inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11";

function TerminalAction({ label, ...props }: ComponentProps<"button"> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...props} aria-label={label} />} />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function RemoteTerminalButton(
  props: Target & {
    readonly onClick: () => void;
    readonly className?: string;
    readonly showLabel?: boolean;
  },
) {
  const gt = useGT();
  if (!useTerminalAccess(props)) return null;
  const label = gt`Remote terminal`;
  return (
    <TerminalAction
      type="button"
      className={cn(button, props.showLabel && "bg-foreground/5 px-3", props.className)}
      label={label}
      onClick={props.onClick}
    >
      <TerminalIcon className="size-4" />
      {props.showLabel && label}
    </TerminalAction>
  );
}

type TerminalProps = Target & { readonly api: PacApi; readonly onClose: () => void };

export function RemoteTerminal(props: TerminalProps) {
  const gt = useGT();
  const allowed = useTerminalAccess(props);
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const root = useRef<HTMLElement>(null);
  const [tabs, setTabs] = useState([{ id: 1, attempt: 0 }]);
  const [current, setCurrent] = useState(1);
  const label = (id: number) => gt`Terminal ${{ number: id }}`;
  const add = () => {
    if (!allowed || tabs.length >= 6) return;
    const id = tabs.at(-1)!.id + 1;
    setTabs([...tabs, { id, attempt: 0 }]);
    setCurrent(id);
  };
  const remove = (id: number) => {
    const remaining = tabs.filter((tab) => tab.id !== id);
    if (remaining.length === 0) return props.onClose();
    setTabs(remaining);
    if (current === id) setCurrent(remaining.at(-1)!.id);
  };
  return (
    <section
      ref={root}
      data-pac-remote-terminal=""
      data-pac-phone-terminal={phone ? "" : undefined}
      data-thread-terminal-drawer=""
      data-keybinding-capture=""
      aria-label={gt`Remote terminal`}
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background text-foreground"
    >
      {phone ? (
        <PhoneTerminalBar
          root={root}
          computer={props.device.name}
          tabs={
            allowed
              ? tabs.map(({ id }) => ({ id: String(id), number: String(id), label: label(id) }))
              : []
          }
          activeId={allowed ? String(current) : null}
          keyboard={allowed}
          onSelect={(id) => setCurrent(Number(id))}
          onAdd={allowed && tabs.length < 6 ? add : null}
          newLabel={gt`New Terminal`}
          onCloseTab={allowed && tabs.length > 1 ? (id) => remove(Number(id)) : null}
          onBack={props.onClose}
          onClose={props.onClose}
          closeLabel={gt`Disconnect all terminals`}
        />
      ) : (
        <header className="flex min-h-11 shrink-0 items-center gap-1 border-b border-border px-2 py-1">
          <TerminalIcon className="mx-1 size-4 shrink-0" />
          <span className="max-w-[25%] truncate text-sm font-medium">{props.device.name}</span>
          {allowed && (
            <>
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
                {tabs.map(({ id }) => (
                  <div
                    key={id}
                    ref={
                      id === current
                        ? (tab) => tab?.scrollIntoView({ block: "nearest", inline: "nearest" })
                        : undefined
                    }
                    className={cn(
                      "inline-flex shrink-0 items-center rounded-full",
                      id === current && "bg-foreground/8",
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={id === current}
                      className={cn(button, "px-3 text-xs")}
                      onClick={() => setCurrent(id)}
                    >
                      {label(id)}
                    </button>
                    {tabs.length > 1 && (
                      <TerminalAction
                        type="button"
                        className={button}
                        label={gt`Close ${{ name: label(id) }}`}
                        onClick={() => remove(id)}
                      >
                        <XIcon className="size-3.5" />
                      </TerminalAction>
                    )}
                  </div>
                ))}
              </div>
              <TerminalAction
                type="button"
                label={gt`New Terminal`}
                className={button}
                disabled={tabs.length >= 6}
                onClick={add}
              >
                <PlusIcon className="size-4" />
              </TerminalAction>
              {touch && <TerminalKeyboardButton root={root} />}
            </>
          )}
          <TerminalAction
            type="button"
            className={cn(button, "ml-auto")}
            label={gt`Disconnect all terminals`}
            onClick={props.onClose}
          >
            <XIcon className="size-4" />
          </TerminalAction>
        </header>
      )}
      {allowed ? (
        tabs.map(({ id, attempt }) => (
          <TerminalSession
            key={`${id}-${attempt}`}
            api={props.api}
            device={props.device}
            visible={current === id}
            restart={() => {
              setTabs(tabs.map((tab) => (tab.id === id ? { id, attempt: attempt + 1 } : tab)));
            }}
          />
        ))
      ) : (
        <p role="alert" className="p-4 text-sm">{gt`This connection cannot control terminals.`}</p>
      )}
      {allowed && touch && <TerminalKeys key={current} root={root} />}
    </section>
  );
}

type Phase = "connecting" | "open" | "ended" | "failed" | "unavailable" | "windows-failed";

function TerminalSession(props: {
  readonly api: PacApi;
  readonly device: PacLinkedDevice;
  readonly visible: boolean;
  readonly restart: () => void;
}) {
  const gt = useGT();
  const {
    api,
    device: { slug, id, os },
    visible,
  } = props;
  const [phase, setPhase] = useState<Phase>("connecting");
  const mount = useRef<HTMLDivElement>(null);
  const surface = useRef<GhosttyTerminalSurface | null>(null);
  const isVisible = useEffectEvent(() => visible);
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const shouldFocus = useEffectEvent(
    () => visible && (!touch || document.documentElement.hasAttribute("data-pac-keyboard")),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tabs keep their PTY while only the selected canvas paints and accepts input
  useEffect(() => {
    surface.current?.setVisible(visible);
    if (shouldFocus()) surface.current?.focus();
    else surface.current?.input.blur();
  }, [visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the mounted terminal owns the socket, PTY and Ghostty canvas
  useEffect(() => {
    const node = mount.current;
    if (!node) return;
    const controller = new AbortController();
    const { signal } = controller;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let socket: WebSocket | undefined;
    let theme: MutationObserver | undefined;
    let ended = false;
    const finish = (status: Phase) => {
      if (signal.aborted || ended) return;
      ended = true;
      if (surface.current) surface.current.input.readOnly = true;
      setPhase(status);
      socket?.close();
    };
    const input = (bytes: Uint8Array<ArrayBuffer>) => {
      if (ended || signal.aborted || socket?.readyState !== WebSocket.OPEN || !bytes.length) return;
      if (bytes.length + socket.bufferedAmount > 256 * 1024) return finish("failed");
      for (let offset = 0; offset < bytes.length; offset += 65536)
        socket.send(bytes.subarray(offset, offset + 65536));
    };
    const resize = (cols: number, rows: number) => {
      if (socket?.readyState === WebSocket.OPEN && !ended && !signal.aborted)
        socket.send(JSON.stringify({ type: "resize", cols, rows }));
    };
    const connect = async () => {
      // A discarded initial mount must not request a ticket.
      await Promise.resolve();
      if (signal.aborted) return;
      // Overlap the permission round trip with loading the terminal. The single-use ticket
      // starts no shell until the canvas is ready and the same tab is still mounted.
      const [[{ GhosttyTerminalSurface }, { terminalThemeFromApp }], { ticket }] =
        await Promise.all([
          loadTerminal(),
          api.post<{ ticket: string }>(
            pacLinkPath(COMPUTER_LINK.terminalTicket, { slug }),
            { deviceId: id },
            { signal },
          ),
        ]);
      if (signal.aborted) return;
      if (typeof ticket !== "string" || !ticket) return finish("failed");
      const terminal = await GhosttyTerminalSurface.create(node, {
        theme: terminalThemeFromApp(node),
        visible: isVisible(),
        beforeKey: () => !ended && isVisible(),
        onData: (text) => {
          if (isVisible()) input(encoder.encode(text));
        },
        onBinary: (data) => {
          if (isVisible()) input(Uint8Array.from(data, (char) => char.charCodeAt(0)));
        },
        onReply: (text) => input(encoder.encode(text)),
        onResize: resize,
        onSelectionChange: () => {},
        canActivateLink: () => false,
        onLinkActivate: () => {},
      });
      if (signal.aborted) return terminal.dispose();
      surface.current = terminal;
      terminal.setVisible(isVisible());
      terminal.setTheme(terminalThemeFromApp(node));
      terminal.input.readOnly = true;
      theme = new MutationObserver(() => terminal.setTheme(terminalThemeFromApp(node)));
      theme.observe(node.ownerDocument.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
      const url = new URL(
        api.url(pacLinkPath(COMPUTER_LINK.terminalSocket, { slug }), { wsTicket: ticket }),
      );
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (signal.aborted || ended) return;
        if (isVisible()) appUsage(pacApiScope(api)).action("remote_terminal_connected");
        setPhase("open");
        terminal.input.readOnly = false;
        resize(terminal.cols, terminal.rows);
        if (shouldFocus()) terminal.focus();
      };
      socket.onmessage = ({ data }) => {
        if (signal.aborted || ended) return;
        if (data instanceof ArrayBuffer) {
          terminal.write(decoder.decode(data, { stream: true }));
          return;
        }
        try {
          const message = JSON.parse(String(data));
          if (message?.type === "exit" && message.code === 255 && os === "windows")
            return finish("windows-failed");
          finish(message?.type === "exit" && message.code === 0 ? "ended" : "failed");
        } catch {
          finish("failed");
        }
      };
      socket.onerror = socket.onclose = () => finish("failed");
    };
    void connect().catch((error) =>
      finish(isPacApiError(error) && error.status === 404 ? "unavailable" : "failed"),
    );
    return () => {
      controller.abort();
      socket?.close();
      theme?.disconnect();
      surface.current?.dispose();
      surface.current = null;
    };
  }, [api, id, slug, os]);

  return (
    <div
      hidden={!visible}
      data-pac-shell-viewport=""
      data-pac-active-terminal={visible && phase === "open" ? "" : undefined}
      className="flex min-h-0 flex-1 flex-col bg-(--terminal-background)"
    >
      <div ref={mount} className="relative min-h-0 flex-1 overflow-hidden" />
      {phone && phase === "ended" ? (
        <PhoneTerminalEnded onOpen={props.restart} />
      ) : (
        phase !== "open" && (
          <div
            role="status"
            className="flex shrink-0 items-center gap-2 border-t border-border bg-background p-2 text-sm"
          >
            {phase === "connecting"
              ? gt`Connecting…`
              : phase === "ended"
                ? gt`The shell has ended.`
                : phase === "unavailable"
                  ? gt`Remote terminals are unavailable on this version of ACO.`
                  : phase === "windows-failed"
                    ? gt`Check the connection and update PAC on the Windows device.`
                    : gt`The terminal connection closed.`}
            {phase !== "connecting" && (
              <PillButton onClick={props.restart}>{gt`Reconnect`}</PillButton>
            )}
          </div>
        )
      )}
    </div>
  );
}
