import { ui } from "./i18n.js";
// 左侧文档树：展开/收起、悬停 ＋/⋯、右键菜单、行内重命名、拖拽（前/内/后三档指示，支持同级排序）。

import React, { useEffect, useMemo, useState } from "react";
import type { DocMeta } from "./api.js";
import { prepareConnection } from "./DocSession.js";
import { I } from "./icons.js";
import { Menu, type MenuEntry } from "./ui.js";
import { ClassTag } from "./settings.js";

export interface TreeNode extends DocMeta {
  kids: TreeNode[];
  /** 快捷方式：目标文档 id；目标已删除时为 null */
  target?: string | null;
}

export function buildTree(docs: DocMeta[]): TreeNode[] {
  const ids = new Set(docs.map((d) => d.id));
  const byId = new Map(docs.map((d) => [d.id, d]));
  // 快捷方式显示目标文档当前的标题和图标
  const view = (d: DocMeta): DocMeta & { target?: string | null } => {
    if (!d.shortcutOf) return d;
    const t = byId.get(d.shortcutOf);
    return t && !t.trashedAt ? { ...d, title: t.title, icon: t.icon, isFolder: t.isFolder, target: t.id } : { ...d, title: ui("{0}（已失效）", d.title), target: null };
  };
  const byParent = new Map<string | null, DocMeta[]>();
  for (const d of docs) {
    const pid = d.parentId && ids.has(d.parentId) ? d.parentId : null;
    const list = byParent.get(pid) ?? [];
    list.push(d);
    byParent.set(pid, list);
  }
  const build = (pid: string | null): TreeNode[] =>
    (byParent.get(pid) ?? [])
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title, "zh"))
      .map((d) => ({ ...view(d), kids: d.shortcutOf ? [] : build(d.id) }));
  return build(null);
}

type DropPos = "before" | "inside" | "after";

export interface TreeActions {
  onOpen: (id: string) => void;
  onNewChild: (id: string | null) => void;
  onNewFolder: (parentId: string) => void;
  onRename: (id: string, title: string) => void;
  onTrash: (id: string) => void;
  onDuplicate: (id: string) => void;
  onToggleStar: (id: string) => void;
  onTogglePin: (id: string) => void;
  isPinned: (id: string) => boolean;
  onMoveDialog: (id: string) => void;
  onShortcutDialog?: (id: string) => void;
  onCopyLink: (id: string) => void;
  onMove: (id: string, parentId: string | null, afterId?: string, pos?: "before") => void;
}

function Row(
  props: TreeActions & {
    node: TreeNode;
    depth: number;
    currentId: string | null;
    renamingId: string | null;
    onStartRename: (id: string | null) => void;
    expanded: Set<string>;
    toggle: (id: string, open?: boolean) => void;
    drop: { id: string; pos: DropPos } | null;
    setDrop: (d: { id: string; pos: DropPos } | null) => void;
    batchMode?: boolean;
    selected?: Set<string>;
    onToggleSelect?: (id: string) => void;
  },
) {
  const { node } = props;
  const [menu, setMenu] = useState<{ x: number; y: number } | HTMLElement | null>(null);
  const [title, setTitle] = useState(node.title);
  const hasKids = node.kids.length > 0;
  const isOpen = props.expanded.has(node.id);
  const renaming = props.renamingId === node.id;
  const dropPos = props.drop?.id === node.id ? props.drop.pos : null;

  const dropPosFor = (e: React.DragEvent): DropPos => {
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    if (y < rect.height * 0.28) return "before";
    if (y > rect.height * 0.72) return "after";
    return "inside";
  };

  const isShortcut = node.target !== undefined;
  const open = () => {
    if (props.batchMode) return props.onToggleSelect?.(node.id);
    if (!isShortcut) return props.onOpen(node.id);
    if (node.target) props.onOpen(node.target);
  };
  const items: MenuEntry[] = !menu ? [] : isShortcut ? [
    ...(node.target ? [{ label: ui("打开原文档"), icon: <I.share />, onClick: open } as MenuEntry] : []),
    { label: ui("移动到"), icon: <I.move />, onClick: () => props.onMoveDialog(node.id) },
    "-",
    { label: ui("删除快捷方式"), icon: <I.trash />, danger: true, onClick: () => props.onTrash(node.id) },
  ] : [
    { label: ui("在新窗口打开"), icon: <I.share />, onClick: () => { if (!window.open(`?doc=${encodeURIComponent(node.id)}`, "_blank")) props.onOpen(node.id); } },
    "-",
    { label: ui("复制链接"), icon: <I.link />, onClick: () => props.onCopyLink(node.id) },
    "-",
    ...(node.isFolder ? [] : [{ label: ui("创建副本"), icon: <I.copy />, onClick: () => props.onDuplicate(node.id) } as MenuEntry]),
    { label: ui("移动到"), icon: <I.move />, onClick: () => props.onMoveDialog(node.id) },
    ...(props.onShortcutDialog ? [{ label: ui("添加快捷方式到"), icon: <I.link />, onClick: () => props.onShortcutDialog!(node.id) } as MenuEntry] : []),
    { label: props.isPinned(node.id) ? ui("从“置顶”移除") : ui("添加到“置顶”"), icon: <I.pin />, onClick: () => props.onTogglePin(node.id) },
    { label: node.starred ? ui("取消收藏") : ui("收藏"), icon: node.starred ? <I.starFill /> : <I.star />, onClick: () => props.onToggleStar(node.id) },
    "-",
    { label: ui("新建子文档"), icon: <I.plus />, onClick: () => { props.onNewChild(node.id); props.toggle(node.id, true); } },
    ...(node.isFolder ? [{ label: ui("新建文件夹"), icon: <I.folder />, onClick: () => props.onNewFolder(node.id) } as MenuEntry] : []),
    { label: ui("重命名"), icon: <I.edit />, onClick: () => { setTitle(node.title); props.onStartRename(node.id); } },
    "-",
    { label: ui("删除"), icon: <I.trash />, danger: true, onClick: () => props.onTrash(node.id) },
  ];

  return (
    <div className="tree-item">
      <div
        className={`tree-row ${isShortcut ? `tree-shortcut ${node.target ? "" : "broken"}` : ""} ${props.currentId === node.id ? "active" : ""} ${dropPos ? `drop-${dropPos}` : ""} ${menu ? "menu-open" : ""} ${props.batchMode && props.selected?.has(node.id) ? "picked" : ""}`}
        style={{ paddingLeft: `clamp(4px, ${4 + props.depth * 16}px, 25%)` }}
        draggable={!renaming && !props.batchMode}
        onPointerEnter={node.isFolder || props.batchMode ? undefined : prepareConnection}
        onClick={open}
        title={isShortcut ? (node.target ? ui("快捷方式") : ui("快捷方式已失效：原文档已删除")) : undefined}
        onContextMenu={(e) => {
          if (props.batchMode) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/doc-id", node.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const raw = dropPosFor(e);
          props.setDrop({ id: node.id, pos: isShortcut && raw === "inside" ? "after" : raw });
        }}
        onDragLeave={() => props.setDrop(null)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const dragId = e.dataTransfer.getData("text/doc-id");
          const raw = dropPosFor(e);
          // 快捷方式下面不能放子文档
          const pos = isShortcut && raw === "inside" ? "after" : raw;
          props.setDrop(null);
          if (!dragId || dragId === node.id) return;
          if (pos === "inside") {
            props.onMove(dragId, node.id);
            props.toggle(node.id, true);
          } else if (pos === "after") props.onMove(dragId, node.parentId, node.id);
          else props.onMove(dragId, node.parentId, node.id, "before");
        }}
      >
        {props.batchMode && (
          <input
            type="checkbox"
            className="tree-check"
            aria-label={ui("选择文档")}
            checked={props.selected?.has(node.id) ?? false}
            onClick={(e) => e.stopPropagation()}
            onChange={() => props.onToggleSelect?.(node.id)}
          />
        )}
        {hasKids ? (
          <button className={isOpen ? "tree-caret open" : "tree-caret"} aria-expanded={isOpen}
            aria-label={isOpen ? ui("收起{0}", node.title || ui("未命名文档")) : ui("展开{0}", node.title || ui("未命名文档"))}
            onClick={(e) => { e.stopPropagation(); props.toggle(node.id); }}>
            <I.caret size={10} />
          </button>
        ) : <span className="tree-caret empty" />}
        <span className="tree-icon">
          {node.isFolder ? <I.folder className="folder-icon" /> : node.icon ? <span className="doc-emoji">{node.icon}</span> : <I.docBlue size={16} />}
          {isShortcut && <span className="tree-shortcut-badge" aria-label={ui("快捷方式")}>↗</span>}
        </span>
        {renaming ? (
          <input
            className="tree-rename"
            autoFocus
            value={title}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setTitle(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onBlur={() => {
              props.onStartRename(null);
              if (title.trim() && title.trim() !== node.title) props.onRename(node.id, title.trim());
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                setTitle(node.title);
                props.onStartRename(null);
              }
            }}
          />
        ) : (
          <button className="tree-title" title={node.title} aria-current={props.currentId === node.id ? "page" : undefined}>
            {node.title || ui("未命名文档")}
          </button>
        )}
        {!renaming && <ClassTag level={node.classification} small />}
        {!props.batchMode && (
          <span className="tree-btns">
            <button
              className="tree-btn"
              title={ui("更多")}
              onClick={(e) => {
                e.stopPropagation();
                setMenu(e.currentTarget);
              }}
            >
              <I.more size={14} />
            </button>
            {!isShortcut && <button
              className="tree-btn"
              title={ui("新建子文档")}
              onClick={(e) => {
                e.stopPropagation();
                props.onNewChild(node.id);
                props.toggle(node.id, true);
              }}
            >
              <I.plus size={14} />
            </button>}
          </span>
        )}
      </div>
      {menu && <Menu anchor={menu} items={items} onClose={() => setMenu(null)} />}
      {isOpen && node.kids.map((kid) => <Row key={kid.id} {...props} node={kid} depth={props.depth + 1} />)}
      {isOpen && !hasKids && null}
    </div>
  );
}

export function DocTree(
  props: TreeActions & {
    docs: DocMeta[];
    currentId: string | null;
    batchMode?: boolean;
    selected?: Set<string>;
    onToggleSelect?: (id: string) => void;
  },
) {
  const tree = useMemo(() => buildTree(props.docs), [props.docs]);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("docs-tree-open") ?? "[]"));
    } catch {
      return new Set();
    }
  });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; pos: DropPos } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem("docs-tree-open", JSON.stringify([...expanded]));
    } catch {}
  }, [expanded]);
  // 当前文档的祖先总是展开
  useEffect(() => {
    const currentId = props.currentId;
    if (!currentId) return;
    setExpanded((s) => {
      const n = new Set(s);
      const byId = new Map(props.docs.map((d) => [d.id, d]));
      let cur = byId.get(currentId);
      if (cur?.isFolder) n.add(cur.id);
      while (cur?.parentId) {
        n.add(cur.parentId);
        cur = byId.get(cur.parentId);
      }
      return n.size === s.size ? s : n;
    });
  }, [props.currentId, props.docs]);
  useEffect(() => {
    const start = (e: Event) => setRenamingId((e as CustomEvent).detail);
    window.addEventListener("pac-docs-rename", start);
    return () => window.removeEventListener("pac-docs-rename", start);
  }, []);
  const toggle = (id: string, open?: boolean) =>
    setExpanded((s) => {
      const n = new Set(s);
      const next = open ?? !n.has(id);
      if (next) n.add(id);
      else n.delete(id);
      return n;
    });
  return (
    <div
      className="tree"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        const dragId = e.dataTransfer.getData("text/doc-id");
        if (dragId) props.onMove(dragId, null);
      }}
    >
      {tree.length === 0 && !props.batchMode && (
        <button className="tree-empty" onClick={() => props.onNewChild(null)}><I.plus /> {ui("新建文档")}</button>
      )}
      {tree.map((node) => (
        <Row
          key={node.id}
          {...props}
          node={node}
          depth={0}
          renamingId={renamingId}
          onStartRename={setRenamingId}
          expanded={expanded}
          toggle={toggle}
          drop={drop}
          setDrop={setDrop}
        />
      ))}
    </div>
  );
}
