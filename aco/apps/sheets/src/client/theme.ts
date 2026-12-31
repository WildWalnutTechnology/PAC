// 深浅色：跟随系统或 PAC 窗口的设置（窗口会设置 iframe 的 color-scheme，prefers-color-scheme 回答的就是它）。
import { useEffect, useState, useSyncExternalStore } from "react";

const mq = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

// 手机身份和可用空间分开。平板分屏保留触控公式键、折叠工具栏与菜单返回，
// 但不接管宿主导航，也不切换到手机首页或手机模板。
const ua = globalThis.navigator?.userAgent ?? "";
const phoneHost = typeof location !== "undefined" && new URLSearchParams(location.search).get("pac_layout") === "phone";
const touch = typeof matchMedia === "function" ? matchMedia("(any-pointer: coarse)") : null;
const fixedPhone = !/iPad/i.test(ua) && (phoneHost || /iPhone|iPod/i.test(ua));
const allowTouchPhone = !/iPad|Macintosh|Windows NT|CrOS|X11/i.test(ua);
function phoneDevice() {
  if (fixedPhone) return true;
  if (!allowTouchPhone || !touch?.matches || typeof screen === "undefined") return false;
  const shortSide = Math.min(screen.width, screen.height);
  return shortSide > 0 && shortSide <= 500;
}
const narrowTouch = typeof matchMedia === "function" ? matchMedia(
  "(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-width: 959px) and (max-height: 450px)",
) : null;

export function sheetLayout() {
  return phoneDevice() ? "phone" : narrowTouch?.matches ? "compact" : "regular";
}

const observeLayout = (notify: () => void) => {
  narrowTouch?.addEventListener("change", notify);
  touch?.addEventListener("change", notify);
  return () => {
    narrowTouch?.removeEventListener("change", notify);
    touch?.removeEventListener("change", notify);
  };
};

export function useSheetLayout() {
  return useSyncExternalStore(observeLayout, sheetLayout, () => "regular" as const);
}

export function useCompactControls() {
  return useSheetLayout() !== "regular";
}

export function isDark() {
  return !!mq?.matches;
}

export function useDark() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    if (!mq) return;
    const on = () => setDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return dark;
}

/** 画布和图表用的颜色 */
export const LIGHT = {
  surface: "#ffffff",
  text: "#1f2329",
  textSub: "#646a73",
  grid: "#e4e5e7",
  headerBg: "#f5f6f7",
  headerLine: "#dee0e3",
  headerSelBg: "#e1eaff",
  headerFullBg: "#c8d9ff",
  blue: "#3370ff",
  selFill: "rgba(51,112,255,0.10)",
  freeze: "#bbbfc4",
  link: "#3370ff",
  comment: "#ff8800",
  chipText: "#1f2329",
  checkboxBorder: "#bbbfc4",
  chartGrid: "#eff0f1",
  chartAxis: "#bbbfc4",
};

export const DARK: typeof LIGHT = {
  surface: "#1a1a1a",
  text: "#ebebeb",
  textSub: "#a6a6a6",
  grid: "#2e2e2e",
  headerBg: "#222222",
  headerLine: "#373737",
  headerSelBg: "#1f2c47",
  headerFullBg: "#25407a",
  blue: "#4c88ff",
  selFill: "rgba(76,136,255,0.18)",
  freeze: "#5c5c5c",
  link: "#6fa0ff",
  comment: "#ff9a2e",
  chipText: "#1f2329",
  checkboxBorder: "#5c5c5c",
  chartGrid: "#2e2e2e",
  chartAxis: "#5c5c5c",
};

const PHONE_LIGHT = {
  ...LIGHT, blue: "#00845f", grid: "#dde7e3", headerBg: "#f1f5f4", headerLine: "#dae4e0",
  headerSelBg: "#ccebdc", headerFullBg: "#b8e4d0", selFill: "rgba(0,132,95,0.09)", freeze: "#b5c7bf",
};
const PHONE_DARK = {
  ...DARK, blue: "#56d9ac", headerSelBg: "#164135", headerFullBg: "#195542", selFill: "rgba(86,217,172,0.14)",
};
export const colors = () => phoneDevice() ? (isDark() ? PHONE_DARK : PHONE_LIGHT) : (isDark() ? DARK : LIGHT);

/** 深色下：用户填了浅色底但没设文字颜色时，文字用深色保证看得清 */
export function readableOn(bg: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? "#1f2329" : "#ebebeb";
}
