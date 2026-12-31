import type { PacApi } from "../api";
import { currentPacApi, pacApiScope } from "../cache/pacCache";

// Only the controller window holds this approval. No storage API, cloud sync, tool
// payload or renderer state may contain the login entry or the key that protects it.
async function protect(bytes: Uint8Array<ArrayBuffer>) {
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    return { key, iv, data };
  } catch {
    return null;
  } finally {
    bytes.fill(0);
  }
}

interface Approval {
  readonly binding: string;
  readonly protectedEntry: ReturnType<typeof protect>;
  // Only a verified entry with no outstanding submission is available for use.
  pending: symbol | null;
}

// A new PAC account/connection gets a different API object. Drop the whole
// registry on pagehide as well, including pages kept in the back/forward cache.
let lifetime = Symbol();
let approvals = new WeakMap<PacApi, Map<string, Approval>>();
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    lifetime = Symbol();
    approvals = new WeakMap();
  });
}

export type RemoteUnlockGrant = NonNullable<ReturnType<typeof remoteUnlockGrant>>;

/** Open only after a direct controller proof. The chat and device come from
 * the active viewer, never the text of an Agent tool call. */
export function remoteUnlockGrant(
  api: PacApi,
  thread: string,
  target: string,
  endpoint: string,
  binding: unknown,
) {
  const scope = pacApiScope(api);
  if (
    !scope ||
    !thread ||
    !target ||
    !endpoint ||
    typeof binding !== "string" ||
    !/^[0-9a-f]{64}:[0-9]{1,20}$/u.test(binding) ||
    currentPacApi(api) !== api ||
    !globalThis.crypto?.subtle
  )
    return null;

  // A viewer can stay mounted in the back/forward cache. Its closures hold
  // opaque tokens, never a reference to the old registry or a pending entry.
  const page = lifetime;
  const owner = Symbol();
  const slot = JSON.stringify([thread, target]);
  const identity = JSON.stringify([scope, endpoint, binding]);
  if (!approvals.has(api)) approvals.set(api, new Map());
  const slots = () => {
    if (page !== lifetime) return;
    if (currentPacApi(api) !== api || pacApiScope(api) !== scope) {
      approvals.delete(api);
      return;
    }
    return approvals.get(api);
  };
  const existing = slots()?.get(slot);
  if (existing && existing.binding !== identity) slots()?.delete(slot);
  const current = () => {
    const entry = slots()?.get(slot);
    return entry?.binding === identity ? entry : undefined;
  };
  const discard = () => {
    if (current()?.pending === owner) slots()?.delete(slot);
  };

  return {
    approved: () => current()?.pending === null,
    stage(bytes: Uint8Array) {
      slots()?.set(slot, {
        binding: identity,
        protectedEntry: protect(bytes.slice()),
        pending: owner,
      });
    },
    // Only promote after a successful submission receipt AND the Mac reporting
    // an unlocked desktop. A failed attempt never leaves a reusable approval.
    async confirm() {
      const entry = current();
      if (entry?.pending !== owner) return false;
      const protectedEntry = await entry.protectedEntry;
      if (current() !== entry || entry.pending !== owner) return false;
      if (!protectedEntry) {
        discard();
        return false;
      }
      entry.pending = null;
      return true;
    },
    async use(submit: (bytes: Uint8Array) => boolean) {
      const entry = current();
      if (entry?.pending !== null) return false;
      // Claim before yielding. A simultaneous request cannot submit twice.
      entry.pending = owner;
      try {
        const sealed = await entry.protectedEntry;
        if (!sealed || current() !== entry || entry.pending !== owner) return false;
        const bytes = new Uint8Array(
          await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, sealed.key, sealed.data),
        );
        try {
          return current() === entry && entry.pending === owner && submit(bytes);
        } finally {
          bytes.fill(0);
        }
      } catch {
        return false;
      }
    },
    discard,
    revoke() {
      if (current()) slots()?.delete(slot);
    },
  };
}
