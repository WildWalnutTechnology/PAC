import type { ComponentProps } from "react";
import { ChatMarkdown } from "@/components/ChatMarkdown";
import { MessageBoundary } from "@/components/MessageBoundary";
import { hasComposerMarkup } from "./PacBotText";
import { pacPhone } from "./PacChrome";
import { ThreadRefText } from "@/components/ThreadRefs";

// Keep ordinary messages on the original one-component render path.
export function renderPacSentText(props: ComponentProps<typeof ThreadRefText>) {
  const { text, peers, everyone } = props;
  if (!pacPhone || !hasComposerMarkup(text)) {
    return <ThreadRefText {...props} />;
  }
  return (
    <MessageBoundary fallbackText={text}>
      <div data-pac-sent-text="">
        <ChatMarkdown text={text} mentionPeers={peers} everyone={everyone} />
      </div>
    </MessageBoundary>
  );
}
