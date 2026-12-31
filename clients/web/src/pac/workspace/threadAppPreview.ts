import { entryKindOf, isEmbeddedCapabilityApp } from "../desktop/desktop.logic";

/** Built-in computer controls still use their own handlers. */
export function previewThreadApp(appId: string, formFactor: string | undefined) {
  return formFactor === "phone" && entryKindOf(appId) === "app" && !isEmbeddedCapabilityApp(appId);
}

/** The iOS bridge is installed only in direct gateway frames on this device. */
export function isThreadDesignFrame(address: string) {
  const url = URL.parse(address);
  return (
    !!url &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    /^\/pac\/app\/pac\.paper\/~s\/[\w-]+\//.test(url.pathname)
  );
}
