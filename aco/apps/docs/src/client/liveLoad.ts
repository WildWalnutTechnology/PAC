const SETTLE_MS = 160;
const FALLBACK_MS = 60_000;

/**
 * 跟随变更事件重新加载。页面隐藏时不请求，回到页面再加载。
 * 正文保存只改修改时间、不发 tree 事件，断线期间的事件也不会补发，所以可见时每分钟再加载一次。
 */
export function liveLoad<T>({ load, subscribe, onData, onFirstError }: {
  load: () => Promise<T>;
  subscribe: (listener: () => void) => () => void;
  onData: (data: T) => void;
  /** 还没有任何数据时加载失败；之后的失败保留已有数据。 */
  onFirstError: () => void;
}) {
  let live = true;
  let request = 0;
  let applied = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const visible = () => document.visibilityState === "visible";
  const reload = () => {
    clearTimeout(settle);
    const seq = ++request;
    load().then(
      (data) => {
        if (!live || seq < applied) return;
        applied = seq;
        onData(data);
      },
      () => {
        if (live && !applied) onFirstError();
      },
    );
  };
  const reloadVisible = () => {
    if (visible()) reload();
  };
  const off = subscribe(() => {
    clearTimeout(settle);
    if (visible()) settle = setTimeout(reloadVisible, SETTLE_MS);
  });
  const timer = setInterval(reloadVisible, FALLBACK_MS);
  document.addEventListener("visibilitychange", reloadVisible);
  reload();
  return {
    reload,
    stop() {
      live = false;
      off();
      clearTimeout(settle);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", reloadVisible);
    },
  };
}
