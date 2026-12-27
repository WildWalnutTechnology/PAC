import { ui } from "./i18n.js";
// 个人的文档偏好（飞书「设置 › 文档」）：自动大写句首字母、首行缩进、访问记录。记在本机。

import React, { useState } from "react";

import { Modal, toast } from "./ui.js";

export type PrefKey = "autocap" | "firstindent" | "visits";

// 三项默认都开（和飞书一样）
export function pref(key: PrefKey): boolean {
  try {
    return localStorage.getItem(`docs-pref-${key}`) !== "0";
  } catch {
    return true;
  }
}

export function setPref(key: PrefKey, on: boolean) {
  try {
    if (on) localStorage.removeItem(`docs-pref-${key}`);
    else localStorage.setItem(`docs-pref-${key}`, "0");
  } catch {}
}

const ITEMS: { key: PrefKey; label: string; desc?: string }[] = [
  { key: "autocap", label: ui("自动大写句首字母") },
  { key: "firstindent", label: ui("首行缩进"), desc: ui("关闭后，在行首按 Tab 键将缩进整个段落") },
  { key: "visits", label: ui("访问记录"), desc: ui("关闭后，你访问他人文档时将不会留下记录，但你也无法查看自己文档的访问记录") },
];

export function DocPrefsModal({ onClose }: { onClose: () => void }) {
  const [on, setOn] = useState(() => Object.fromEntries(ITEMS.map((i) => [i.key, pref(i.key)])) as Record<PrefKey, boolean>);
  const flip = (key: PrefKey) => {
    const next = !on[key];
    setPref(key, next);
    setOn({ ...on, [key]: next });
    toast(ui("已保存"));
  };
  return (
    <Modal title={ui("文档偏好设置")} onClose={onClose} width={460} className="prefs-modal">
      <div className="prefs" data-testid="doc-prefs">
        {ITEMS.map((i) => (
          <label key={i.key} className="prefs-item">
            <input type="checkbox" checked={on[i.key]} data-pref={i.key} onChange={() => flip(i.key)} />
            <span className="prefs-main">
              <span className="prefs-label">{i.label}</span>
              {i.desc && <span className="prefs-desc">{i.desc}</span>}
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}
