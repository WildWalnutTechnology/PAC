import { ui } from "./i18n";
import { createPacAppBridge, type PacAppBridge } from "@t3tools/pac-app-sdk/browser";
import { useEffect, useLayoutEffect, useState } from "react";
import { fileTarget, NavigationContext, useWorkbookNavigation, validId } from "./navigation";
import { OpenedFile } from "./OpenedFile";
import { Home } from "./Home";
import { DialogHost, Toasts, Tooltip } from "./ui";
import { VersionController, WorkbookController } from "./workbook";
import { I } from "./icons";
import { publicToken } from "./publicMode";
import { PublicController } from "./publicWorkbook";
import { usePhoneLayout } from "./theme";

const editorUnavailable = ui("编辑器未能加载，请检查连接后重试");

export function App() {
  const phone = usePhoneLayout();
  useLayoutEffect(() => {
    // 弹窗和菜单挂在 body 上，和表格共用同一布局。
    document.documentElement.toggleAttribute("data-sheets-phone", phone);
    return () => document.documentElement.removeAttribute("data-sheets-phone");
  }, [phone]);
  const navigation = useWorkbookNavigation();
  const { open } = navigation;
  // 公开链接只认链接里的标识，不看地址里的表格和版本。
  const { target, version, file } = publicToken ? { target: "public", version: null, file: false } : navigation.view;
  const [bridge, setBridge] = useState<PacAppBridge | null>(null);
  const [loaded, setLoaded] = useState<{ ctl: WorkbookController; Editor: typeof import("./Editor").Editor } | null>(null);
  const ctl = loaded?.ctl;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoaded(null);
    setError(null);
    if (!target || file) return;
    if (!validId(target) || (version && !validId(version))) {
      setError(ui("无效的表格或历史版本"));
      return;
    }
    let alive = true;
    const c = publicToken ? new PublicController() : version ? new VersionController(target, version) : new WorkbookController(target);
    // 首页和只读文件预览不需要加载编辑工具。打开工作簿时与数据请求并行加载。
    const editor = import("./Editor").catch(() => { throw new Error(editorUnavailable); });
    Promise.all([c.load(), editor]).then(
      ([, { Editor }]) => alive && setLoaded({ ctl: c, Editor }),
      (e) => {
        if (!alive) return;
        alive = false;
        c.dispose();
        setError(e.status === 404 ? (version ? ui("版本不存在、已移入回收站或已过期") : ui("这份表格不存在或已被删除")) : e.message ?? ui("加载失败"));
      },
    );
    return () => {
      if (!alive) return;
      alive = false;
      c.dispose();
    };
  }, [target, version, file]);

  useEffect(() => {
    if (!(ctl instanceof VersionController || ctl instanceof PublicController)) return;
    const refresh = () => setError(!ctl.unavailable ? null : ctl.isPublic ? ui("链接无效或已停止分享") : ui("该版本或源表格已移入回收站"));
    refresh();
    return ctl.subscribe(refresh);
  }, [ctl]);

  useEffect(() => {
    if (window.parent === window) return;
    const host = createPacAppBridge({ appId: "pac.sheets" });
    host.onNavigate((id) => {
      if (!document.querySelector(".dialog-mask, dialog[open]") && (id === null || validId(id) || (!publicToken && fileTarget(id)))) void open(id);
    });
    host.announceReady({ navigate: true });
    setBridge(host);
    return () => host.dispose();
  }, [open]);

  useEffect(() => {
    if (!bridge || !phone) return;
    const announce = (active: boolean) => {
      window.parent.postMessage({ type: "pac.app.phoneNavigation", appId: "pac.sheets", active }, "*");
    };
    const leave = () => announce(false);
    const enter = () => announce(true);
    enter();
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", enter);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", enter);
      leave();
    };
  }, [bridge, phone]);

  useEffect(() => {
    if (!ctl || error || !target) bridge?.reportContext({});
  }, [bridge, ctl, error, target]);

  return (
    <NavigationContext.Provider value={navigation}>
      {!target && <Home onOpen={open} phone={phone} />}
      {target && file && <OpenedFile key={target} target={target} />}
      {target && !file && error && (
        <div className="load-error">
          <div>{error}</div>
          {error === editorUnavailable && <button className="btn" onClick={() => location.reload()}>{ui("重新加载")}</button>}
          {version && validId(target) && <button className="btn" onClick={() => open(target)}>{ui("回到源文档")}</button>}
          {!publicToken && <button className="btn primary" onClick={() => open(null)}>
            {ui("返回表格列表")}
          </button>}
        </div>
      )}
      {target && !file && !error && !ctl && <Skeleton />}
      {target && !file && !error && loaded && ctl && ctl.id === target && ctl.versionId === (version ?? "") &&
        <loaded.Editor bridge={bridge} key={target + ":" + ctl.versionId} ctl={ctl} onBack={() => open(null)} />}
      <Toasts />
      <Tooltip />
      <DialogHost />
    </NavigationContext.Provider>
  );
}

function Skeleton() {
  return (
    <div className="skeleton">
      <div className="sk-top">
        <I.back />
        <span className="sk-bar" style={{ width: 180 }} />
      </div>
      <div className="sk-tool">
        {Array.from({ length: 18 }).map((_, i) => (
          <span key={i} className="sk-dot" />
        ))}
      </div>
      <div className="sk-grid" />
    </div>
  );
}
