
import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef } from "react";
import { useGT } from "gt-react";
import { pacBridge, usePacSnapshot, readPacSnapshot } from "../account/pacAccountStore";
import { ChatLoadingLogo } from "./ChatLoadingLogo";
import { pacCache, usePacCached } from "../cache/pacCache";
import { measureConversation, type ConversationLayout } from "./conversationLayout";
import { onDraftOpening } from "../workspace/draftOpening";

import { savedReadingPosition, type PhoneConversationResume } from "./phoneConversationResume";
import "../pacMotion.css";

function layoutOwner(account: ReturnType<typeof readPacSnapshot>) {
  if (!pacBridge()) return "web";
  return account?.account.status === "signed-in" ? account.account.user?.email : null;
}
function layoutKey(owner: string | null | undefined, identity: string | null) {
  const version = ("chat-layout-v1");
  return identity && owner ? JSON.stringify([version, owner, identity]) : null;
}

export function readPhoneReadingPosition(identity: string) {
  const key = layoutKey(layoutOwner(readPacSnapshot()), identity);
  return key
    ? savedReadingPosition(pacCache.read(key)?.data as PhoneConversationResume | undefined)
    : undefined;
}

/** The router signals before it reuses the column for the next conversation. */
export function ChatLayoutRecorder({ identity }: { identity: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const owner = layoutOwner(usePacSnapshot());
  const key = layoutKey(owner, identity);
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- snapshot the visible geometry before navigation or window close
  useLayoutEffect(() => {
    const column = marker.current?.parentElement;
    if (!column || !key) return;
    function capture() {
      if (
        !column ||
        !key ||
        layoutOwner(readPacSnapshot()) !== owner ||
        column.querySelector("[data-pac-chat-preload]")
      )
        return;


      const layout = measureConversation(column);
      if (!layout) return;
      const snapshot = (layout);
      if (snapshot) pacCache.write(key, snapshot);
    }
    function saveOnClose() {
      capture();
      pacCache.flush();
    }
    function onHidden() {
      if (document.visibilityState === "hidden") saveOnClose();
    }
    const unsubscribe = router.subscribe("onBeforeLoad", ({ pathChanged }) => {
      if (pathChanged) capture();
    });
    const unsubscribeDraft = onDraftOpening(capture);
    window.addEventListener("pagehide", saveOnClose);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      unsubscribe();
      unsubscribeDraft();
      window.removeEventListener("pagehide", saveOnClose);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [identity, key, owner, router]);
  return <span ref={marker} hidden />;
}

export function ChatLayoutPreload({
  identity = null,
  transcriptOnly = false,
}: {
  identity?: string | null;
  transcriptOnly?: boolean;
}) {
  const gt = useGT();
  const key = layoutKey(layoutOwner(usePacSnapshot()), identity);
  const layout = usePacCached<ConversationLayout>(key)?.data;
  const frame = transcriptOnly ? layout?.transcript : layout?.page;
  if (!frame?.boxes.length || !frame.width || !frame.height) {
    return <ChatLoadingLogo />;
  }
  return (
    <div
      role="status"
      aria-label={gt`Loading`}
      data-pac-chat-preload=""
      data-pac-preload-motion=""
      className="relative h-full min-h-0 flex-1 overflow-hidden bg-pac-base"
    >
      {frame.boxes.map((box) => (
        <span
          key={[box.shape, box.x, box.y, box.w, box.h].join(":")}
          aria-hidden
          data-pac-skeleton=""
          data-pac-layout-shape={box.shape}
          style={{
            position: "absolute",
            left: (100 * box.x) / frame.width + "%",
            top: (100 * box.y) / frame.height + "%",
            width: (100 * box.w) / frame.width + "%",
            height: (100 * box.h) / frame.height + "%",
          }}
        />
      ))}
    </div>
  );
}
