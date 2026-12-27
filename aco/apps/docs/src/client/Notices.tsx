import { ui } from "./i18n.js";
// 通知（飞书「使用当前文档通知功能」「关注文档更新」）：顶栏铃铛 + 通知列表。
// 关注的文档被别人修改、有人评论、有人 @ 你时出现在这里；点一条打开对应文档。

import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, subscribeDocs, type Notice } from "./api.js";
import { commentAnchor } from "../shared/links.js";
import { I } from "./icons.js";
import { Popover, relTime, toast } from "./ui.js";
import { WhoAvatar, whoName } from "./agents.js";
import { PERM_NAMES, settingsApi } from "./settings.js";

export function useNotices(docId: string) {
  const [items, setItems] = useState<Notice[]>([]);
  const [unread, setUnread] = useState(0);
  const request = useRef(0);
  const refresh = useCallback(() => {
    const seq = ++request.current;
    api.listNotifications().then(
      (r) => {
        if (seq !== request.current) return;
        setItems(r.items);
        setUnread(r.unread);
      },
      () => {},
    );
  }, []);
  useEffect(() => {
    refresh();
    const incoming = subscribeDocs("inbox", refresh);
    const sharing = subscribeDocs("tree", refresh);
    window.addEventListener("focus", refresh);
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 30_000);
    return () => {
      request.current++;
      incoming();
      sharing();
      window.removeEventListener("focus", refresh);
      clearInterval(t);
    };
  }, [refresh, docId]);
  const markRead = useCallback(
    (ids?: string[]) => {
      const seq = ++request.current;
      setItems((list) => list.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)));
      api.readNotifications(ids).then((r) => {
        if (seq === request.current) setUnread(r.unread);
      }, refresh);
    },
    [refresh],
  );
  return { items, unread, refresh, markRead, setItems };
}

function noticeText(n: Notice) {
  const by = n.by ? whoName(n.by) : ui("有人");
  if (n.type === "mention") return n.inDoc ? ui("{0} 在文档中提到了你", by) : ui("{0} 在评论中提到了你", by);
  if (n.type === "comment") return ui("{0} 发表了评论", by);
  if (n.type === "reaction") return ui("{0} 回应了你的评论", by);
  if (n.type === "task" && n.reason === "reminder") return ui("你设置的任务提醒");
  if (n.type === "task") return n.reason === "due" ? ui("{0} 更新了任务的截止日期", by) : ui("{0} 分配了任务给你", by);
  if (n.type === "review") {
    return n.accepted ? ui("{0} 接受了修订建议", by) : ui("{0} 拒绝了修订建议", by);
  }
  const raw = String(n.perm ?? "");
  // role:<角色> 是阅读 / 编辑 / 管理权限；move:<文件夹> 是申请移动
  if (raw.startsWith("move:")) {
    const where = ui("「{0}」", n.targetTitle ?? ui("我的文档库"));
    if (n.type === "request") return ui("{0} 申请将文档移动到{1}", by, where);
    if (n.type === "granted") return ui("{0} 同意并移动了文档到{1}", by, where);
    if (n.type === "denied") return ui("{0} 拒绝了你的移动申请", by);
  }
  const ROLE: Record<string, string> = { "role:view": ui("阅读"), "role:edit": ui("编辑"), "role:manage": ui("管理") };
  const perm = ROLE[raw] ?? (n.perm ? PERM_NAMES[n.perm as keyof typeof PERM_NAMES] : ui("权限"));
  if (n.type === "share") return ui("{0} 邀请你协作（{1}）", by, ({ view: ui("可阅读"), edit: ui("可编辑"), manage: ui("可管理") } as Record<string, string>)[n.role ?? "view"] ?? ui("可阅读"));
  if (n.type === "request") return ui("{0} 申请{1}权限", by, perm);
  if (n.type === "granted") return ui("{0} 同意了你的{1}权限申请", by, perm);
  if (n.type === "denied") return ui("{0} 拒绝了你的{1}权限申请", by, perm);
  if (n.type === "owner") return ui("{0} 将文档所有权转移给了你", by);
  return n.count && n.count > 1 ? ui("{0} 等更新了文档（{1} 次）", by, n.count) : ui("{0} 更新了文档", by);
}

export function NoticeBell({
  docId = "",
  onOpen,
  menu = false,
  circle = false,
}: {
  docId?: string;
  onOpen: (docId: string, anchor?: string | null) => void;
  menu?: boolean;
  circle?: boolean;
}) {
  const { items, unread, markRead, refresh, setItems } = useNotices(docId);
  // 权限申请：所有者在通知里直接同意 / 拒绝
  const settle = (n: Notice, approve: boolean) => {
    settingsApi.settle(n.id, approve).then(
      (r) => {
        setItems((list) => list.map((x) => (x.id === n.id ? { ...x, read: true, status: (r.status as Notice["status"]) ?? (approve ? "approved" : "rejected") } : x)));
        if (!n.read) markRead([n.id]);
        toast(approve ? ui("已同意申请") : ui("已拒绝申请"));
      },
      (e) => toast(e.message || ui("操作失败"), "error"),
    );
  };
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [scope, setScope] = useState<"doc" | "all">("all");
  const list = scope === "doc" ? items.filter((n) => n.docId === docId) : items;
  return (
    <>
      <button
        className={`${menu ? "menu-row" : circle ? "pd-circle" : "icon-btn"} ${anchor ? "on" : ""}`}
        title={ui("通知")}
        aria-expanded={!!anchor}
        aria-label={unread ? ui("通知（{0} 条未读）", unread) : ui("通知")}
        onClick={(e) => {
          if (!anchor) refresh();
          setAnchor(anchor ? null : e.currentTarget);
        }}
      >
        {menu ? <><span className="menu-row-icon"><I.bell /></span><span className="menu-row-label">{ui("通知")}</span></> : <I.bell size={circle ? 21 : 16} />}
        {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="notice-pop">
            <div className="notice-head">
              {docId ? <div className="seg">
                <button className={scope === "all" ? "on" : ""} onClick={() => setScope("all")}>
                  {ui("全部")}
                </button>
                <button className={scope === "doc" ? "on" : ""} onClick={() => setScope("doc")}>
                  {ui("当前文档")}
                </button>
              </div> : <strong>{ui("通知")}</strong>}
              <button className="link-btn" disabled={!unread} onClick={() => markRead()}>
                {ui("全部已读")}
              </button>
            </div>
            <div className="notice-list">
              {list.length === 0 && (
                <div className="notice-empty">
                  <I.bell size={32} />
                  <p>{ui("暂无通知")}</p>
                  <span>{ui("关注文档后，文档更新、评论和 @ 你的消息会出现在这里")}</span>
                </div>
              )}
              {list.map((n) => (
                <React.Fragment key={n.id}>
                <button
                  className={`notice-item ${n.read ? "" : "unread"}`}
                  onClick={() => {
                    if (!n.read) markRead([n.id]);
                    setAnchor(null);
                    onOpen(n.docId, commentAnchor(n.threadId) ?? n.blockId);
                  }}
                >
                  {n.by ? <WhoAvatar who={n.by} size={28} /> : <span className="notice-dot-icon"><I.bell size={14} /></span>}
                  <span className="notice-main">
                    <span className="notice-line">
                      <b>{noticeText(n)}</b>
                      <span className="notice-time">{relTime(n.at)}</span>
                    </span>
                    <span className="notice-doc">{n.title || ui("未命名文档")}</span>
                    {n.quote && <span className="notice-quote">{n.quote}</span>}
                    {n.text && <span className="notice-text">{n.text}</span>}
                    {n.type === "task" && <span className="notice-text">{n.due ? ui("截止 {0}", n.due) : ui("无截止日期")}</span>}
                    {n.type === "request" && n.status && (
                      <span className="notice-status">{n.status === "approved" ? ui("已同意") : ui("已拒绝")}</span>
                    )}
                  </span>
                </button>
                {n.type === "request" && !n.status && (
                  <div className="notice-actions" style={{ paddingLeft: 52 }}>
                    <button className="btn primary" onClick={() => settle(n, true)}>{ui("同意")}</button>
                    <button className="btn" onClick={() => settle(n, false)}>{ui("拒绝")}</button>
                  </div>
                )}
                </React.Fragment>
              ))}
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}
