// oxlint-disable effecttsgo/global-timers -- runs in the page itself, outside any Effect runtime.
/**
 * `openDirect` as the page sees it. A MessagePort cannot cross the context bridge, so the preload
 * posts it to the page's window and this function, run in the page with
 * `contextBridge.executeInMainWorld`, resolves with it. It is serialized: no imports, no closures.
 */
export function pageOpenDirect(
  dial: (input: unknown) => Promise<string>,
): (input: unknown) => Promise<MessagePort> {
  return (input) =>
    new Promise((resolve, reject) => {
      let requestId: string | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const early: MessageEvent[] = [];
      const finish = () => {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
      };
      const onMessage = (event: MessageEvent) => {
        const data: unknown = event.data;
        if (event.source !== window || typeof data !== "object" || data === null) return;
        const tag = (data as { pacRemoteScreenPort?: unknown }).pacRemoteScreenPort;
        if (typeof tag !== "string") return;
        if (requestId === null) {
          early.push(event);
          return;
        }
        const port = event.ports[0];
        if (tag !== requestId || port === undefined) return;
        event.stopImmediatePropagation();
        finish();
        resolve(port);
      };
      window.addEventListener("message", onMessage);
      dial(input).then(
        (id) => {
          requestId = id;
          // The port is posted before the call returns; one that has not come by now never will.
          timer = setTimeout(() => {
            finish();
            reject(new Error("The direct connection was lost before it reached this window."));
          }, 10_000);
          for (const event of early.splice(0)) onMessage(event);
        },
        (error: unknown) => {
          finish();
          reject(error);
        },
      );
    });
}
