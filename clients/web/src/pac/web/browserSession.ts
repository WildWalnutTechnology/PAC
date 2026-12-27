import { WEB_ACCESS } from "@t3tools/pac-contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { chatImages } from "../cache/chatImages";
import { pacCache } from "../cache/pacCache";

// A standalone session has no managed public share domain.
export const webComputerOrigin = (): string | null => null;

const signOutChannel = "pac:web:sign-out";

function forgetWorkspace() {
  pacCache.clear();
  void chatImages.clear().catch(() => {});
  try {
    // Loopback storage may be shared with another local build.
    for (const key of Object.keys(localStorage))
      if (key.startsWith("pac:web:visit:")) localStorage.removeItem(key);
  } catch {
    // Browser storage may be disabled. The server has already revoked the credential.
  }
}

/** Sign out every tab open on this origin. */
export function watchWebSignOut() {
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(signOutChannel);
  const leave = () => {
    if (leaving) return;
    forgetWorkspace();
    window.location.replace(WEB_ACCESS.signedOut);
  };
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) window.location.reload();
  };
  channel?.addEventListener("message", leave);
  window.addEventListener("pageshow", restored);
  return () => {
    channel?.close();
    window.removeEventListener("pageshow", restored);
  };
}

let leaving: Promise<void> | undefined;

async function signOut() {
  const response = await fetch(WEB_ACCESS.logout, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Sign-out failed");
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(signOutChannel);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is origin-scoped and has no targetOrigin parameter.
    channel.postMessage("signed-out");
    channel.close();
  }
  forgetWorkspace();
  window.location.replace(WEB_ACCESS.signedOut);
}

export function signOutWebComputer() {
  return (leaving ??= signOut().catch(() => {
    leaving = undefined;
    throw new Error(m(msg("Couldn’t sign out. Check your connection and try again.")));
  }));
}
