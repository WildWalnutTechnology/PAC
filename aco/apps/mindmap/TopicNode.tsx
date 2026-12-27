import { ui } from "./i18n.js";
import React from "react";
import { I } from "./icons.js";
import { label, type SearchScope } from "./model.js";
import type { Box } from "./layout.js";
import { PeerDot, type PeerMark } from "./Presence.js";
import { TopicInput, type References } from "./TopicInput.js";
import { TopicPicture } from "./Pictures.js";
import type { useTopics } from "./useTopics.js";
import { Popover, MenuList } from "./ui.js";
import type { useExchange } from "./useExchange.js";
import type { useTopicDrag } from "./useTopicDrag.js";
import type { useRelations } from "./RelationLayer.js";

export interface CommentPin { ids: string[]; count: number; active: boolean; open: () => void }

function marked(text: string, pattern?: RegExp) {
  if (!pattern) return text;
  const segments: React.ReactNode[] = [];
  let start = -1, end = 0;
  for (const match of text.matchAll(pattern)) {
    if (start < 0 || match.index > end) {
      if (start >= 0) segments.push(<mark key={start}>{text.slice(start, end)}</mark>);
      segments.push(text.slice(end, match.index));
      start = match.index;
    }
    end = match.index + match[0].length;
  }
  if (start < 0) return text;
  segments.push(<mark key={start}>{text.slice(start, end)}</mark>, text.slice(end));
  return segments;
}

export function TopicNode({ box, domId, topics, color, drag, readOnly, list, zoom, menu, exchange, references, pin, peer, highlight, linksTo }: {
  box: Box; domId: string; topics: ReturnType<typeof useTopics>; color: string;
  linksTo: ReturnType<typeof useRelations>;
  peer?: PeerMark;
  highlight?: { pattern: RegExp; scope: SearchScope };
  drag: ReturnType<typeof useTopicDrag>; readOnly: boolean; list: boolean; zoom: number;
  menu: (event: React.MouseEvent) => void; exchange: ReturnType<typeof useExchange>; references?: References; pin?: CommentPin;
}) {
  const [links, setLinks] = React.useState<HTMLElement | null>(null);
  const { item } = box;
  const { selected, draft, scene } = topics;
  const active = topics.multi.current?.ids.has(item.id) ?? selected === box;
  const editing = draft?.id === item.id;
  const title = label(item);
  const note = item.pacNote;
  const docs = note?.references?.filter((r) => r.kind === "doc");
  const expandable = item.children.some((c) => !topics.hideDone || !c.pacNote?.done);
  const direction = scene.vertical ? "down" : box.side < 0 ? "left" : "right";
  const bounds = list
    ? { "--depth": box.depth }
    : { width: box.width, height: box.height, left: box.x - box.width / 2, top: box.y - box.height / 2 };
  const text = <button className="mm-hit" type="button" tabIndex={-1} aria-label={title} {...drag.handlers(box)}>
    {list && <>
      <span style={{
        color: box.muted ? "var(--text-3)" : note?.color ?? (note?.highlight ? "#232936" : undefined),
        background: box.muted ? undefined : note?.highlight, fontSize: note?.size,
        fontWeight: note?.bold ? 700 : undefined, fontStyle: note?.italic ? "italic" : undefined,
        textDecoration: [note?.underline && "underline", note?.done && "line-through"].filter(Boolean).join(" "),
      }}>{note?.icon && note.icon + " "}{marked(title, highlight?.scope !== "description" ? highlight?.pattern : undefined)}</span>
      {note?.description && <small>{marked(note.description, highlight?.scope !== "title" ? highlight?.pattern : undefined)}</small>}
    </>}
  </button>;
  const image = <TopicPicture box={box} list={list} zoom={zoom} open={() => exchange.view(item.id)}
    select={() => topics.setActive(item.id)} remove={readOnly ? undefined : () => exchange.removeImage(item)}
    copy={(cut) => void exchange.copyImage(item, cut)} replace={readOnly ? undefined : () => exchange.choosePicture(item)}
    resize={readOnly ? undefined : (next) => topics.updateNote(item, { picture: next }, (n) => n.picture?.src === note?.picture?.src)} />;
  return (
    <div id={domId} className={list ? "mm-row" : "mm-box"}
      role="treeitem" aria-level={box.depth + 1} aria-label={title} aria-selected={active}
      aria-posinset={box.position} aria-setsize={box.parent?.children.length ?? 1}
      aria-expanded={expandable ? !box.collapsed : undefined} data-direction={direction}
      data-row-index={list ? box.index : undefined}
      data-match={!!highlight || undefined}
      data-source={linksTo.source === item.id || undefined}
      data-topic-id={item.id} data-drop={drag.drop?.id === item.id ? drag.drop.placement : undefined}
      data-editing={editing || undefined} data-done={box.muted || undefined}
      style={{ ...bounds, "--branch": color, "--node-font": box.font + "px", "--node-line": box.lineHeight + "px",
        "--node-pad": box.titleY + "px",
      } as React.CSSProperties & Record<`--${string}`, string | number>}
      onContextMenu={(e) => { if (!editing) menu(e); }}>
      {peer && <PeerDot mark={peer} />}
      {expandable && (
        <button type="button" className="mm-fold" tabIndex={-1} aria-label={box.collapsed ? ui("展开{0}", title) : ui("收起{0}", title)}
          title={box.collapsed ? ui("展开 {0} 个主题", box.hidden) : ui("收起分支")} onClick={() => topics.toggle(box)}>
          {list ? <I.chevronRight className={box.collapsed ? "" : "rot90"} size={14} /> :
            box.collapsed ? box.hidden : <I.minus size={12} />}
        </button>
      )}
      {list && <button className="mm-dot" type="button" tabIndex={-1} aria-label={ui("选择 {0}", title)}
        title={ui("第 {0} 级主题，拖动排序，双击聚焦", (box.depth + 1))}
        data-depth={box.depth >= 5 ? box.depth + 1 : undefined} {...drag.handlers(box, true)}><i /></button>}
      {editing ? <TopicInput draft={draft} list={list} onText={(next) => topics.onText(next, list)} finish={(action) => topics.finish(action, draft.id)}
        references={references} pasteOutline={topics.pasteOutline} image={(file) => void exchange.addPicture(item, file)}
        format={(field) => topics.updateNote(item, { [field]: !note?.[field] })} /> :
        list ? <div className="mm-row-body">{text}{image}</div> : <>{text}{image}</>}
      {!editing && note?.link &&
        <a href={note.link} target="_blank" rel="noopener noreferrer" tabIndex={-1} className="mm-link"
          aria-label={ui("打开链接 {0}", title)} title={note.link}
          style={list ? undefined : { top: box.titleY + box.lineHeight / 2 - 10 }}>
          {list && <I.link />}
        </a>}
      {!editing && references && !!docs?.length && <>
        <button type="button" className="mm-link mm-doc-link" tabIndex={-1} aria-label={ui("打开引用文档 {0}", docs[0].label)}
          style={list ? undefined : { top: box.titleY + box.lineHeight / 2 - 10, right: note?.link ? 23 : 3 }}
          onClick={(e) => docs.length === 1 ? references.open(docs[0].id) : setLinks(e.currentTarget)}><I.doc size={14} /></button>
        {links && <Popover anchor={links} onClose={() => setLinks(null)}>
          <MenuList items={docs.map((ref) => ({ label: ref.label, icon: <I.doc />, onClick: () => references.open(ref.id) }))}
            onClose={() => setLinks(null)} />
        </Popover>}
      </>}
      {pin && !editing && <button type="button" tabIndex={-1} className="mm-pin" data-active={pin.active || undefined}
        aria-label={ui("{0} 的 {1} 条评论", title, pin.count)} onClick={pin.open}>
        <I.comment size={13} />{pin.count > 1 && pin.count}
        {pin.ids.map((id) => <span key={id} data-comment={id} className="mm-pin-anchor" />)}
      </button>}
      {list && !editing && !!linksTo.count(item.id) && <button type="button" className="mm-rel-count" tabIndex={-1}
        aria-label={ui("{0} 的 {1} 条关联线", title, linksTo.count(item.id))} onClick={() => linksTo.list(item.id)}>
        <I.relation size={14} />{linksTo.count(item.id)}
      </button>}
      {!readOnly && !editing && !topics.multi.current && !linksTo.source &&
        <button type="button" tabIndex={-1} className="mm-add" title={ui("添加子主题 (Tab)")}
          aria-label={ui("为{0}添加子主题", title)} onClick={() => topics.add(item, "child")}>
          <I.plus size={13} />
        </button>}
    </div>
  );
}
