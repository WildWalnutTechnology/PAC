import { ui } from "./i18n.js";
// 版本管理（飞书「在文档中使用版本管理功能」）：标题旁的版本切换器。
// 一组版本 = 主文档 + 它下面带 versionOf 的子文档；每个版本独立编辑，可随时切换、新建。

import React, { useEffect, useState } from "react";
import { api, type DocMeta, type DocVersion } from "./api.js";
import { I } from "./icons.js";
import { Popover, promptDialog, relTime, toast } from "./ui.js";
import { whoName } from "./agents.js";

export function VersionSwitcher({ doc, docs, reading, onOpen }: { doc: DocMeta; docs: DocMeta[]; reading: boolean; onOpen: (id: string) => void }) {
  const rootId = doc.versionOf ?? doc.id;
  const hasVersions = !!doc.versionOf || docs.some((d) => d.versionOf === doc.id && !d.trashedAt);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [list, setList] = useState<DocVersion[]>([]);
  useEffect(() => {
    if (!anchor) return;
    api.listVersions(doc.id).then(setList, () => setList([]));
  }, [anchor, doc.id]);
  if (!hasVersions) return null;
  const create = async () => {
    const name = (await promptDialog({ title: ui("创建新版本"), body: ui("新版本会复制当前版本的内容，并可独立编辑"), placeholder: ui("例如 V2.0"), ok: ui("创建") }))?.trim();
    if (!name) return;
    try {
      const v = await api.createVersion(doc.id, name);
      setAnchor(null);
      onOpen(v.id);
      toast(ui("已创建版本 {0}", name));
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("创建版本失败"), "error");
    }
  };
  return (
    <>
      <button className="version-chip" title={ui("切换版本")} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        {doc.versionOf ? doc.versionName || ui("版本") : ui("主版本")}
        <I.chevronDown size={11} />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="version-pop">
            <div className="version-head">{ui("文档版本")}</div>
            {list.map((v) => (
              <button key={v.id} className={`version-item ${v.id === doc.id ? "on" : ""}`} onClick={() => { setAnchor(null); if (v.id !== doc.id) onOpen(v.id); }}>
                <span className="version-name">{v.main ? ui("主版本") : v.versionName}</span>
                <span className="muted small">{v.createdBy ? `${whoName(v.createdBy)} · ` : ""}{ui("更新于 {0}", relTime(v.updatedAt))}</span>
                {v.id === doc.id && <I.check size={14} />}
              </button>
            ))}
            {!reading && (
              <button className="version-new" onClick={create}>
                <I.plus size={13} /> {ui("创建新版本")}
              </button>
            )}
            <div className="muted small version-tip">{rootId !== doc.id ? ui("每个版本独立编辑，互不影响。主版本仍在原位置。") : ui("每个版本独立编辑，互不影响。")}</div>
          </div>
        </Popover>
      )}
    </>
  );
}
