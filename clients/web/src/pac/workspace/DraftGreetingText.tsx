import { useMessages } from "gt-react";
import { useEffect, useState } from "react";
import { greetingOccasion, greetingRegion } from "./draftGreeting";
import { draftGreetings } from "./draftGreetingMessages";

export function DraftGreeting({ isChat }: { readonly isChat: boolean }) {
  const message = useMessages();
  const [today, setToday] = useState(() => new Date());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the local clock while a draft stays open overnight.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      const now = new Date();
      setToday(now);
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      clearTimeout(timer);
      timer = setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const region = greetingRegion(window.desktopBridge?.getSystemLocale() || navigator.language);
  const pair = draftGreetings[greetingOccasion(today, region)];
  return message(pair[isChat ? 0 : 1]);
}
