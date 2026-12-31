import { appVisitorLabel } from "@t3tools/pac-app-sdk/locale";
import { ui, uiLocale, presenceName } from "./i18n";
import { copyWorkbookLink } from "./workbookLinks";
// 顶栏：返回、图标、标题（可改）、收藏、保存状态、在线协作者、分享、更多。

import { useEffect, useRef, useState } from "react";
import { download, request } from "./api";
import { duplicateWorkbook, saveAsTemplate } from "./CopyDialog";
import { I, SheetLogo } from "./icons";
import type { PanelKind } from "./Panels";
import type { Sheet } from "./types";
import { Avatar, Menu, Popover, confirmDialog, relativeTime, toast } from "./ui";
import { copyVersionLink, saveVersion } from "./VersionsPanel";
import type { WorkbookController } from "./workbook";
import { importFile } from "./ImportFile";
import { useNavigation } from "./navigation";
import { PublicShare } from "./PublicShare";
import { canExport } from "./commands";
import { downloadItems, exportUrl } from "./downloadMenu";
import { getVisitor } from "./Mention";
import { isCreator, permissionScope } from "../shared/permissions.js";
import { workbookTag } from "../shared/model.js";
import type { PhoneTool } from "./PhoneTools";

export function TopBar({ ctl, onBack, onOpenPanel, onFind, sheet, focusGrid, showAgent, onAskAgent, onPrint, phone }: {
  phone?: { open: (tool: PhoneTool) => void; expanded: boolean; view: boolean; card: boolean; editing: boolean; tools: boolean };
  showAgent: boolean;
  onAskAgent?: () => void;
  ctl: WorkbookController;
  onBack: () => void;
  onOpenPanel: (k: PanelKind) => void;
  onFind: () => void;
  sheet: Sheet;
  focusGrid: () => void;
  onPrint: () => void;
}) {
  const doc = ctl.doc;
  const [title, setTitle] = useState<string | null>(null);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [share, setShare] = useState<HTMLElement | null>(null);
  const [, tick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelTitle = useRef(false);
  const allowExport = canExport(ctl);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    document.title = `${doc.title}${ctl.versionName ? " · " + ctl.versionName : ""} · PAC Sheets`;
  }, [doc.title, ctl.versionName]);
  useEffect(() => {
    const dl = () => (canExport(ctl) ? download(exportUrl(ctl)) : toast(ui("表格创建者已关闭下载权限"), "error"));
    window.addEventListener("pac-sheets:download-xlsx", dl);
    window.addEventListener("pac-sheets:print", onPrint);
    return () => {
      window.removeEventListener("pac-sheets:download-xlsx", dl);
      window.removeEventListener("pac-sheets:print", onPrint);
    };
  });

  const commitTitle = () => {
    if (title === null) return;
    const t = title.trim() || ui("未命名表格");
    setTitle(null);
    if (!cancelTitle.current && !ctl.readOnly && t !== doc.title) ctl.dispatch([{ type: "title", title: t }], { undoable: false });
  };

  const save = (() => {
    if (ctl.isPublic) return ctl.connected ? ui("只读 · 最近修改：{0}", relativeTime(doc.updatedAt)) : ui("连接中断，正在重试");
    if (ctl.readOnly) return ui("{0} 保存于 {1}", doc.updatedBy ? appVisitorLabel(ui, doc.updatedBy) : "", new Date(doc.updatedAt).toLocaleString(uiLocale));
    switch (ctl.saveState) {
      case "saving":
        return ui("保存中…");
      case "offline":
        if (!ctl.inflightCount()) return ui("已保存，等待同步最新内容");
        if (ctl.backupState === "failed") return ui("离线，备份失败，请勿关闭");
        return ctl.backupState === "stored" ? ui("已离线，改动已存本机") : ui("已离线，正在备份…");
      case "error":
        return ui("保存失败");
      default: {
        const by = doc.updatedBy?.kind && doc.updatedBy.kind !== "user" ? `${doc.updatedBy.label} ` : "";
        return ui("{0}最近修改：{1}", by, relativeTime(doc.updatedAt));
      }
    }
  })();

  const { open } = useNavigation();
  const users = ctl.presence;
  const star = () => {
    const next = !doc.starred;
    ctl.dispatch([{ type: "star", starred: next }], { undoable: false });
    toast(next ? ui("已收藏") : ui("已取消收藏"));
  };
  const recovery = !!phone && (ctl.saveState === "offline" || ctl.saveState === "error" || ctl.localRecords.length > 0);
  const saveIndicator = (
    <div className={`save-state ${ctl.saveState}${ctl.localRecords.length ? " with-records" : ""}`} role="status" title={save}>
      {!phone && !ctl.isPublic && ctl.saveState === "saved" && ctl.connected && <I.check size={12} />}
      <span>{phone && !ctl.isPublic && ctl.saveState === "saved" && ctl.connected ? ui("已同步") : save}</span>
      {ctl.saveState === "offline" && <button className="link-btn" onClick={ctl.retryNow} data-tip={ui("恢复网络后会自动保存")}>{ui("重试")}</button>}
      {!!ctl.localRecords.length && <button className="link-btn local-records-btn" onClick={() => onOpenPanel({ kind: "localRecords" })}>
        {ctl.recordBackupFailed ? ui("记录未备份") : ctl.recordSaving ? ui("记录备份中") : ui("本地记录")}（{ctl.localRecords.length}）
      </button>}
    </div>
  );
  return (
    <div className={phone ? "topbar ph-bar" : "topbar"}>
      {!ctl.isPublic && <button className={phone ? "ph-circle back" : "icon-btn back"} data-tip={ui("返回")} onClick={onBack} aria-label={ui("返回")}>
        {phone ? <I.chevronLeft size={21} /> : <I.back />}
      </button>}
      <SheetLogo size={26} />
      <div className="title-wrap">
        <div className="title-line">
          <input
            ref={inputRef}
            className="title-input"
            value={title ?? doc.title}
            maxLength={200}
            readOnly={ctl.readOnly}
            size={Math.max(4, [...(title ?? doc.title)].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 2 : 1), 0))}
            onFocus={() => { cancelTitle.current = false; setTitle(doc.title); }}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                inputRef.current?.blur();
                focusGrid();
              }
              if (e.key === "Escape") {
                cancelTitle.current = true;
                inputRef.current?.blur();
                focusGrid();
              }
            }}
            aria-label={ui("表格标题")}
          />
          {!ctl.isPublic && <button
            className="icon-btn star"
            disabled={ctl.readOnly}
            data-tip={doc.starred ? ui("取消收藏") : ui("收藏")}
            onClick={star}
            aria-label={doc.starred ? ui("取消收藏") : ui("收藏")}
            aria-pressed={!!doc.starred}
          >
            {doc.starred ? <I.starFill /> : <I.star />}
          </button>}
        </div>
        {!recovery && saveIndicator}
      </div>
      <div className="topbar-right">
        {users.length > 0 && (
          <div className="presence">
            {users.slice(0, 5).map((u) => (
              <span key={u.clientId} className="presence-avatar" style={{ borderColor: u.color }}>
                <Avatar name={presenceName(u)} color={u.color} size={26} title={(u.kind === "bot" || u.kind === "thread" ? ui("{0}（{1}）", u.name, u.kind === "bot" ? "Bot" : "Agent") : presenceName(u)) + " · " + (u.editing ? ui("正在编辑") : ui("正在查看"))} />
              </span>
            ))}
            {users.length > 5 && <span className="presence-more">+{users.length - 5}</span>}
          </div>
        )}
        <button className="icon-btn header-shortcut" data-tip={ui("查找")} onClick={onFind} aria-label={ui("查找")}>
          <I.search />
        </button>
        {!ctl.isPublic && <button className="icon-btn header-shortcut" data-tip={ui("评论")} onClick={() => onOpenPanel({ kind: "comments" })} aria-label={ui("评论")}>
          <I.comment />
        </button>}
        {!ctl.readOnly && <button className="icon-btn header-shortcut" data-tip={ui("历史记录")} onClick={() => onOpenPanel({ kind: "history" })} aria-label={ui("历史记录")}>
          <I.history />
        </button>}
        {showAgent && (
          <button className="btn ask-agent" aria-label={ui("询问 Agent")} disabled={!onAskAgent} onClick={onAskAgent}
            title={onAskAgent ? ui("把选区和版本带入草稿") : ui("请先保存，并选择不超过 50 个区域")}>
            <I.agent size={17} /><span>{ui("询问 Agent")}</span>
          </button>
        )}
        {!phone && !ctl.isPublic && <button className="btn primary share" aria-label={ui("分享")} aria-expanded={!!share} onClick={(e) => setShare(share ? null : e.currentTarget)}>
          <I.share size={15} /><span>{ui("分享")}</span>
        </button>}
        {phone?.tools && <button className="ph-circle ph-insert" aria-label={phone.expanded ? ui("收起工具") : ui("插入")} disabled={phone.editing}
          onClick={() => phone.open(phone.expanded ? null : "insert")}>
          {phone.expanded ? <I.close size={20} /> : <I.plus size={21} />}
        </button>}
        <button className={phone ? "ph-circle" : "icon-btn"} data-tip={ui("更多")} onClick={(e) => setMore(e.currentTarget)} aria-label={ui("更多")}>
          <I.more size={phone ? 22 : 16} />
        </button>
      </div>
      {recovery && saveIndicator}
      {share && (
        <Popover anchor={share} onClose={() => setShare(null)} placement="bottom-end">
          <div className="share-panel">
            <div className="share-title">{ui("分享「{0}」", doc.title)}</div>
            <div className="share-row">
              <span className="share-icon">
                <I.link />
              </span>
              <div>
                <div>{ui("这台云电脑上的人和 Agent 都可以编辑")}</div>
                <div className="muted">{ui("Agent 可以通过表格工具读写这份表格，改动会实时出现在这里")}</div>
              </div>
            </div>
            {!ctl.readOnly && <PublicShare id={doc.id} />}
            <div className="share-permissions">
              <div className="share-permissions-title"><I.lock size={15} /> {ui("权限设置")}</div>
              {([["copy", ui("复制内容")], ["export", ui("创建副本、打印和下载")]] as const).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <select
                    className="select"
                    aria-label={label}
                    value={permissionScope(doc, key)}
                    disabled={ctl.readOnly || !isCreator(doc, getVisitor())}
                    onChange={(e) => {
                      const settings = { [key]: e.target.value };
                      // 首次拆分旧的总开关时，另一项保持原有效权限。
                      if (key === "copy" && doc.settings?.export === undefined) settings.export = permissionScope(doc, "export");
                      try {
                        ctl.dispatch([{ type: "settings", settings }], { undoable: false });
                      } catch (error) {
                        toast(error instanceof Error ? error.message : ui("权限更新失败"), "error");
                      }
                    }}
                  >
                    <option value="everyone">{ui("所有可阅读的人")}</option>
                    <option value="owner">{ui("仅创建者")}</option>
                  </select>
                </label>
              ))}
              {(!isCreator(doc, getVisitor()) || ctl.readOnly) && (
                <div className="muted">{ctl.readOnly ? ui("历史版本沿用当前表格权限") : doc.createdBy ? ui("仅创建者可修改权限") : ui("此表格未记录创建者，无法设置仅创建者权限")}</div>
              )}
            </div>
            <div className="share-actions">
              <button
                className="btn primary"
                onClick={() => {
                  void copyWorkbookLink(doc.id, { sheet: sheet.id, version: ctl.versionId }, ui("表格"));
                  setShare(null);
                }}
              >
                {ui("复制链接")}
              </button>
              <button
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(doc.id).then(() => toast(ui("已复制表格 ID，可让 Agent 用它读写这份表格")));
                  setShare(null);
                }}
              >
                {ui("复制表格 ID")}
              </button>
            </div>
          </div>
        </Popover>
      )}
      {more && (
        <Popover anchor={more} onClose={() => setMore(null)} placement="bottom-end">
          <Menu
            onClose={() => setMore(null)}
            width={phone ? 276 : 200}
            items={ctl.isPublic ? [
              { label: ui("查找"), icon: <I.search />, onClick: onFind },
                ...(phone && !phone.card ? [{ label: phone.view ? ui("收起视图工具") : ui("视图与缩放"), icon: <I.zoomIn />, disabled: phone.editing,
                  onClick: () => phone.open(phone.view ? null : "view") }] : []),
              ...(phone ? [] : [{ label: ui("快捷键"), icon: <I.keyboard />, onClick: () => onOpenPanel({ kind: "shortcuts" }) }]),
            ] : [
              ...(phone ? [
                ...(allowExport && phone.tools ? [{ label: ui("导出表格"), icon: <I.download />, disabled: phone.editing || ctl.saveState !== "saved",
                  onClick: () => phone.open("export") }] : []),
                { label: ui("分享"), icon: <I.share />, onClick: () => setShare(more) },
                ...(!ctl.readOnly ? [{ label: doc.starred ? ui("取消收藏") : ui("收藏"), icon: doc.starred ? <I.starFill /> : <I.star />, onClick: star }] : []),
                { label: ui("查找"), icon: <I.search />, onClick: onFind },
                { label: ui("评论"), icon: <I.comment />, onClick: () => onOpenPanel({ kind: "comments" }) },
                ...(showAgent ? [{ label: ui("询问 Agent"), icon: <I.agent />, disabled: !onAskAgent, onClick: onAskAgent }] : []),
                ...(phone && !phone.card ? [{ label: phone.view ? ui("收起视图工具") : ui("视图与缩放"), icon: <I.zoomIn />, disabled: phone.editing,
                  onClick: () => phone.open(phone.view ? null : "view") }] : []),
                ...(phone.tools ? [{ label: phone.expanded && !phone.view ? ui("收起工具") : ui("全部工具"), icon: <I.menu />, disabled: phone.editing, onClick: () => phone.open(phone.expanded && !phone.view ? null : "tools") }] : []),
                "-" as const,
              ] : []),
              ...(allowExport ? [
                {
                  label: ui("创建副本"),
                  icon: <I.copy />,
                  disabled: ctl.saveState !== "saved",
                  onClick: () => duplicateWorkbook(doc, ctl.versionId, ctl.versionName),
                },
                ...(getVisitor()?.kind === "user" ? [{
                  label: ui("保存为我的模板"),
                  icon: <I.template />,
                  disabled: ctl.saveState !== "saved",
                  onClick: () => saveAsTemplate(doc, ctl.versionId, ctl.versionName),
                }] : []),
                {
                  label: ui("下载为"),
                  icon: <I.download />,
                  submenu: downloadItems(ctl, sheet, onPrint, () => window.dispatchEvent(new Event("pac-sheets:export-image"))),
                },
                { label: ui("打印"), icon: <I.print />, onClick: onPrint },
              ] : []),
              {
                label: ui("导入"),
                icon: <I.upload />,
                onClick: () => importFile(open),
              },
              "-",
              ...(!ctl.readOnly ? [
                { label: ui("我的提醒"), icon: <I.clock />, onClick: () => onOpenPanel({ kind: "reminders" }) },
                { label: ui("历史记录"), icon: <I.history />, onClick: () => onOpenPanel({ kind: "history" }) },
              ] : []),
              ...(ctl.localRecords.length ? [{ label: ui("本地记录"), icon: <I.history />, onClick: () => onOpenPanel({ kind: "localRecords" }) }] : []),
              {
                label: ui("另存为版本"),
                disabled: ctl.readOnly || ctl.saveState !== "saved",
                icon: <I.copy />,
                onClick: () => saveVersion(ctl, () => onOpenPanel({ kind: "versions" })),
              },
              { label: ui("查看已保存版本"), icon: <I.template />, onClick: () => onOpenPanel({ kind: "versions" }) },
              { label: ui("快捷键"), icon: <I.keyboard />, onClick: () => onOpenPanel({ kind: "shortcuts" }) },
              "-",
              {
                label: ui("删除"),
                disabled: ctl.readOnly || ctl.saveState !== "saved",
                icon: <I.trash />,
                danger: true,
                onClick: () => open(null, async () => {
                  const match = workbookTag(doc.id, doc.version);
                  if (!await confirmDialog({ title: ui("删除表格"), message: ui("「{0}」将移到回收站，可在回收站中恢复。", doc.title), okText: ui("删除"), danger: true })) return false;
                  if (ctl.saveState !== "saved") {
                    toast(ui("还有改动未保存，请保存后再删除"), "info");
                    return false;
                  }
                  try {
                    await request(`api/workbooks/${doc.id}`, { method: "DELETE", headers: { "If-Match": match } });
                    toast(ui("已移到回收站"));
                    return true;
                  } catch (error) {
                    toast(error instanceof Error ? error.message : ui("删除失败，请重试"), "error");
                    return false;
                  }
                }),
              },
            ]}
          />
        </Popover>
      )}
    </div>
  );
}

export function VersionBanner({ ctl }: { ctl: WorkbookController }) {
  const name = ctl.versionName;
  return (
    <div className="version-banner">
      <I.history size={15} />
      <span title={name}>{ui("正在查看版本「{0}」", name)}</span>
      <b>{ui("只读")}</b>
      <button className="link-btn version-copy-link" aria-label={ui("复制版本链接")} data-tip={ui("复制版本链接")}
        onClick={() => void copyVersionLink(ctl.id, ctl.versionId)}><I.link size={15} /><span>{ui("复制版本链接")}</span></button>
      <button
        className="btn mini primary"
        onClick={() => {
          const u = new URL(location.href);
          u.searchParams.delete("version");
          u.searchParams.delete("comment");
          location.href = u.toString();
        }}
      >
        {ui("回到源文档")}
      </button>
    </div>
  );
}
