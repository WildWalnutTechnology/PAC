// WebKit 在 beforeunload 到 pagehide 之间仍可能运行 React 副作用和定时器，
// 此时新发起的请求会被浏览器拒绝。只暂停可重启的查询、订阅和光标广播。
let leaving = false;
const listeners = new Set<() => void>();

function setLeaving(value: boolean) {
  if (leaving === value) return;
  leaving = value;
  for (const notify of listeners) notify();
}

if (typeof window !== "undefined") {
  let resume: number | undefined;
  window.addEventListener("beforeunload", () => {
    setLeaving(true);
    // 取消离页或目标加载失败时，当前页面不会收到 pageshow。
    window.clearTimeout(resume);
    resume = window.setTimeout(() => setLeaving(false), 1000);
  });
  window.addEventListener("pagehide", () => {
    window.clearTimeout(resume);
    setLeaving(true);
  });
  window.addEventListener("pageshow", () => {
    window.clearTimeout(resume);
    setLeaving(false);
  });
}

export const isLeaving = () => leaving;

export function duringPageVisit(start: () => void | (() => void)) {
  let stop: void | (() => void);
  const sync = () => {
    stop?.();
    stop = leaving ? undefined : start();
  };
  listeners.add(sync);
  sync();
  return () => {
    listeners.delete(sync);
    stop?.();
  };
}
