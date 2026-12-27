import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";

import "./windowRest.css";

/**
 * Marks `<html>` while nobody is looking at this window, so windowRest.css can hold the ambient
 * loops. A window left open beside another app never becomes hidden, so the page keeps drawing
 * every display frame for them unless it is told to stop.
 */
export function markWindowRest(): () => void {
  const root = document.documentElement;
  const sync = () => {
    const { visible, focused } = getDocumentActivity();
    root.toggleAttribute("data-pac-window-resting", !visible || !focused);
  };
  const unsubscribe = subscribeDocumentActivity(sync);
  sync();
  return () => {
    unsubscribe();
    root.removeAttribute("data-pac-window-resting");
  };
}
