import { ui } from "./i18n";
import { fileFormat } from "../shared/fileFormats.js";
import { type WorkbookPosition } from "./workbookLinks";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

type BeforeOpen = () => Promise<boolean>;
type Navigation = {
  open: (id: string | null, beforeOpen?: BeforeOpen, position?: WorkbookPosition) => void;
  beforeLeave: { current: BeforeOpen | null };
  replace: (url: URL) => void;
};

export function validId(value: string) {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

export function fileTarget(value: string | null) {
  if (!value || value.length > 4096 || /[\x00-\x1F]/.test(value)) return false;
  const format = fileFormat(value);
  return !!format && format !== "txt";
}

export function useUnloadWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const leave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [active]);
}

function currentView() {
  const params = new URLSearchParams(location.search);
  const appTarget = params.get("pac_target");
  const version = params.get("version");
  return { target: appTarget ?? params.get("target"), version, file: !version && fileTarget(appTarget) };
}

function step(): number | undefined {
  const value = history.state?.pacSheetsStep;
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function useWorkbookNavigation() {
  const [view, setView] = useState(currentView);
  const beforeLeave = useRef<BeforeOpen | null>(null);
  const switching = useRef(false);
  const current = useRef({ step: step() ?? 0, href: location.href });

  // 切工作表或筛选视图只改当前地址。正在处理浏览器后退时，不改变目标历史项。
  const replace = useCallback((url: URL) => {
    if (step() !== current.current.step) return;
    history.replaceState(history.state, "", url);
    current.current.href = url.href;
  }, []);

  const navigate = useCallback(async (id?: string | null, beforeOpen?: BeforeOpen, position?: WorkbookPosition) => {
    if (switching.current || (id != null && !validId(id) && !fileTarget(id))) return;
    const active = current.current;
    const restore = () => {
      // popstate 触发时浏览器已经移动过。按差值退回，保留原本的后退和前进栈。
      const next = step();
      if (next != null && next !== active.step) history.go(active.step - next);
      else if (location.href !== active.href) history.replaceState({ ...history.state, pacSheetsStep: active.step }, "", active.href);
    };
    switching.current = true;
    try {
      if (id === undefined && document.querySelector(".dialog-mask, dialog[open]")) return restore();
      if (beforeLeave.current && !await beforeLeave.current()) return restore();
      if (beforeOpen && !await beforeOpen()) return restore();

      const entry = step();
      if (id !== undefined) {
        const url = new URL(active.href);
        url.searchParams.delete("pac_target");
        url.searchParams.delete("target");
        if (id) url.searchParams.set(fileTarget(id) ? "pac_target" : "target", id);
        for (const key of ["sheet", "range", "version", "view", "comment"]) url.searchParams.delete(key);
        if (id && position) {
          for (const [key, value] of Object.entries(position)) if (value) url.searchParams.set(key, value);
        }
        history.pushState({ pacSheetsStep: (entry ?? active.step) + 1 }, "", url);
      } else if (entry === undefined) {
        history.replaceState({ ...history.state, pacSheetsStep: active.step + 1 }, "");
      }
      current.current = { step: step()!, href: location.href };
      setView(currentView());
    } finally {
      switching.current = false;
    }
  }, []);

  useEffect(() => {
    history.replaceState({ ...history.state, pacSheetsStep: current.current.step }, "");
    const pop = () => {
      if (step() === current.current.step && current.current.href === location.href) return;
      void navigate();
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [navigate]);

  return { view, beforeLeave, replace, open: navigate };
}

// 从编辑器、全局对话框或稍后点击的通知打开文件，都检查此时正在编辑的工作簿。
export const NavigationContext = createContext<Navigation | null>(null);
export function useNavigation() {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error(ui("缺少工作簿导航"));
  return navigation;
}
