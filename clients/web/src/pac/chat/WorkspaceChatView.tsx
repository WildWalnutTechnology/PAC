import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { type ComponentProps, useLayoutEffect, useState } from "react";
import ChatView from "~/components/ChatView";
import { environmentThreadStateAtom } from "~/state/threads";
import { ChatLayoutPreload } from "./ChatLayoutPreload";

/** Keep the same detail stream from the rail click to the first render of the conversation. */
function OpeningThread({ thread }: { thread: ScopedThreadRef }) {
  useAtomMount(environmentThreadStateAtom(thread.environmentId, thread.threadId));
  return <ChatLayoutPreload identity={scopedThreadKey(thread)} />;
}

/** Give the project list a paint before mounting the editor. A running editor can switch
 * server threads in place, so this only applies on the very first mount of the route view. */
export function WorkspaceChatView(props: ComponentProps<typeof ChatView>) {
  const router = useRouter();
  const [opening, setOpening] = useState(() => router.state.location.state.pacWorkEntry === true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- let the browser paint the new sidebar before laying out the composer.
  useLayoutEffect(() => {
    if (!opening) return;
    const task = window.setTimeout(() => setOpening(false), 0);
    return () => window.clearTimeout(task);
  }, [opening]);
  if (!opening) return <ChatView {...props} />;
  return props.routeKind === "server" ? <OpeningThread thread={props} /> : null;
}
