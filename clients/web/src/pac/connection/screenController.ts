import {
  isScreenHostNonce,
  isScreenTargetId,
  screenHostProofMessage,
} from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { pacApiScope } from "../cache/pacCache";
import type { ScreenMode } from "./remoteScreenSession";

const STORE = "controllers";

function openKeyStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("pac-screen-control", 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Controller storage is busy"));
    };
    request.onsuccess = () => (blocked ? request.result.close() : resolve(request.result));
  });
}

function storedKey(
  db: IDBDatabase,
  scope: string,
  candidate?: CryptoKeyPair,
): Promise<CryptoKeyPair | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, candidate ? "readwrite" : "readonly");
    const store = tx.objectStore(STORE);
    const request = store.get(scope);
    let result: CryptoKeyPair | undefined;
    request.onsuccess = () => {
      result = request.result as CryptoKeyPair | undefined;
      if (!result && candidate) {
        // A readwrite transaction serializes simultaneous first-use tabs. Its committed key wins.
        try {
          store.add(candidate, scope);
          result = candidate;
        } catch (error) {
          // DataCloneError is synchronous in WebKit. Don't lose it in an IDB event handler.
          tx.abort();
          reject(error);
        }
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("Controller storage aborted"));
    tx.onerror = () => reject(tx.error);
  });
}

async function controllerKey(scope: string): Promise<CryptoKeyPair | undefined> {
  const db = await openKeyStore();
  try {
    const existing = await storedKey(db, scope);
    if (existing) return existing;
    const candidate = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    return await storedKey(db, scope, candidate);
  } finally {
    db.close();
  }
}

function base64Url(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

/** A public key for the request and one proof per socket. The private key stays in this closure. */
export async function prepareScreenController(api: PacApi, mode: ScreenMode, target: string) {
  const identity = isScreenTargetId(target) ? await loadIdentity(pacApiScope(api)) : undefined;
  const proof = (signal: AbortSignal) => {
    let used = false;
    const proveHost = async (message: Record<string, unknown>) => {
      if (
        !identity ||
        used ||
        signal.aborted ||
        message.mode !== mode ||
        message.target !== target ||
        !isScreenHostNonce(message.nonce)
      )
        throw new Error();
      used = true;
      const text = new TextEncoder();
      const signature = await crypto.subtle
        .sign(
          { name: "ECDSA", hash: "SHA-256" },
          identity.key.privateKey,
          text.encode(screenHostProofMessage(message.nonce, mode, target, identity.publicKey)),
        )
        .catch(() => undefined);
      if (!signature) return { signature: "", fingerprint: undefined };
      const digest = await crypto.subtle.digest("SHA-256", text.encode(identity.publicKey));
      const fingerprint = Array.from(new Uint8Array(digest, 0, 6), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      return { signature: base64Url(signature), fingerprint };
    };
    return proveHost;
  };
  return {
    fields: identity ? { hostControllerKey: identity.publicKey } : {},
    proof,
  };
}

/**
 * Start the key lookup alongside the direct address lookup. One viewer attempt has one
 * storage budget even on fallback. Each route still needs its own ticket and challenge.
 */
export function createScreenTicketIssuer(
  api: PacApi,
  mode: ScreenMode,
  target: string,
  options?: { readonly requireIdentity: boolean },
) {
  const lookup = prepareScreenController(api, mode, target);
  return async function issue<T extends { ticket: string } = { ticket: string }>(
    path: string,
    signal: AbortSignal,
    extra: Readonly<Record<string, unknown>> = {},
  ) {
    const controller = await lookup;
    signal.throwIfAborted();
    if (options?.requireIdentity && !controller.fields.hostControllerKey)
      throw new Error("Controller identity unavailable");
    const answer = await api.post<T>(
      path,
      {
        mode,
        ...extra,
        ...controller.fields,
      },
      { signal },
    );
    return { ...answer, proveHost: controller.proof(signal) };
  };
}

async function loadIdentity(scope: string | null) {
  if (!scope) return undefined;
  let timeout: number | undefined;
  try {
    // Storage can stall or reject structured cloning of a private key. The session then runs without a controller key.
    const key = await Promise.race([
      controllerKey(scope),
      new Promise<undefined>((resolve) => {
        timeout = window.setTimeout(resolve, 2_500);
      }),
    ]);
    if (!key || key.privateKey.extractable) return undefined;
    const publicKey = base64Url(await crypto.subtle.exportKey("raw", key.publicKey));
    return { key, publicKey };
  } catch {
    return undefined;
  } finally {
    window.clearTimeout(timeout);
  }
}
