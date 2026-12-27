import { useEffect, useRef } from "react";

export function useReplyStrokeMotion(streamingText: string | null) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(streamingText);
  // A provider can keep the stream open between bursts. Drive the indicator from visible text.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reset the DOM stroke timer when newly visible text advances
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const changed = previous.current !== streamingText;
    previous.current = streamingText;
    if (!streamingText || !changed) {
      element.removeAttribute("data-pac-text-moving");
      return;
    }
    element.toggleAttribute("data-pac-text-moving", true);
    const idle = window.setTimeout(() => element.removeAttribute("data-pac-text-moving"), 800);
    return () => window.clearTimeout(idle);
  }, [streamingText]);
  return ref;
}
