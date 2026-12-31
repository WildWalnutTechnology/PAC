// Deploys and desktop server swaps can invalidate lazy chunks; one reload fetches the fresh index.
// Keyed by build and kept across boots: a chunk loaded after boot can fail on every visit.
const CHUNK_RELOAD_GUARD_KEY = "t3code:chunk-load-reloaded";

export function reloadOnceForChunkLoadError(
  getStorage: () => Storage = () => window.sessionStorage,
  reload: () => void = () => window.location.reload(),
  build = import.meta.env.APP_VERSION,
): boolean {
  let alreadyReloaded: boolean;
  try {
    const storage = getStorage();
    alreadyReloaded = storage.getItem(CHUNK_RELOAD_GUARD_KEY) === build;
    if (!alreadyReloaded) storage.setItem(CHUNK_RELOAD_GUARD_KEY, build);
  } catch {
    // Without storage, the reload guard cannot prevent an infinite loop.
    return false;
  }
  if (alreadyReloaded) return false;
  reload();
  return true;
}

// PAC: TanStack Router also reloads once per missing route chunk, without asking whether the server
// is there. Record its turn as used, so that every reload waits for the server below. Returns whether
// a reload is still allowed: once per build, and once per chunk after that, as the router does.
function takeReload(error: unknown): boolean {
  try {
    const storage = window.sessionStorage;
    const routerKey = `tanstack_router_reload:${error instanceof Error ? error.message : ""}`;
    const unused = !storage.getItem(routerKey);
    storage.setItem(routerKey, "1");
    return unused || storage.getItem(CHUNK_RELOAD_GUARD_KEY) !== import.meta.env.APP_VERSION;
  } catch {
    return false;
  }
}

const servedByHttp = () => /^https?:$/.test(window.location.protocol);

// Browsers cache a failed dynamic import per document, so only a reload can retry it.
const CHUNK_LOAD_ERROR_PREFIXES = [
  "Failed to fetch dynamically imported module", // Chromium
  "error loading dynamically imported module", // Firefox
  "Importing a module script failed", // Safari
  "Unable to preload CSS for ", // Vite
];

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : undefined;
  return (
    message !== undefined && CHUNK_LOAD_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix))
  );
}

// PAC: `stalled` settles after the first look at the server: true while a reload has to wait for it.
export const chunkLoadState: {
  reloadScheduled: boolean;
  stalled: Promise<boolean>;
  error: unknown;
} = { reloadScheduled: false, stalled: Promise.resolve(false), error: undefined };

let pendingOptionalLoads = 0;
const optionalChunkErrors = new WeakSet<object>();
const requiredChunkLoadErrors = new WeakSet<object>();

/** Lets callers with a fallback handle a missing chunk without reloading the app. */
export async function loadOptionalChunk<T>(load: () => Promise<T>): Promise<T> {
  pendingOptionalLoads += 1;
  try {
    return await load();
  } catch (error) {
    if (typeof error === "object" && error !== null) optionalChunkErrors.add(error);
    throw error;
  } finally {
    pendingOptionalLoads -= 1;
  }
}

export function preloadChunk(load: () => Promise<unknown>): void {
  void loadOptionalChunk(load).catch(() => {});
}

/**
 * Marks errors from a user-initiated lazy chunk load as required so a concurrent
 * speculative preload of the same chunk cannot suppress the one-shot reload.
 */
export function trackRequiredChunkLoad<T>(load: () => Promise<T>): Promise<T> {
  let promise: Promise<T>;
  try {
    promise = load();
  } catch (error) {
    if (typeof error === "object" && error !== null) requiredChunkLoadErrors.add(error);
    throw error;
  }
  return promise.catch((error: unknown) => {
    if (typeof error === "object" && error !== null) requiredChunkLoadErrors.add(error);
    throw error;
  });
}

// PAC: a chunk also fails because its server is gone, and a reload then loses the page for good.
// Reload only once the server returns this app again. A gateway can answer for a dead server with an
// error or a sign-in page, so look for the app's own markup. /index.html needs no session.
async function lookForApp(): Promise<"served" | "sign-in" | "other" | "gone"> {
  try {
    const response = await fetch("/index.html", {
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    // A login proxy is alive, and only a page load can renew its expired session.
    if (response.type === "opaqueredirect" || response.status === 401) return "sign-in";
    if (response.status >= 500) return "gone";
    const served = response.ok && (await response.text()).includes('id="boot-shell"');
    return served ? "served" : "other";
  } catch {
    return "gone";
  }
}

const canReload = async () => ["served", "sign-in"].includes(await lookForApp());

const unsavedChecks = new Set<() => boolean>();
const editedFields = new WeakSet<EventTarget>();

/** Holds automatic reloads while `isUnsaved` finds input that lives only in this page. */
export function holdReloadWhile(isUnsaved: () => boolean): void {
  unsavedChecks.add(isUnsaved);
}

function hasUnsavedInput(): boolean {
  if ([...unsavedChecks].some((isUnsaved) => isUnsaved())) return true;
  const fields = document.querySelectorAll<HTMLInputElement>("input, textarea");
  return [...fields].some((field) => editedFields.has(field) && field.value.trim() !== "");
}

// Only typing carries an inputType. Checkboxes and sliders save at once.
function noteTyping(event: Event) {
  if (event.target && "inputType" in event) editedFields.add(event.target);
}

/** The user's own retry. Only a server that is gone would turn it into the browser's error page. */
export async function retryChunkLoad() {
  if (!servedByHttp() || (await lookForApp()) !== "gone") window.location.reload();
}

/** Waits for the delay, or less when the tab is shown again or the network returns. */
function retryDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const wakeups = ["online", "focus", "visibilitychange"];
    const done = () => {
      clearTimeout(timer);
      for (const name of wakeups) window.removeEventListener(name, wake);
      resolve();
    };
    // The network returns for every tab at once. Those in the background keep their own time.
    const wake = () => {
      if (!document.hidden) done();
    };
    // Tabs that lost the server together must not all come back together.
    const timer = setTimeout(done, ms * (0.5 + Math.random()));
    for (const name of wakeups) window.addEventListener(name, wake);
  });
}

async function reloadWhenServed(firstLook: Promise<boolean>) {
  let ready = await firstLook;
  for (let delay = 1_000; !ready; delay = Math.min(delay * 2, 10_000)) {
    await retryDelay(delay);
    ready = await canReload();
  }
  if (hasUnsavedInput()) {
    // The page keeps its "Try again" button, and the person decides.
    chunkLoadState.reloadScheduled = false;
    return;
  }
  if (!reloadOnceForChunkLoadError()) window.location.reload();
}

function scheduleChunkReload(error: unknown, allowed: boolean): boolean {
  // The desktop app loads its files from disk, so its server cannot be the reason.
  if (!servedByHttp()) {
    if (!reloadOnceForChunkLoadError()) return false;
    chunkLoadState.reloadScheduled = true;
    return true;
  }
  if (chunkLoadState.reloadScheduled) return true;
  if (!allowed) return false;
  const firstLook = canReload();
  chunkLoadState.reloadScheduled = true;
  chunkLoadState.error = error;
  chunkLoadState.stalled = firstLook.then((ready) => !ready);
  void reloadWhenServed(firstLook);
  return true;
}

// Registered from the entry before main loads, so main-chunk and route-chunk failures share one decision.
export function handleChunkLoadErrors() {
  const onPreloadError = (event: Event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    const allowed = servedByHttp() && takeReload(payload); // PAC: before the router sees the error.
    if (pendingOptionalLoads > 0 && typeof payload === "object" && payload !== null) {
      // Wait for the microtask checkpoint so the rejecting import's catch handler
      // can tag `payload` before deciding whether the failed chunk was optional.
      setTimeout(() => {
        if (optionalChunkErrors.has(payload) && !requiredChunkLoadErrors.has(payload)) return;
        scheduleChunkReload(payload, allowed);
      }, 0);
      return;
    }
    if (!scheduleChunkReload(payload, allowed)) return;
    // PAC: a prevented import resolves to undefined. While the page waits, it must reject instead.
    if (!servedByHttp()) event.preventDefault();
  };
  window.addEventListener("vite:preloadError", onPreloadError);
  window.addEventListener("input", noteTyping, true); // PAC
  return () => {
    window.removeEventListener("vite:preloadError", onPreloadError);
    window.removeEventListener("input", noteTyping, true); // PAC
  };
}
