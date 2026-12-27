import { ui, uiLocale, listSeparator } from "./i18n";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isFormulaCell } from "../shared/formula.js";
import { changedStyles } from "../shared/revisionDiff.js";
import { I } from "./icons";
import { Popover } from "./ui";
import type { Line, Raw, Sheet, Style, Thread } from "./types";

const fields: Record<keyof Style, string> = {
  ff: ui("字体"), fs: ui("字号"), b: ui("加粗"), i: ui("斜体"), u: ui("下划线"), s: ui("删除线"), fc: ui("文字颜色"), bg: ui("填充色"),
  ha: ui("水平对齐"), va: ui("垂直对齐"), wrap: ui("文字换行"), nf: ui("数字格式"), quotePrefix: ui("按文本输入"),
  bt: ui("上边框"), br: ui("右边框"), bb: ui("下边框"), bl: ui("左边框"), link: ui("超链接"), rot: ui("文字旋转"), vt: ui("竖排"),
  runs: ui("局部格式"), img: ui("图片"), imgSize: ui("图片尺寸"), files: ui("附件"), remind: ui("日期提醒"),
};
const names = {
  left: ui("靠左"), center: ui("居中"), right: ui("靠右"), top: ui("顶部"), middle: ui("居中"), bottom: ui("底部"),
  overflow: ui("溢出"), wrap: ui("换行"), clip: ui("截断"),
  thin: ui("细线"), medium: ui("中粗线"), thick: ui("粗线"), dashed: ui("虚线"), dotted: ui("点线"), double: ui("双线"),
};
const none = <span className="muted">{ui("无")}</span>;
const unset = <span className="muted">{ui("默认")}</span>;
const missing = <span className="muted">{ui("无此位置")}</span>;

function color(value: string) {
  return <><span className="revision-swatch" style={{ backgroundColor: value }} />{value}</>;
}

function format(style: Style | undefined, key: keyof Style, text: string): ReactNode {
  const v = style?.[key];
  if (v == null) return ["files", "link", "img", "remind", "runs"].includes(key) ? none : unset;
  if (typeof v === "boolean") return v ? ui("开启") : ui("关闭");
  switch (key) {
    case "bg": case "fc": return color(String(v));
    case "ha": case "va": case "wrap": return names[v as keyof typeof names] ?? String(v);
    case "bt": case "br": case "bb": case "bl": {
      const line = v as Line;
      return <>{names[line.s]} {color(line.c)}</>;
    }
    case "rot": return String(v) + "°";
    case "imgSize": return style?.imgSize ? Math.round(style.imgSize.w) + " × " + Math.round(style.imgSize.h) : none;
    case "img": return typeof v === "string" && /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i.test(v)
      ? <img alt={ui("单元格图片")} src={v} draggable={false} /> : ui("图片不可用");
    case "files": return Array.isArray(style?.files) ? style.files.map((file) =>
      typeof file?.name === "string" && typeof file.size === "number"
        ? ui("{0}（{1} 字节）", file.name, file.size.toLocaleString(uiLocale)) : ui("无效附件")).join("\n") || none : none;
    case "remind": {
      const item = style?.remind;
      if (!item) return none;
      return [item.on ? ui("已开启") : ui("已关闭"), new Date(item.at).toLocaleString(uiLocale), item.users?.join(listSeparator), item.note].filter(Boolean).join("\n");
    }
    case "runs": return style?.runs?.map((run, i) => {
      const tags = [run.b && ui("加粗"), run.i && ui("斜体"), run.u && ui("下划线"), run.s && ui("删除线"), run.fc].filter(Boolean);
      return <div key={i}>{ui("「{0}」", text.slice(run.start, run.end))} {tags.join(listSeparator)}</div>;
    }) ?? none;
    default: return String(v);
  }
}

function discussion(thread?: Thread) {
  if (!thread?.items?.length) return none;
  return <>
    <span className="muted">{thread.resolved ? ui("已解决") : ui("未解决")}</span>
    {thread.items.map((item) => (
      <p key={item.id}><b>{item.author}</b> {item.text}
        {item.images?.map((file) => " [" + file.name + "]").join("")}
        {item.reactions?.map((r) => " " + r.by.label + " " + r.emoji).join("")}
      </p>
    ))}
  </>;
}

function content(value: Raw | undefined, style?: Style) {
  if (value == null) return <span className="muted">{ui("空白")}</span>;
  const type = isFormulaCell(value, style) ? ui("公式") : typeof value === "number" ? ui("数值") : typeof value === "boolean" ? ui("逻辑值") : ui("文本");
  return <><span className="muted">{type}</span> {String(value)}</>;
}

type Props = {
  anchor: HTMLElement; close: () => void; address: string; historical?: Sheet; current?: Sheet;
  note: boolean; refName: string;
};

export function RevisionDetails({ anchor, close, address, historical, current, note, refName }: Props) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  const past = historical?.styles[refName], now = current?.styles[refName];
  const keys = changedStyles(past, now);
  const row = (key: string, label: string, a: ReactNode, b: ReactNode) => (
    <div key={key} className="revision-detail-row">
      <span>{label}</span>
      <div>{historical ? a : missing}</div><div>{current ? b : missing}</div>
    </div>
  );
  return (
    <Popover anchor={anchor} onClose={close} onEscape={() => anchor.focus()} placement="bottom-center">
      <div className="revision-details" ref={root} tabIndex={-1} role="dialog" aria-label={ui("单元格差异详情")}>
        <div className="revision-detail-title"><b title={address}>{address}</b>
          <button className="icon-btn" aria-label={ui("关闭差异详情")} onClick={() => { close(); anchor.focus(); }}><I.close size={14} /></button>
        </div>
        <div className="revision-detail-row heading"><span>{ui("比较项")}</span><div>{ui("历史版本")}</div><div>{ui("当前版本")}</div></div>
        <div className="revision-detail-body" tabIndex={0}>
          {row("value", ui("内容"), content(historical?.cells[refName], past), content(current?.cells[refName], now))}
          {Object.entries(fields).filter(([key]) => keys.includes(key)).map(([field, label]) => {
            const key = field as keyof Style;
            return row(key, label,
              format(past, key, String(historical?.cells[refName] ?? "")), format(now, key, String(current?.cells[refName] ?? "")));
          })}
          {note && row("thread", ui("评论"), discussion(historical?.comments[refName]), discussion(current?.comments[refName]))}
        </div>
      </div>
    </Popover>
  );
}
