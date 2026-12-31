// The iPhone opens this app inside a path session. Let Vue keep tool names
// after #, so reloading a tool requests the same entry and launch language.
export function isPhoneSession(frame: Window): boolean {
  return (
    frame !== frame.top &&
    frame.parent === frame.top &&
    /\bPAC-iPhone\//.test(frame.navigator.userAgent) &&
    frame.location.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(frame.location.hostname) &&
    /^\/pac\/app\/catalog\.it-tools\/~s\/[\w-]+\/(?:index\.html)?$/.test(frame.location.pathname)
  );
}

export const phoneSession = typeof window !== "undefined" && isPhoneSession(window);
