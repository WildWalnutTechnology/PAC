import { serverFetch } from "@/lib/relay-server";

// Only packaged PAC desktop and native iOS/iPad hosts start these reads. A
// missing handoff, a different initial conversation or a failed request uses the regular API.
const openingParams = new URLSearchParams(globalThis.location?.search);
const nonce = openingParams.get("pacStart");
const rawHost = openingParams.get("pacHost");
const hostOrigin =
  rawHost && (rawHost === "t3code://app" || /^http:\/\/127\.0\.0\.1:\d+$/u.test(rawHost))
    ? rawHost
    : "t3code://app";
const taken = new Set<string>();
export const desktopOpening = !!nonce && window.parent !== window;

// A reload of just this frame must go straight to the API. The handoff
// belongs to this document only, even if it left some responses unused.
if (desktopOpening) {
  const address = new URL(location.href);
  address.searchParams.delete("pacStart");
  address.searchParams.delete("pacHost");
  history.replaceState(history.state, "", address);
}

// The first peripheral read and the composer's focus probe can arrive
// together. Only overlap identical GETs during the first handoff.
let loadingModels: Promise<Response> | undefined;
export function openingModels(path: string, init: RequestInit) {
  if (!desktopOpening || init.signal?.aborted) return serverFetch(path, init);
  if (loadingModels) {
    return loadingModels.then(
      (response) => {
        init.signal?.throwIfAborted();
        return response.bodyUsed ? serverFetch(path, init) : response.clone();
      },
      // An aborted focus probe must not cancel a separate catalog read.
      () => serverFetch(path, init),
    );
  }
  if (taken.has(path)) return serverFetch(path, init);
  loadingModels = openingFetch(path, init).finally(() => {
    loadingModels = undefined;
  });
  return loadingModels;
}

export async function openingFetch(path: string, init?: RequestInit): Promise<Response> {
  if (!nonce || window.parent === window || taken.has(path)) return serverFetch(path, init);
  taken.add(path);
  const { port1, port2 } = new MessageChannel();
  const body = await new Promise<ArrayBuffer | null>((resolve) => {
    const finish = (value: ArrayBuffer | null) => {
      port1.close();
      clearTimeout(timeout);
      init?.signal?.removeEventListener("abort", abort);
      resolve(value);
    };
    const abort = () => finish(null);
    // Wait for a network response only if the parent has the request.
    let timeout = window.setTimeout(abort, 120);
    if (init?.signal?.aborted) return abort();
    init?.signal?.addEventListener("abort", abort, { once: true });
    port1.onmessageerror = abort;
    port1.onmessage = ({ data }) => {
      if (data === "pending") {
        clearTimeout(timeout);
        timeout = window.setTimeout(abort, 1_500);
      } else finish(data instanceof ArrayBuffer ? data : null);
    };
    try {
      window.parent.postMessage({ source: "pac-opening", nonce, path }, hostOrigin, [port2]);
    } catch {
      abort();
    }
  });
  return body ? new Response(body) : serverFetch(path, init);
}
