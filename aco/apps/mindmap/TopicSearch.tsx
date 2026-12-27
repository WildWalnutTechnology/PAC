import { ui } from "./i18n.js";
import React, { useLayoutEffect, useRef, useState } from "react";
import { Tool } from "./Controls.js";
import { I } from "./icons.js";
import { label, type Topic } from "./model.js";
import { applyReplacements, replacements, type Find, type Replacements } from "./replacements.js";
import { Dialog, type Notice } from "./ui.js";
import type { MapHistory } from "./MindEditor.js";

export const initialSearch: Find = { query: "", sensitive: false, scope: "all", replace: false };

export function TopicSearch({ branch, hideDone, results, find, setFind, apply, toast, jump, close }: {
  branch: Topic; hideDone: boolean; results: Topic[]; find: Find; setFind: (find: Find) => void;
  apply?: MapHistory["apply"]; toast: Notice; jump: (id: string) => void; close: () => void;
}) {
  const [cursor, setCursor] = useState<string>();
  const [replacement, replace] = useState("");
  const [preview, confirm] = useState<Replacements>();
  const input = useRef<HTMLInputElement>(null);
  const index = Math.max(0, results.findIndex((n) => n.id === cursor));
  const current = results[index];
  const changing = !!apply && find.replace;
  useLayoutEffect(() => {
    if (find.query || cursor) jump(current?.id ?? "");
  }, [current?.id, find.query, find.sensitive, find.scope]);

  function search(fields: Partial<Find>) {
    setCursor(undefined);
    setFind({ ...find, ...fields });
    if (fields.query?.trim() === "") jump("");
  }
  function step(offset: number) {
    if (!current) return;
    const next = results[(index + results.length + offset) % results.length];
    if (current === next) jump(current.id);
    setCursor(next.id);
  }
  function commit(plan: Replacements) {
    if (!apply) return;
    confirm(undefined);
    try {
      if (!apply((root) => {
        if (branch.id !== plan.branch || hideDone !== plan.hideDone) throw new Error(ui("查找范围已变动，请重新查找"));
        return applyReplacements(root, plan);
      })) return;
      toast(ui("已替换 {0} 个主题中的 {1} 处文字", plan.edits.size, plan.count), "ok");
      if (plan.edits.size === 1 && results.length > 1) step(1);
      else setCursor(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("无法替换，原文已保留"), "error");
    }
  }
  function prepare(all: boolean) {
    if (!apply || !current) return;
    try {
      const plan = replacements(branch.id, all ? results : [current], find, replacement, hideDone, branch.pacNote?.done);
      if (!plan.count) {
        toast(plan.skipped ? ui("引用名称受保护，请进入主题单独编辑") : ui("替换前后文字相同"), "info");
      } else if (all) confirm(plan);
      else commit(plan);
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("无法替换"), "error");
    }
  }
  return <div role="search" className="mm-finder" onKeyDown={(e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (e.target === input.current) step(e.shiftKey ? -1 : 1);
      else prepare(e.ctrlKey || e.metaKey);
    }
  }}>
    <div className="mm-search">
      {apply ? <Tool name={changing ? ui("收起替换") : ui("展开替换")} icon={<I.chevronRight className={changing ? "rot90" : ""} />}
        onClick={() => search({ replace: !changing, scope: "all" })} /> : <I.search />}
      <input ref={input} type="search" aria-label={ui("查找主题和描述")} placeholder={ui("查找主题和描述")} autoFocus
        value={find.query} maxLength={4096} onChange={(e) => search({ query: e.target.value })} />
      <Tool name={ui("区分大小写")} text="Aa" active={find.sensitive} onClick={() => search({ sensitive: !find.sensitive })} />
      <span aria-live="polite" title={ui("匹配的主题")}>{current ? index + 1 : 0} / {results.length}</span>
      <Tool name={ui("上一个匹配")} icon={<I.chevronLeft />} disabled={!current} onClick={() => step(-1)} />
      <Tool name={ui("下一个匹配")} icon={<I.chevronRight />} disabled={!current} onClick={() => step(1)} />
      <Tool name={ui("关闭查找")} icon={<I.close />} onClick={close} />
    </div>
    {changing && <div className="mm-search mm-replace">
      <input aria-label={ui("替换为")} placeholder={ui("替换为")} maxLength={8192} value={replacement} onChange={(e) => replace(e.target.value)} />
      <select aria-label={ui("查找范围")} value={find.scope} onChange={(e) => search({ scope: e.target.value as Find["scope"] })}>
        <option value="all">{ui("全部")}</option><option value="title">{ui("标题")}</option><option value="description">{ui("描述")}</option>
      </select>
      <Tool name={ui("替换当前主题")} text={ui("替换本条")} disabled={!current} onClick={() => prepare(false)} />
      <Tool name={ui("全部替换")} text={ui("全部替换")} disabled={!current} onClick={() => prepare(true)} />
    </div>}
    {changing && preview && <Dialog className="mm-import mm-replace-preview" title={ui("确认全部替换")} close={() => confirm(undefined)}>
      <div className="mm-dialog-head"><strong>{ui("将替换 {0} 个主题中的 {1} 处文字", preview.edits.size, preview.count)}</strong>
        <Tool name={ui("关闭预览")} icon={<I.close />} onClick={() => confirm(undefined)} />
      </div>
      <p>
        {preview.hideDone
          ? ui("包含当前范围内折叠的主题，跳过隐藏的已完成分支。可以一次撤销。")
          : ui("包含当前范围内折叠的主题。可以一次撤销。")}
        {preview.skipped > 0 && " " + ui("已跳过 {0} 处引用名称。", preview.skipped)}
      </p>
      <div className="mm-preview">
        {Array.from(preview.edits.values()).slice(0, 6).map(({ item, title, description }) =>
          <section key={item.id}>
            <strong>{label(item)}</strong>
            {title != null && <div>{ui("新标题　{0}", title)}</div>}
            {description != null && <><div>{ui("原描述")}　{item.pacNote?.description}</div><div>{ui("新描述")}　{description.trim() || ui("（清空）")}</div></>}
          </section>
        )}
        {preview.edits.size > 6 && <small>{ui("另有 {0} 个主题", preview.edits.size - 6)}</small>}
      </div>
      <div className="mm-dialog-actions">
        <button type="button" onClick={() => confirm(undefined)}>{ui("取消")}</button>
        <button type="button" className="mm-primary" onClick={() => commit(preview)}>{ui("确认替换")}</button>
      </div>
    </Dialog>}
  </div>;
}
