import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { pacEmbedded, pacTell } from "./PacChrome";
import { pacModelBridge } from "./PacModelBridge";
import { randomUuid } from "@/lib/random-uuid";
import { draftAttachmentNames, isDraftAttachmentPending } from "@/lib/drafts";
import type { MausColor } from "@/lib/mascot";
import { userBubbleTone } from "@/lib/user-bubble-tone";
import { createTextPastes } from "./PacTextPastes";
type FollowUp = "steer" | "queue" | "restart";

interface Target {
  id: string;
  title: string;
  color?: MausColor;
  shell: RefObject<HTMLDivElement | null>;
  text: string;
  busy: boolean;
  blocked: boolean;
  canPasteText: boolean;
  canSteer: boolean;
  stoppable: boolean;
  hasFiles: boolean;
  edit: (value: string) => void;
  submit: (mode?: FollowUp) => unknown;
  interrupt: () => void;
  attach: (files: File[], keep?: () => boolean) => Promise<readonly unknown[]>;
}

// The frame owns Bot permissions, uploads and delivery. Only replace its editor
// once a PAC host has mounted ChatComposer for this exact conversation.
export function usePacComposerBridge(target: Target) {
  const { id, shell, text } = target;
  const tone = useMemo(() => target.color && userBubbleTone(target.color), [target.color]);
  const [height, setHeight] = useState(0);
  const [pending, setPending] = useState<{
    request: string;
    prompt: string;
    mode?: FollowUp;
  } | null>(null);
  const current = useRef({ ...target, tone });
  const [instance] = useState(randomUuid);
  const completed = useRef("");
  const report = useRef<() => void>(() => {});
  const handled = useRef("");
  useLayoutEffect(() => {
    current.current = { ...target, tone };
  });
  useLayoutEffect(() => {
    const el = shell.current;
    if (!pacEmbedded || !el) return;

    const tell = (data: Record<string, unknown>) =>
      pacTell({ type: "bot-composer", instance, id, ...data });
    const model = () => el.querySelector<HTMLButtonElement>(".pac-bot-model button");
    // Use the actual conversation pane. Its width changes when the Bot panel opens.
    const lane = el.closest(".chat-column-dock")?.closest<HTMLElement>("[data-glass-frame]");
    const panelSelector = 'aside[role="dialog"], aside[data-sidebar-root]';
    const overlaySelector = `[data-model-picker-content], [role="dialog"][aria-modal="true"], ${panelSelector}`;
    const covered = (editor: DOMRect) =>
      Array.from(document.querySelectorAll<HTMLElement>(overlaySelector)).some((overlay) => {
        if (overlay.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
        const style = getComputedStyle(overlay);
        if (style.visibility !== "visible") return false;
        const box = overlay.getBoundingClientRect();
        // The roster and inspector sit next to the conversation on desktop. On a phone
        // they slide over it. Hide the host editor before the opening transition starts,
        // even when the panel is still translated outside the viewport.
        if (overlay.matches(panelSelector) && overlay.getAttribute("aria-modal") !== "true") {
          return (
            (style.position === "absolute" || style.position === "fixed") &&
            box.width > 0 &&
            box.height > 0
          );
        }
        if (
          overlay.matches("[data-model-picker-content]") &&
          (box.bottom <= editor.top || box.top >= editor.bottom)
        )
          return false;
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.right > 0 &&
          box.bottom > 0 &&
          box.left < window.innerWidth &&
          box.top < window.innerHeight
        );
      });
    let activeFrame = true;
    const pastes = createTextPastes({
      allowed: () => activeFrame && current.current.id === id && current.current.canPasteText,
      uploading: () => isDraftAttachmentPending(id),
      names: () => draftAttachmentNames(id),
      attach: (file, keep) => current.current.attach([file], keep),
      confirm: (request, accepted) => {
        tell({ pasteAck: request, accepted });
        if (activeFrame) publish();
      },
    });
    let last = "";
    const publish = () => {
      const { title, busy, blocked, canSteer, stoppable, hasFiles } = current.current;
      const rect = el.getBoundingClientRect();
      const pane = lane?.getBoundingClientRect();
      const picker = model();
      const catalog = pacModelBridge(el)?.state;
      const active = catalog?.providers.find((item) => item.id === catalog.instanceId);
      const context = el.querySelector<HTMLElement>("[data-composer-context]")?.dataset;
      const state = {
        title,
        tone: current.current.tone,
        busy,
        blocked: blocked || pastes.pending(),
        canPasteText: current.current.canPasteText,
        canSteer,
        stoppable,
        hasFiles,
        catalog,
        // Older hosts only read the selected model and effort.
        model:
          active?.models.find((item) => item.id === catalog?.model)?.name ?? catalog?.model ?? "",
        modelId: catalog?.model,
        driver: active?.driver,
        effort: catalog?.levels.find((option) => option.id === catalog.level)?.label,
        usedTokens: Number(context?.pacTokens) || undefined,
        maxTokens: Number(context?.pacWindow) || undefined,
        modelLocked: !picker || picker.disabled,
        modelOpen: picker?.getAttribute("aria-expanded") === "true",
        left: rect.left,
        width: rect.width,
        lane: pane && { left: pane.left, width: pane.width },
        welcome: !!el.closest("[data-chat-welcome]"),
        phoneIntro: el.closest<HTMLElement>("[data-pac-phone-intro]")?.dataset.pacPhoneIntro,
        bottom: window.innerHeight - rect.bottom,
        covered: covered(rect),
      };
      const key = JSON.stringify(state);
      if (last !== key) {
        last = key;
        tell({ state });
      }
    };
    // The draft's upload subscription re-renders the composer when a manual pick finishes.
    report.current = () => {
      publish();
      void pastes.flush();
    };
    const listen = (event: MessageEvent) => {
      const m = event.data;
      if (event.source !== window.parent || m?.source !== "pac" || m.type !== "bot-composer")
        return;
      if (m.action === "probe") {
        last = "";
        publish();
        return;
      }
      if (m.instance !== instance || m.id !== id) return;
      const c = current.current;
      if (m.action === "size" && Number.isFinite(m.height)) {
        setHeight(Math.max(0, Math.min(1200, m.height)));
      }
      if (!c.busy && !c.blocked && !model()?.disabled && m.fromInstance !== undefined) {
        pacModelBridge(el)?.handle(m);
      }
      // Hosts predating the catalog protocol can still open the frame's picker.
      if (m.action === "model" && !c.busy) {
        const picker = model();
        if (!picker || picker.disabled) return;
        if (m.close && picker.getAttribute("aria-expanded") !== "true") return;
        picker.click();
      }
      if (m.action === "stop" && c.stoppable) c.interrupt();
      if (
        m.action === "files" &&
        !c.blocked &&
        Array.isArray(m.files) &&
        m.files.every((x: unknown) => x instanceof File)
      )
        void c.attach(m.files);
      if (
        m.action === "paste-text" &&
        typeof m.request === "string" &&
        typeof m.text === "string" &&
        Number.isFinite(m.expiresAt)
      ) {
        if (!c.canPasteText) {
          tell({ pasteAck: m.request, accepted: false });
          return;
        }
        pastes.enqueue({ request: m.request, text: m.text, expiresAt: m.expiresAt });
        report.current();
        return;
      }
      if (
        m.action !== "send" ||
        typeof m.request !== "string" ||
        typeof m.prompt !== "string" ||
        m.request === handled.current
      )
        return;
      if (pastes.pending() || c.blocked || (!m.prompt.trim() && !c.hasFiles)) {
        tell({ ack: m.request, accepted: false });
        return;
      }
      handled.current = m.request;
      c.edit(m.prompt);
      const mode = c.busy
        ? m.mode === "steer" && c.canSteer
          ? "steer"
          : m.mode === "restart"
            ? "restart"
            : "queue"
        : undefined;
      setPending({ request: m.request, prompt: m.prompt, mode });
    };
    const resize = new ResizeObserver(publish);
    resize.observe(el);
    if (lane) resize.observe(lane);
    // Dialogs can live inside the app root and remain mounted between openings.
    const dialogs = new MutationObserver((changes) => {
      if (
        changes.some((change) => {
          if (change.type === "attributes") {
            const node = change.target;
            return (
              node instanceof Element &&
              (change.attributeName === "data-pac-phone-intro" ||
                node.matches(".pac-bot-model button, [data-composer-context]") ||
                node.matches(overlaySelector) ||
                node.querySelector(overlaySelector) ||
                ["role", "aria-modal", "data-sidebar-root"].includes(change.attributeName ?? ""))
            );
          }
          return [...change.addedNodes, ...change.removedNodes].some(
            (node) =>
              node instanceof Element &&
              (node.matches(overlaySelector) || node.querySelector(overlaySelector)),
          );
        })
      )
        publish();
    });
    dialogs.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: [
        "role",
        "aria-modal",
        "data-sidebar-root",
        "hidden",
        "inert",
        "aria-hidden",
        "aria-expanded",
        "class",
        "style",
        "data-pac-tokens",
        "data-pac-window",
        "data-pac-phone-intro",
      ],
    });
    window.addEventListener("message", listen);
    window.addEventListener("resize", publish);
    el.addEventListener("pac-model-change", publish);
    publish();
    return () => {
      activeFrame = false;
      resize.disconnect();
      dialogs.disconnect();
      window.removeEventListener("message", listen);
      window.removeEventListener("resize", publish);
      el.removeEventListener("pac-model-change", publish);
      tell({ closed: true });
    };
  }, [id, shell, instance]);
  useLayoutEffect(() => {
    report.current();
  });
  useLayoutEffect(() => {
    if (!pending || text !== pending.prompt || completed.current === pending.request) return;
    completed.current = pending.request;
    const c = current.current;
    const accepted = !c.blocked && c.submit(pending.mode) === true;
    pacTell({ type: "bot-composer", id, instance, ack: pending.request, accepted });
  }, [id, instance, pending, text]);
  return height;
}
