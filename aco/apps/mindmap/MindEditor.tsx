import { ui } from "./i18n.js";
import React, { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { I } from "./icons.js";
import { Dialog, MenuList, Popover, type Notice, type MenuEntry } from "./ui.js";
import { HeightHandle, MapOptions, Shortcuts, Tool, type Popup } from "./Controls.js";
import { Drawing } from "./Drawing.js";
import type { References } from "./TopicInput.js";
export { Dialog } from "./ui.js";
export type { References } from "./TopicInput.js";
import { TopicNode, type CommentPin } from "./TopicNode.js";
import { PeerDot, useTopicPresence, type MindPresence } from "./Presence.js";
export type { TopicPeer, MindPresence } from "./Presence.js";
import { OutlineRows } from "./OutlineRows.js";
import { MultiTools } from "./MultiSelect.js";
import { LinkHits, useRelations } from "./RelationLayer.js";
import { FormatOptions, DetailOptions } from "./Annotations.js";
import { initialSearch, TopicSearch } from "./TopicSearch.js";
import type { Find } from "./replacements.js";
import { useExchange } from "./useExchange.js";
import { mapActions, topicActions } from "./menus.js";

import { neighbor, outward, visibleScene, type Box } from "./layout.js";
import { change, label, locate, matching, searchPattern, themes, type Topic } from "./model.js";
import { useTopicDrag } from "./useTopicDrag.js";
import { useMarquee } from "./useMarquee.js";
import { useTopics } from "./useTopics.js";
import type { RecoveredText } from "./merge.js";
import { useStage, useViewport } from "./viewport.js";
import "./mindmap.css";

const scheme = matchMedia("screen and (prefers-color-scheme: dark)");
function subscribe(listener: () => void) {
  scheme.addEventListener("change", listener);
  return () => scheme.removeEventListener("change", listener);
}
const pcts = [25, 50, 75, 100, 125, 150, 200, 300, 400];

export type MapHistory = {
  recovered?: RecoveredText[];
  acknowledge?: () => void;
  apply: (update: (root: Topic) => Topic, height?: number) => boolean;
  undo: (redo?: boolean) => void;
  canUndo?: boolean;
  canRedo?: boolean;
};
export type MindHost = {
  history: MapHistory;
  toast: Notice;
  exit: () => void;
  openBoard?: () => void;
  closeBoard?: () => void;
  phone?: boolean;
  autoFocus?: () => boolean;
  target?: string;
  targetRev?: number;
  onSelected?: (ids: ReadonlySet<string> | undefined) => void;
  comment?: (item: Topic) => void;
  references?: References;
  pins?: Map<string, CommentPin>;
  presence?: MindPresence;
  copyLink?: (item: Topic) => string;
  allowCopy?: () => boolean;
  allowExport?: () => boolean;
};

export function MindEditor({ host, root, readOnly, height, onResize, children }: {
  children?: React.ReactNode;
  host: MindHost; root: Topic; readOnly: boolean; height?: number; onResize?: (height: number | null) => void;
}) {
  const { history, toast, openBoard } = host;
  const dark = useSyncExternalStore(subscribe, () => scheme.matches);
  const id = useId();
  const viewKey = "pac-mind-view:" + root.id;
  const [list, setList] = useState(() => {
    try {
      const local = sessionStorage.getItem(viewKey);
      if (local === "outline" || local === "map") return local === "outline";
    } catch { /* storage unavailable */ }
    return root.pacView === "outline";
  });
  const [fullscreen, setFullscreen] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [finder, setFinder] = useState<Find>();
  const searching = !!finder;
  const [jump, setJump] = useState<string | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const focus = () => tree.current?.focus({ preventScroll: true });

  const stage = useStage();
  const [adaptive, setAdaptive] = useState(true);
  const narrow = stage.size.width > 0 && stage.size.width < 540;
  const compact = narrow && adaptive;
  const topics = useTopics(root, readOnly, history.apply, focus, compact, toast);
  const { scene, selected, draft, multi } = topics;
  const hasDetails = popup?.name === "detail" || popup?.name === "link";
  const detailId = hasDetails && !readOnly ? selected?.item.id : undefined;
  const detailDraft = useRef<RecoveredText | undefined>(undefined);
  const editing = detailId ?? draft?.id;
  // The popover can disappear with its anchor (remote deletion, collapse or
  // selection change). Never reopen it on another topic or post the draft.
  useLayoutEffect(() => {
    const pending = detailDraft.current;
    if (hasDetails && (!detailId || (pending && pending.id !== detailId))) setPopup(null);
    if (!pending || (pending.id === detailId && pending.rootId === root.id)) return;
    detailDraft.current = undefined;
    if (!readOnly && pending.rootId === root.id) topics.recover([pending], ui("描述或链接未保存，已暂存草稿"));
  }, [hasDetails, detailId, root.id, readOnly]);
  const people = useTopicPresence(host.presence, root, readOnly ? undefined : editing);
  useLayoutEffect(() => {
    if (readOnly || !history.recovered?.length) return;
    topics.recover(history.recovered);
    history.acknowledge?.();
  }, [readOnly, history.recovered]);
  const results = useMemo(() => finder ? matching(topics.branch, finder.query, topics.hideDone, finder.scope, finder.sensitive) : [],
    [topics.branch, topics.hideDone, finder]);
  const highlight = useMemo(() => {
    if (!finder || !results.length) return;
    const pattern = searchPattern(finder.query, finder.sensitive);
    if (pattern) return { pattern, scope: finder.scope, ids: new Set(results.map((item) => item.id)) };
  }, [results, finder]);
  const selectedIds = multi.current?.ids;
  useLayoutEffect(() => {
    if (!host.onSelected) return;
    host.onSelected(selectedIds ?? (selected ? new Set([selected.item.id]) : undefined));
    return () => host.onSelected?.(undefined);
  }, [host.onSelected, selected?.item.id, selectedIds]);
  const view = useViewport(scene, fullscreen || !!host.closeBoard, stage);
  const [hand, setHand] = useState(false);
  const handUsed = useRef(false);
  useLayoutEffect(() => {
    if (!hand) return;
    const clear = () => setHand(false);
    window.addEventListener("blur", clear);
    return () => window.removeEventListener("blur", clear);
  }, [hand]);
  const links = useRelations({ root, readOnly, apply: history.apply, focus, toast, reveal: (id) => goTo(id, true) });
  const drag = useTopicDrag(topics, readOnly, list, focus, view.scrollBy, links);
  const palette = themes[root.pacTheme ?? "colorful"].colors;
  const percent = Math.round(100 * view.camera.zoom);
  const nodeId = (box: Box) => id + "-" + box.item.id;
  const close = () => {
    setPopup(null);
    if (document.activeElement?.closest(".mm-popover")) focus();
  };
  useLayoutEffect(() => {
    if (popup?.name === "peers" && !people.count) close();
  }, [popup?.name, people.count]);
  const open = (name: Popup["name"]) => (target: HTMLElement) => setPopup(popup?.name === name ? null : { name, anchor: target });
  const [whole, setWhole] = useState<"print" | "export" | null>(null);
  const { x, y, zoom } = view.camera;
  const visible = useMemo(() => whole || list ? scene : visibleScene(scene, { x, y, zoom }, stage.size, selected?.item.id),
    [whole, list, scene, x, y, zoom, stage.size, selected?.item.id]);
  const area = useMarquee(visible.boxes, view.camera, multi.selectArea, !list && !links.source && !draft);
  useLayoutEffect(() => {
    if (scene.boxes.length < 200) return;
    const print = () => flushSync(() => setWhole("print"));
    const reset = () => setWhole(null);
    window.addEventListener("beforeprint", print);
    window.addEventListener("afterprint", reset);
    return () => {
      window.removeEventListener("beforeprint", print);
      window.removeEventListener("afterprint", reset);
    };
  }, [scene.boxes.length >= 200]);
  function fullSvg() {
    // exportMap clones synchronously, before React restores the visible subset.
    if (visible !== scene || list) {
      flushSync(() => setWhole("export"));
      setWhole(null);
    }
    return svg.current;
  }
  const exchange = useExchange({
    host, root, topics, readOnly, list, dark, fullSvg, focus, fit: view.reset, popup, close, show: setPopup,
  });
  function zoomInto(item: Topic) {
    topics.zoomInto(item);
    setFinder(undefined);
    view.reset();
  }
  function goTo(id: string, external = false) {
    topics.reveal(id, external);
    setJump(id);
  }
  function search(replace = false) {
    multi.clear();
    setFinder((previous) => ({ ...(previous ?? initialSearch), replace: !readOnly && replace, scope: replace ? previous?.scope ?? "all" : "all" }));
    frame.current?.querySelector<HTMLInputElement>(".mm-search input")?.select();
  }
  function stopSearch() {
    setFinder(undefined);
    topics.reveal("");
    view.reset();
    focus();
  }
  function comment() {
    if (selected && host.comment) {
      setFullscreen(false);
      host.comment(selected.item);
    }
  }
  function editOptions(name: Popup["name"], box: Box) {
    const anchor = document.getElementById(nodeId(box)) ?? tree.current;
    if (!anchor) return;
    if (name === "paste") void exchange.pasteFromMenu(box.item, anchor);
    else setPopup({ name, anchor });
  }

  useLayoutEffect(() => {
    if (!host.target) return;
    if (locate(root, host.target)) {
      goTo(host.target, true);
      frame.current?.scrollIntoView({ block: "nearest" });
    } else toast(ui("链接指向的主题已不存在"), "info");
  }, [host.target, host.targetRev]);

  function toggleFull() {
    setFullscreen(!fullscreen);
    view.reset();
    close();
    focus();
  }
  function switchView(next: boolean) {
    // View choice belongs to this tab and must not change a collaborator's view.
    try { sessionStorage.setItem(viewKey, next ? "outline" : "map"); } catch { /* private context */ }
    setList(next);
    focus();
    close();
  }

  useLayoutEffect(() => {
    if (host.autoFocus?.() && !readOnly) {
      const request = requestAnimationFrame(() => {
        if (host.autoFocus?.()) {
          focus();
          topics.setActive(root.id);
        }
      });
      return () => cancelAnimationFrame(request);
    }
  }, []);

  // 选中或输入时只做必要的平移，不重置用户的缩放。
  useLayoutEffect(() => {
    if (jump && selected?.item.id === jump) {
      if (!list) view.centerOn(selected);
      setJump(null);
    } else view.reveal(list ? undefined : selected, !!draft && !list);
  }, [list, jump, selected?.item.id, draft?.id, selected?.x, selected?.y, selected?.width, selected?.height, view.size.width, view.size.height]);

  function style(patch: Partial<Topic>) {
    if (readOnly) return;
    history.apply((tree) => {
      if (Object.entries(patch).every(([key, value]) => tree[key as keyof Topic] === value)) return tree;
      const next = { ...tree, ...patch };
      if (!next.pacShape) delete next.pacShape;
      return next;
    });
    if (patch.layout) {
      if (narrow) setAdaptive(patch.layout === "right" || patch.layout === "left");
      view.reset();
    }
  }
  function showMenu(box: Box, event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    focus();
    if (!multi.current?.ids.has(box.item.id)) topics.setActive(box.item.id);
    setPopup({ name: "topic", anchor: { x: event.clientX, y: event.clientY } });
  }
  function zoomBy(direction: number) {
    const step = percent < 50 ? 5 : percent < 150 ? 10 : 25;
    view.zoom((percent + direction * step) / 100);
    focus();
  }
  function keyDown(e: React.KeyboardEvent) {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (area.active() || (area.armed && key === "Escape")) {
      e.preventDefault();
      if (key === "Escape") area.clear();
      return;
    }
    const replace = !readOnly && ((e.ctrlKey && key.toLowerCase() === "h") || (e.metaKey && e.altKey && e.code === "KeyF"));
    if (!popup && (replace || (mod && key.toLowerCase() === "f"))) {
      e.preventDefault();
      search(replace);
      return;
    }
    if (key === "Escape") {
      e.preventDefault();
      if (hand) setHand(false);
      else if (popup) { close(); focus(); }
      else if (drag.ghost) drag.clear();
      else if (links.source) links.close();
      else if (multi.current) multi.exit();
      else if (searching) stopSearch();
      else if (topics.branch !== root) zoomInto(root);
      else if (fullscreen) toggleFull();
      else {
        topics.setActive(null);
        if (!readOnly) host.exit();
        else tree.current?.blur();
      }
      return;
    }
    // 弹层通过 portal 渲染。Tab 仍在当前菜单内循环，全屏时不进入背后的文档。
    if (key === "Tab" && (popup || (fullscreen && (e.target !== tree.current || !selected || readOnly)))) {
      const region = popup ? document.querySelector(".mm-popover") : frame.current;
      const buttons = Array.from(region?.querySelectorAll<HTMLElement>('button:not([disabled], [tabindex="-1"]), .mm-tree, input:not([hidden]), textarea, select') ?? [])
        .filter((el) => el.getClientRects().length);
      const index = buttons.indexOf(e.target as HTMLElement);
      if (popup || (e.shiftKey ? index === 0 : index === buttons.length - 1)) {
        e.preventDefault();
        if (!buttons.length) { close(); focus(); }
        else {
          const next = index < 0 ? (e.shiftKey ? buttons.length - 1 : 0) :
            (index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
          buttons[next].focus({ preventScroll: true });
        }
        return;
      }
    }
    if (popup || (e.target !== tree.current && !(e.target as Element).classList.contains("mm-hit"))) return;
    const current = selected ?? scene.boxes[0];
    if (links.source && key === "Enter") {
      e.preventDefault();
      links.connect(links.source, current.item.id);
      return;
    }
    if (links.source && !key.startsWith("Arrow") && !["Home", "End", "/", " ", "+", "-", "0"].includes(key)) return;
    if (mod && key.toLowerCase() === "a") {
      e.preventDefault();
      multi.all();
      return;
    }
    if (key === " " && !list && !mod && !e.altKey) {
      e.preventDefault();
      if (!e.repeat) {
        handUsed.current = false;
        setHand(true);
      }
      return;
    }
    if (key === "ContextMenu" || (key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const anchor = document.getElementById(nodeId(current));
      if (anchor) {
        if (!multi.current) topics.setActive(current.item.id);
        open("topic")(anchor);
      }
      return;
    }
    if (mod && ["z", "y"].includes(key.toLowerCase())) {
      e.preventDefault();
      if (!readOnly) history.undo(e.shiftKey || key.toLowerCase() === "y");
      return;
    }
    if (!list && ["+", "=", "-", "0"].includes(key)) {
      e.preventDefault();
      if (key === "0") view.fit();
      else zoomBy(key === "-" ? -1 : 1);
      return;
    }
    if (key.startsWith("Arrow") || key === "Home" || key === "End") {
      e.preventDefault();
      if (e.altKey && key.startsWith("Arrow") && !readOnly && !multi.current && !links.source) {
        topics.reorder(current.item, key === "ArrowUp" ? "up" : key === "ArrowDown" ? "down" : key === "ArrowLeft" ? "out" : "in");
        return;
      }
      let next: Box | undefined;
      if (key === "Home") next = scene.boxes[0];
      else if (key === "End") next = scene.boxes.at(-1);
      else if (!selected) next = current;
      else if (!list && current.collapsed && !e.shiftKey && outward(scene, current, key)) topics.expandLocal(current.item.id);
      else if (!list) next = neighbor(scene, current, key);
      else if (key === "ArrowUp" || key === "ArrowDown") next = scene.boxes[current.index + (key === "ArrowUp" ? -1 : 1)];
      else if (current.item.children.length && (key === "ArrowRight") === current.collapsed) topics.toggle(current);
      else next = key === "ArrowLeft" ? current.parent : current.children[0];
      if (next) {
        if (e.shiftKey && !links.source) multi.choose(next, true);
        else topics.setActive(next.item.id);
      }
      return;
    }
    if (key === "/" && !mod) {
      e.preventDefault();
      topics.toggle(current);
      return;
    }
    if (readOnly) return;
    const note = current.item.pacNote;
    const formatting = new Map([["b", "bold"], ["i", "italic"], ["u", "underline"]] as const);
    const style = formatting.get(key.toLowerCase() as "b" | "i" | "u");
    if (multi.current) {
      if (mod && style) multi.update({ [style]: !multi.current.common[style] });
      else if (key === "Delete" || key === "Backspace") multi.requestDelete();
      else if (mod && e.shiftKey && key === "Enter") multi.update({ done: !multi.current.common.done });
      else if (mod && key === "Enter") multi.group();
      else return;
      e.preventDefault();
      return;
    }
    if (mod && style) {
      e.preventDefault();
      topics.updateNote(current.item, { [style]: !note?.[style] });
    } else if (mod && key.toLowerCase() === "k") {
      e.preventDefault();
      topics.setActive(current.item.id);
      editOptions("link", current);
    } else if (mod && e.shiftKey && key === "Enter") {
      e.preventDefault();
      topics.updateNote(current.item, { done: !note?.done });
    } else if (key === "Tab" && selected) {
      e.preventDefault();
      if (list && current.parent) topics.reorder(current.item, e.shiftKey ? "out" : "in");
      else if (!e.shiftKey || current.parent) topics.add(current.item, e.shiftKey ? "parent" : "child");
    } else if (key === "Enter") {
      e.preventDefault();
      topics.add(current.item, mod ? "parent" : e.shiftKey ? "before" : "sibling");
    } else if (key === "F2" || key === " ") {
      e.preventDefault();
      topics.edit(current.item);
    } else if (key === "Delete" || key === "Backspace") {
      e.preventDefault();
      if (selected) topics.erase(current.item);
    } else if (key.toLowerCase() === "d" && mod) {
      e.preventDefault();
      topics.clone(current.item);
    } else if (selected && key.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      topics.edit(current.item, { typed: key });
    }
  }

  const { more, canvas } = mapActions({
    topics, exchange, readOnly, list, narrow, adaptive, openBoard, fit: view.fit, search: () => search(), replace: () => search(true),
    toggleAdaptive: () => setAdaptive(!adaptive),
    selectArea: () => { links.close(); area.arm(true); focus(); },
    center: () => { view.centerOn(scene.boxes[0], true); topics.setActive(topics.branch.id); focus(); },
  });

  if (host.phone && popup?.name === "more") {
    const anchor = popup.anchor;
    more.unshift({
      label: fullscreen ? ui("退出全屏") : ui("全屏查看"),
      icon: fullscreen ? <I.shrink /> : <I.expand />,
      onClick: toggleFull,
    }, "-");
    if (!readOnly) more.push("-", {
      label: ui("导图快捷键"), icon: <I.keyboard />, onClick: () => setPopup({ name: "keys", anchor }),
    });
    if (people.first) more.unshift({
      label: ui("查看协作者位置"), icon: <PeerDot mark={people.first} inline />,
      onClick: () => setPopup({ name: "peers", anchor }),
    });
    if (!readOnly && !list) more.unshift(
      { label: ui("布局"), icon: <I.branch />, onClick: () => setPopup({ name: "layout", anchor }) },
      { label: ui("样式"), icon: <I.palette />, onClick: () => setPopup({ name: "theme", anchor }) },
    );
  }

  if (!list) canvas.unshift(
    { label: ui("放大画布"), icon: <I.plus />, hint: "+", onClick: () => zoomBy(1) },
    { label: ui("缩小画布"), icon: <I.minus />, hint: "−", onClick: () => zoomBy(-1) },
    { label: ui("重置缩放"), icon: <I.restore />, hint: "100%", onClick: () => view.zoom(1) },
    "-",
  );

  function topic(box: Box) {
    const pin = host.pins?.get(box.item.id);
    return <TopicNode key={"node-" + box.item.id} box={box} domId={nodeId(box)} topics={topics} readOnly={readOnly} linksTo={links}
      color={palette[box.color % palette.length] ?? palette[0]} drag={drag} list={list} zoom={view.camera.zoom}
      peer={people.marks.get(box.item.id)} menu={(e) => showMenu(box, e)} exchange={exchange} references={host.references}
      highlight={highlight?.ids.has(box.item.id) ? highlight : undefined}
      pin={pin && { ...pin, open: () => { setFullscreen(false); pin.open(); } }} />;
  }

  const activeItem = draft ? null : selected?.item;
  const menuItems: MenuEntry[] = popup?.name === "topic" && selected ? topicActions({
    box: selected, topics, host, exchange, list, readOnly, zoomInto, comment, links, open: (name) => editOptions(name, selected),
  }) : popup?.name === "peers" ? people.menu((id) => { setFinder(undefined); goTo(id, true); }) :
    popup?.name === "canvas" ? canvas :
    popup?.name === "zoom" ? [
      { label: ui("适应画布"), checked: false, onClick: view.fit },
      ...pcts.map((p) => ({ label: p + "%", checked: percent === p, onClick: () => view.zoom(p / 100) })),
    ] : more;

  return (
      <div className={"mm-frame" + (fullscreen ? " is-full" : "")}
        ref={frame} contentEditable={false} role={fullscreen ? "dialog" : "region"}
        aria-modal={fullscreen || undefined} aria-label={ui("思维导图")} onKeyDown={keyDown}
        onKeyUp={(e) => {
          if (!hand || e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          setHand(false);
          if (!handUsed.current && !readOnly && !multi.current && !links.source) topics.edit((selected ?? scene.boxes[0]).item);
        }}
        onDragStart={(event) => event.preventDefault()}
        onDragOver={(e) => { if (!readOnly && e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); } }}
        onDrop={exchange.drop}
        onBlur={(event) => {
          if (hand) setHand(false);
          const next = event.relatedTarget as HTMLElement | null;
          if (!fullscreen && !popup && next && !event.currentTarget.contains(next) && !next?.closest?.(".mm-popover")) {
            area.clear();
            topics.setActive(null);
          }
        }}>
        <div className="mm-head">
          <div className="mm-switch">
            {host.closeBoard && <Tool name={ui("返回画板")} icon={<I.chevronLeft />} text={ui("画板")} onClick={host.closeBoard} />}
            <Tool name={ui("思维导图视图")} icon={<I.mindmap />} text={ui("思维导图")} active={!list} onClick={() => switchView(false)} />
            <Tool name={ui("大纲视图")} icon={<I.bullet />} text={ui("大纲")} active={list} onClick={() => switchView(true)} />
          </div>
          <div className="mm-actions">
            {!host.phone && people.first && <Tool name={ui("查看协作者位置")} icon={<PeerDot mark={people.first} inline />}
              text={ui("{0} 人正在编辑", people.count)} active={popup?.name === "peers"} onClick={open("peers")} />}
            {!readOnly && <>
              <Tool name={ui("撤销")} icon={<I.undo />} onClick={() => { history.undo(); focus(); }} disabled={!history.canUndo} />
              <Tool name={ui("重做")} icon={<I.redo />} onClick={() => { history.undo(true); focus(); }} disabled={!history.canRedo} />
              {!host.phone && <i className="mm-divider" />}
              {!host.phone && !list && <>
                <Tool name={ui("布局")} icon={<I.branch />} text={ui("布局")} active={popup?.name === "layout"} onClick={open("layout")} />
                <Tool name={ui("样式")} icon={<I.palette />} text={ui("样式")} active={popup?.name === "theme"} onClick={open("theme")} />
              </>}
            </>}
            {!host.phone && <Tool name={ui("查找主题")} className="mm-search-tool" icon={<I.search />} active={searching} onClick={() => search()} />}
            <Tool name={ui("导图菜单")} icon={<I.more />} active={popup?.name === "more"} onClick={open("more")} />
            {!host.phone && <Tool name={fullscreen ? ui("退出全屏") : ui("全屏查看")} icon={fullscreen ? <I.shrink /> : <I.expand />} onClick={toggleFull} />}
          </div>
        </div>

        {topics.path.length > 0 && <nav aria-label={ui("聚焦路径")} className="mm-path">
          {topics.path.map((item, index) => <React.Fragment key={item.id}>
            {index > 0 && <I.chevronRight size={12} />}
            <button type="button" aria-current={item === topics.branch ? "page" : undefined} title={label(item)}
              onClick={() => zoomInto(item)}>{label(item)}</button>
          </React.Fragment>)}
        </nav>}
        {finder && <TopicSearch branch={topics.branch} hideDone={topics.hideDone} find={finder} setFind={setFinder}
          results={results} apply={readOnly ? undefined : history.apply} toast={toast} jump={goTo} close={stopSearch} />}
        <div ref={tree} role="tree" aria-multiselectable="true" aria-label={list ? ui("主题大纲") : ui("导图主题")} tabIndex={0}
          data-linking={!!links.source || undefined}
          data-windowed={list && scene.boxes.length >= 200 || undefined}
          aria-activedescendant={selected ? nodeId(selected) : undefined} className={"mm-tree" + (list ? " is-list" : "")}
          onCopy={(e) => exchange.clipboard(e, false)} onCut={(e) => exchange.clipboard(e, true)}
          onPaste={exchange.paste}>
          <div ref={view.stage} className="mm-stage" data-panning={view.panning || undefined} data-hand={hand || undefined}
            data-compact={compact || undefined} data-scroll={view.canScroll || undefined} data-area={area.armed || undefined}
            onPointerDownCapture={(e) => {
              if (e.button !== 1 && !(hand && e.button === 0)) return;
              e.preventDefault();
              e.stopPropagation();
              handUsed.current = true;
              focus();
              view.start(e);
            }}
            onPointerDown={(e) => {
              if ((e.target as Element).closest("button,textarea,a")) return;
              e.preventDefault();
              focus();
              if (area.active() || (!view.panning && area.start(e))) return;
              topics.setActive(null);
              view.start(e);
            }}
            onContextMenu={(e) => {
              if ((e.target as Element).closest("[data-topic-id]")) return;
              e.preventDefault();
              e.stopPropagation();
              setPopup({ name: "canvas", anchor: { x: e.clientX, y: e.clientY } });
            }}
            onPointerMove={(e) => { if (area.active()) area.move(e); else view.drag(e); }}
            onPointerUp={(e) => area.move(e, true)} onPointerCancel={area.cancel}
            onLostPointerCapture={(e) => { area.cancel(e); view.end(e); }}
            onDoubleClick={(e) => { if (e.target === e.currentTarget) view.fit(); }}>
            <div className="mm-world" style={{ transform: view.transform }}>
              {(!list || whole === "export") && <Drawing scene={visible} dark={dark} svg={svg} />}
              {!list && <LinkHits scene={visible} links={links} />}
              {!list && visible.boxes.map(topic)}
            </div>
            <div className="mm-marquee" aria-hidden="true" ref={area.overlay} />
          </div>
          {list && <OutlineRows boxes={scene.boxes} selected={selected}
            editing={draft ? scene.byId.get(draft.id) : undefined} jump={jump} printing={whole === "print"}>{topic}</OutlineRows>}
        </div>

        <div className="mm-foot">
          <div className="mm-actions mm-toolstrip">
            {!readOnly && topics.unsaved.length > 0 && <Tool name={ui("查看未保存的文字")}
              icon={<I.restore />} className="mm-recover" text={ui("草稿 {0}", topics.unsaved.length)}
              onClick={() => topics.setRecovering(true)} />}
            {area.armed ? <>
              <Tool name={ui("取消框选")} icon={<I.close />} onClick={() => { area.clear(); focus(); }} />
              <span className="mm-aim" role="status">{ui("拖动框选主题")}</span>
            </> : links.source ? <>
              <Tool name={ui("取消关联")} icon={<I.close />} onClick={links.close} />
              <span className="mm-aim" role="status">{ui("请选择要连接的主题")}</span>
            </> : multi.current ? <MultiTools multi={multi} readOnly={readOnly} format={open("format")} connect={links.connect}
              copy={() => { if (host.allowCopy?.() !== false) void multi.copy(list); }} /> : activeItem ? <>
              {!readOnly && <>
              <Tool name={ui("编辑主题")} icon={<I.edit />} onClick={() => topics.edit(activeItem)} />
              <Tool name={ui("添加子主题")} icon={<I.branch />} text={ui("子主题")} onClick={() => topics.add(activeItem, "child")} />
              {selected?.parent && <Tool name={ui("添加同级主题")} icon={<I.plus />} text={ui("同级主题")} onClick={() => topics.add(activeItem, "sibling")} />}
              {list && selected?.parent && <>
                <Tool name={ui("减少缩进")} icon={<I.outdent />} disabled={selected.depth < 2} onClick={() => topics.reorder(activeItem, "out")} />
                <Tool name={ui("增加缩进")} icon={<I.indent />} onClick={() => topics.reorder(activeItem, "in")} />
              </>}
              <i className="mm-divider" />
              <Tool name={ui("文字样式和图标")} icon={<I.textColor />} active={popup?.name === "format"} onClick={open("format")} />
              <Tool name={activeItem.pacNote?.description ? ui("编辑描述") : ui("添加描述")} icon={<I.quote />}
                active={popup?.name === "detail"} onClick={open("detail")} />
              <Tool name={activeItem.pacNote?.picture ? ui("替换图片") : ui("添加图片")} icon={<I.image />} onClick={() => exchange.choosePicture(activeItem)} />
              <Tool name={activeItem.pacNote?.done ? ui("取消完成") : ui("标记完成")} icon={<I.task />} active={!!activeItem.pacNote?.done}
                onClick={() => topics.updateNote(activeItem, { done: !activeItem.pacNote?.done })} />
              <Tool name={ui("添加关联线")} icon={<I.relation />} onClick={() => links.connect(activeItem.id)} />
              </>}
              {!!links.count(activeItem.id) && <Tool name={ui("查看关联主题")} icon={<I.swap />} text={String(links.count(activeItem.id))}
                onClick={() => links.list(activeItem.id)} />}
              {host.comment && <Tool name={ui("添加评论")} icon={<I.comment />} onClick={comment} />}
              {selected?.parent && <Tool name={ui("聚焦此主题")} icon={<I.target />} onClick={() => zoomInto(activeItem)} />}
              <Tool name={ui("主题菜单")} className={host.phone ? "mm-topic-menu" : undefined} icon={<I.more />} onClick={open("topic")} />
            </> : <>
              {host.phone ? <>
                <Tool name={ui("查找主题")} className="mm-map-search" icon={<I.search />} active={searching} onClick={() => search()} />
                {!readOnly && !list && <>
                  <Tool name={ui("布局")} icon={<I.branch />} active={popup?.name === "layout"} onClick={open("layout")} />
                  <Tool name={ui("样式")} icon={<I.palette />} active={popup?.name === "theme"} onClick={open("theme")} />
                </>}
              </> : !readOnly && <Tool name={ui("导图快捷键")} icon={<I.keyboard />} onClick={open("keys")} />}
              <span className="mm-hint">{draft ? (list ? ui("Enter 新建同级 · Tab 缩进 · Shift + Tab 提升") : ui("Enter 完成 · Shift + Enter 换行")) :
                readOnly ? ui("只读") : list ? ui("单击文字编辑 · 双击圆点聚焦") : ui("双击编辑 · 拖动空白处平移")}</span>
            </>}
          </div>
          {!list ? <div className="mm-zoom">
            <Tool name={ui("缩小")} icon={<I.minus />} disabled={percent <= 5} onClick={() => zoomBy(-1)} />
            <Tool name={ui("缩放比例")} text={percent < 1 ? "<1%" : percent + "%"} className="mm-percent" onClick={open("zoom")} />
            <Tool name={ui("放大")} icon={<I.plus />} disabled={percent >= 400} onClick={() => zoomBy(1)} />
            <i className="mm-divider" />
            <Tool name={ui("适应画布")} icon={<I.fit />} onClick={() => { view.fit(); focus(); }} />
          </div> : <span className="mm-count">{ui("{0} 个可见主题", scene.boxes.length)}</span>}
        </div>
        {!fullscreen && !readOnly && onResize && height && <HeightHandle height={height} onResize={onResize} onSave={(h) => history.apply((item) => item, h)} />}
        {exchange.inputs}
        {!readOnly && topics.recovering && !!topics.unsaved.length &&
          <Dialog className="mm-import mm-drafts" title={ui("未保存的文字")} close={() => topics.setRecovering(false)}>
            <div className="mm-dialog-head"><strong>{ui("未保存的文字")}</strong>
              <Tool name={ui("关闭")} icon={<I.close />} onClick={() => topics.setRecovering(false)} />
            </div>
            <p>{ui("草稿仅在本次打开期间保留。可以复制文字，或在「{0}」下新建主题。", label(selected?.item ?? topics.branch).slice(0, 32))}</p>
            {topics.unsaved.slice(0, 10).map((value, index) => <div key={index}>
              <div className="mm-preview">{value.text}{value.description && <div>{value.description}</div>}{value.link && <div>{value.link}</div>}</div>
              <div className="mm-dialog-actions">
                <button type="button" onClick={() => topics.discard(value)}>{ui("丢弃")}</button>
                <button type="button" onClick={() => {
                  if (host.allowCopy?.() !== false) void topics.copyText([value.text, value.description, value.link].filter(Boolean).join("\n"), ui("已复制草稿"));
                }}>{ui("复制我的文字")}</button>
                <button type="button" className="mm-primary" onClick={() => topics.restore(value)}>{ui("另存为子主题")}</button>
              </div>
            </div>)}
            {topics.unsaved.length > 10 && <p>{ui("另有 {0} 条，处理后依次显示。", topics.unsaved.length - 10)}</p>}
          </Dialog>}
        {multi.dialog}
        {links.dialog}
        {popup?.name === "format" && selected && !readOnly ?
          <FormatOptions popup={popup} item={multi.current ? { ...selected.item, pacNote: multi.current.common } : selected.item}
            close={close} update={multi.current ? (_, patch) => multi.update(patch) : topics.updateNote} /> :
          (popup?.name === "detail" || popup?.name === "link") && selected && !readOnly ?
          <DetailOptions key={selected.item.id} popup={popup} item={selected.item} close={close} update={topics.updateNote}
            remember={(fields) => {
              detailDraft.current = fields && {
                rootId: root.id, id: selected.item.id, text: label(selected.item),
                references: selected.item.pacNote?.references, ...fields,
              };
            }} /> :
          popup && (popup.name === "layout" || popup.name === "theme") && !readOnly ?
          <MapOptions root={root} compact={compact} setStyle={style} popup={popup} close={close} /> :
          popup?.name === "keys" ? <Shortcuts anchor={popup.anchor} close={close} /> :
          popup && ["topic", "canvas", "more", "zoom", "peers"].includes(popup.name) && <Popover anchor={popup.anchor} onClose={close}
            placement={popup.name === "topic" ? "bottom-start" : popup.name === "zoom" ? "top-start" : "bottom-end"}>
            {popup.name === "topic" && selected?.parent && !readOnly && !multi.current && (
              <div className="mm-colors">
                {palette.map((color, index) =>
                  <button key={color} title={ui("分支配色 {0}", (index + 1))} aria-label={ui("分支配色 {0}", (index + 1))}
                    aria-pressed={index === selected.color % palette.length} style={{ background: color }}
                    onClick={() => {
                      history.apply((tree) => change(tree, selected.item.id, (item) => ({ ...item, pacColor: index })));
                      close();
                    }} />
                )}
              </div>
            )}
            <MenuList items={menuItems} onClose={close} />
          </Popover>}
        {children}
        {drag.ghost && <div className="mm-ghost" style={{ left: drag.ghost.x + 12, top: drag.ghost.y + 12 }}>{drag.ghost.text}</div>}
      </div>
  );
}
