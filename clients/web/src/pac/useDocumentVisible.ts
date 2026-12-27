import { useSyncExternalStore } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";

const visible = () => getDocumentActivity().visible;

/** Pause background work on hide, without re-rendering on focus changes between app windows. */
export function useDocumentVisible() {
  return useSyncExternalStore(subscribeDocumentActivity, visible, visible);
}
