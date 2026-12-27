import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useRef } from "react";
import { dismissToast, toast } from "./ui";
import type { WorkbookController } from "./workbook";
import type { CommentNotice } from "./types";

export function useCommentNotice(ctl: WorkbookController, onSelect: (sheet: string, ref: string, itemId: string) => void) {
  const go = useRef(onSelect);
  useLayoutEffect(() => { go.current = onSelect; });
  useEffect(() => {
    const active: number[] = [];
    let alive = true;
    const open = async (evt: CommentNotice) => {
      if (ctl.doc.version < evt.version) await ctl.refresh();
      if (!alive) return;
      const sheet = ctl.sheet(evt.sheet);
      if (sheet?.hidden) return toast(ui("该工作表已隐藏，请先取消隐藏"), "info");
      const match = sheet && Object.entries(sheet.comments).find(([, th]) => th.id === evt.threadId);
      if (!match) return toast(ctl.doc.version < evt.version ? ui("正在同步评论，请稍后打开评论面板") : ui("该评论已删除"), "info");
      go.current(evt.sheet, match[0], evt.itemId);
    };
    ctl.onCommentNotice = (evt) => {
      const action = { mention: ui("在评论中提到了你"), reply: ui("回复了你参与的讨论"), comment: ui("添加了评论"),
        reaction: ui("用 {0} 回应了你的留言", evt.emoji) }[evt.kind];
      const name = ctl.sheet(evt.sheet)?.name;
      const place = name ? name + " · " + evt.cell : evt.cell;
      const id = toast(ui("{0}（{1}）", evt.actor + " " + action, place), "info", {
        label: ui("查看"), run: () => void open(evt),
      }, 10000);
      active.push(id);
      if (active.length > 4) active.shift();
    };
    return () => {
      alive = false;
      ctl.onCommentNotice = undefined;
      for (const id of active) dismissToast(id);
    };
  }, [ctl]);
}
