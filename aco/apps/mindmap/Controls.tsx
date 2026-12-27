import { ui } from "./i18n.js";
import React from "react";
import { I } from "./icons.js";
import { MOD, Popover, type Anchor } from "./ui.js";
import { layouts, themes, type Layout, type Theme, type Topic } from "./model.js";

export type Popup = { name: "theme" | "layout" | "more" | "topic" | "peers" | "keys" | "zoom" | "format" | "detail" | "link" | "canvas" | "export" | "paste"; anchor: Anchor };

export function Tool({ name, icon, text, active, disabled, onClick, className = "" }: {
  name: string; icon?: React.ReactNode; text?: string; active?: boolean; disabled?: boolean;
  onClick: (target: HTMLElement) => void; className?: string;
}) {
  return <button type="button" className={"mm-tool " + className} title={name} aria-label={name}
    aria-pressed={active} disabled={disabled} onClick={(event) => onClick(event.currentTarget)}>
    {icon}{text && <span>{text}</span>}
  </button>;
}

function LayoutIcon({ kind }: { kind: Layout }) {
  return (
    <svg viewBox="0 0 36 24" width="36" height="24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      {kind === "standard" ? <>
        <rect x="13" y="9" width="10" height="6" rx="1.5" fill="currentColor" />
        <path d="M13 12H9V5H2M9 12v7H2m21-7h4V5h7m-7 7v7h7" />
      </> : kind === "downward" ? <>
        <rect x="13" y="2" width="10" height="6" rx="1.5" fill="currentColor" />
        <path d="M18 8v10M6 18v-5h24v5M2 20h8m4 0h8m4 0h8" />
      </> : <g transform={kind === "left" ? "translate(36 0) scale(-1 1)" : ""}>
        <rect x="2" y="9" width="10" height="6" rx="1.5" fill="currentColor" />
        <path d="M12 12h20M18 12V4h14m-14 8v8h14" />
      </g>}
    </svg>
  );
}

export function MapOptions({ popup, root, compact, setStyle, close }: {
  popup: Popup; root: Topic; compact: boolean; setStyle: (style: Partial<Topic>) => void; close: () => void;
}) {
  const layout = root.layout ?? "right";
  return (
    <Popover anchor={popup.anchor} placement="bottom-end" onClose={close}>
      <div className="mm-options">
        {popup.name === "layout" ? <>
          <div className="mm-caption">{ui("导图布局")}{compact && (layout === "standard" || layout === "downward") && " " + ui("· 窄屏已自动排布")}</div>
          <div className="mm-layouts">
            {(Object.keys(layouts) as Layout[]).map((kind) =>
              <button key={kind} aria-pressed={layout === kind} onClick={() => {
                setStyle(layout === kind ? { layout: kind } : {
                  layout: kind, rightNodeCount: kind === "standard" ? Math.ceil(root.children.length / 2) : root.children.length,
                });
                close();
              }}>
                <LayoutIcon kind={kind} />{ui(layouts[kind])}
              </button>
            )}
          </div>
          <div className="mm-caption">{ui("分支连线")}</div>
          <div className="mm-switch">
            <Tool name={ui("曲线")} text={ui("曲线")} active={root.branchShape !== "polyline"} onClick={() => setStyle({ branchShape: "bight" })} />
            <Tool name={ui("折线")} text={ui("折线")} active={root.branchShape === "polyline"} onClick={() => setStyle({ branchShape: "polyline" })} />
          </div>
        </> : <>
          <div className="mm-caption">{ui("主题配色")}</div>
          {(Object.keys(themes) as Theme[]).map((kind) => {
            const preset = themes[kind];
            const active = (root.pacTheme ?? "colorful") === kind;
            return <button className="mm-theme" key={kind} aria-pressed={active} onClick={() => setStyle({ pacTheme: kind })}>
              <span>{ui(preset.name)}</span>
              {preset.colors.slice(0, 4).map((color) => <i key={color} style={{ background: color }} />)}
              {active && <I.check />}
            </button>;
          })}
          <div className="mm-caption">{ui("主题形状")}</div>
          <div className="mm-switch">
            <Tool name={ui("默认形状")} text={ui("默认")} active={!root.pacShape} onClick={() => setStyle({ pacShape: undefined })} />
            <Tool name={ui("圆角矩形")} text={ui("圆角")} active={root.pacShape === "round"} onClick={() => setStyle({ pacShape: "round" })} />
            <Tool name={ui("胶囊形状")} text={ui("胶囊")} active={root.pacShape === "pill"} onClick={() => setStyle({ pacShape: "pill" })} />
            {layout !== "downward" && <Tool name={ui("下划线")} text={ui("线条")} active={root.pacShape === "line"} onClick={() => setStyle({ pacShape: "line" })} />}
          </div>
        </>}
      </div>
    </Popover>
  );
}

const keys = () => [
  [ui("编辑主题"), ui("双击 / F2 / 空格")], [ui("添加子主题"), "Tab"], [ui("添加同级主题"), "Enter"],
  [ui("导图中插入父主题"), "Shift + Tab"], [ui("大纲中缩进 / 提升"), "Tab / ⇧ Tab"],
  [ui("提升一级"), "Alt + ←"], [ui("编辑时换行"), "Shift + Enter"],
  [ui("大纲中拆分主题"), ui("光标放在文字中间按 Enter")],
  [ui("多选主题"), ui("{0} + 单击", MOD)], [ui("连续选择"), ui("Shift + 单击 / ↑ ↓")],
  [ui("画布框选"), ui("Shift + 拖动空白处")], [ui("追加框选"), ui("{0} + Shift + 拖动", MOD)],
  [ui("全选可见主题"), MOD + " + A"], [ui("为所选分支插入父主题"), MOD + " + Enter"],
  [ui("添加关联线"), ui("Alt + 拖动主题")],
  [ui("选择相邻主题"), "↑ ↓ ← →"], [ui("调整顺序"), "Alt + ↑ / ↓"], [ui("展开或收起分支"), "/"],
  [ui("标记完成"), MOD + " + Shift + Enter"], [ui("查找主题和描述"), MOD + " + F"],
  [ui("查找和替换"), MOD === "⌘" ? "⌘ + ⌥ + F" : "Ctrl + H"],
  [ui("加粗 / 斜体 / 下划线"), MOD + " + B / I / U"], [ui("删除分支"), "Delete"], [ui("复制、粘贴大纲"), MOD + " + C / V"], [ui("撤销 / 重做"), MOD + " + Z / ⇧Z"],
  [ui("平移画布"), ui("拖动空白处 / 空格 + 拖动")], [ui("缩放"), ui("{0} + 滚轮", MOD)], [ui("适应画布"), "0"], [ui("退出编辑或全屏"), "Esc"],
];
export function Shortcuts({ anchor, close }: { anchor: Anchor; close: () => void }) {
  return (
    <Popover anchor={anchor} placement="top-start" onClose={close}>
      <div className="mm-shortcuts">
        <div className="mm-caption">{ui("思维导图快捷键")}</div>
        {keys().map(([action, value]) => <div key={action}><span>{action}</span><span>{value}</span></div>)}
      </div>
    </Popover>
  );
}

export function HeightHandle({ height, onResize, onSave }: {
  height: number; onResize: (value: number | null) => void; onSave: (height: number) => void;
}) {
  const origin = React.useRef<{ y: number; height: number } | null>(null);
  const limit = (value: number) => Math.max(280, Math.min(1000, Math.round(value)));
  return (
    <div className="mm-resize" title={ui("拖动调整高度")} role="separator" aria-label={ui("调整导图高度")}
      aria-orientation="horizontal" aria-valuenow={height} aria-valuemin={280} aria-valuemax={1000} tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        origin.current = { y: e.clientY, height };
      }}
      onPointerMove={(e) => {
        if (origin.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
          onResize(limit(origin.current.height + e.clientY - origin.current.y));
        }
      }}
      onPointerUp={(e) => {
        if (!origin.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const next = limit(origin.current.height + e.clientY - origin.current.y);
        if (next !== origin.current.height) onSave(next);
        origin.current = null;
        onResize(null);
      }}
      onLostPointerCapture={() => { origin.current = null; onResize(null); }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        e.stopPropagation();
        onSave(limit(height + (e.key === "ArrowUp" ? -20 : 20)));
      }}
    />
  );
}
