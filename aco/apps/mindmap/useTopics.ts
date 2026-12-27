import { ui } from "./i18n.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Notice } from "./ui.js";
import { branchData, writeClipboard } from "./io.js";
import {
  annotate, change, child, decodeBranches, duplicate, foldTo, fromOutline, insert, label, locate, move,
  outline, remove, rename, topicPath, type Note, type Placement, type Topic,
} from "./model.js";
import { addTopic, commitDraft, type Add, type Draft, type Finish, type Result } from "./draft.js";
import { wrap } from "./geometry.js";
import { limits, safeLink } from "./attributes.js";
import { layout, textMeasure, visibleSiblings, type Box } from "./layout.js";
import { useMultiSelect } from "./MultiSelect.js";
import type { RecoveredText } from "./merge.js";

type Update = (transform: (root: Topic) => Topic) => boolean;
type Reorder = "up" | "down" | "out" | "in";
type SavedText = Pick<Draft, "id" | "text" | "references"> & { description?: string; link?: string };

export function useTopics(root: Topic, readOnly: boolean, apply: Update, focus: () => void, compact: boolean, toast: Notice) {
  const [active, activate] = useState<string | null>(null);
  const [focusId, setFocusId] = useState("");
  const [revealed, setRevealed] = useState("");
  const [hideDone, setHideDone] = useState(false);
  const [folds, setFolds] = useState(new Map<string, boolean>());
  const [editing, setEditing] = useState<Draft | null>(null);
  const pending = useRef<Draft | null>(null);
  const afterInsert = useRef<{ id: string; caret?: number } | null>(null);
  const [unsaved, setUnsaved] = useState<SavedText[]>([]);
  const [recovering, setRecovering] = useState(false);
  const measure = useMemo(textMeasure, []);
  const draft = !readOnly ? editing : null;

  // 聚焦和搜索仅影响这个窗口。所有结构修改都基于宿主的最新整棵树。
  const path = useMemo(() => focusId ? topicPath(root, focusId) : [], [root, focusId]);
  const branch = path.at(-1) ?? root;
  const scene = useMemo(() => {
    const local = new Map(folds);
    if (branch !== root && !local.has(branch.id)) local.set(branch.id, false);
    if (revealed) for (const n of topicPath(branch, revealed).slice(0, -1)) local.set(n.id, false);
    const view = branch === root ? root : {
      ...branch, layout: root.layout, branchShape: root.branchShape, pacTheme: root.pacTheme, pacShape: root.pacShape,
    };
    const preview = draft ? change(view, draft.id, (item) => rename(item, draft.text)) : view;
    return layout(preview, local, measure, compact, draft?.id, hideDone, draft?.fixedEditWidth);
  }, [root, branch, draft, folds, measure, compact, revealed, hideDone]);
  const selected = active ? scene.byId.get(active) : undefined;
  const multi = useMultiSelect({
    branch, active, scene, readOnly, activate, focus, toast, apply, reveal,
    added: (result) => selectAdded(branch.id, result),
  });
  function setActive(id: string | null) {
    multi.clear();
    activate(id);
  }
  function setDraft(value: Draft | null) {
    pending.current = value;
    setEditing(value);
  }

  function zoomInto(item: Topic) {
    setFocusId(item.id === root.id ? "" : item.id);
    setFolds(new Map());
    setRevealed("");
    setActive(item.id);
    focus();
  }

  function reveal(id: string, external = false) {
    if (external) {
      setFocusId("");
      setHideDone(false);
    }
    setRevealed(id);
    setActive(id || null);
  }

  useEffect(() => {
    setFolds((old) => old.size ? new Map() : old);
    if (readOnly) setDraft(null);
  }, [readOnly]);

  function edit(item: Topic, options: { typed?: string; caret?: number; fresh?: boolean } = {}) {
    if (readOnly) return;
    setActive(item.id);
    const references = item.pacNote?.references;
    setDraft({
      id: item.id, initial: label(item), text: options.typed ?? label(item),
      caret: options.caret ?? options.typed?.length, fresh: options.fresh,
      references, initialRefs: references, initialLink: item.pacNote?.link, fixedEditWidth: scene.boxes.length >= 200,
    });
  }

  function selectAdded(id: string, result: Result) {
    if (!result.added) return;
    setFolds((old) => {
      if (!old.has(id)) return old;
      const local = new Map(old);
      local.delete(id);
      return local;
    });
    // A document node view can render after the keystroke. Wait for its actual node.
    afterInsert.current = { id: result.added.id, caret: result.caret };
    setActive(result.added.id);
  }

  function add(item: Topic, kind: Add) {
    if (readOnly || (kind === "parent" && item.id === branch.id)) return;
    let result: Result;
    if (apply((tree) => {
      result = addTopic(tree, branch.id, item, kind);
      return result.root;
    })) selectAdded(item.id, result!);
  }

  useLayoutEffect(() => {
    const request = afterInsert.current;
    if (!request) return;
    const item = locate(root, request.id)?.node;
    if (!item) return;
    afterInsert.current = null;
    edit(item, { fresh: true, caret: request.caret });
  }, [root]);

  function updateNote(item: Topic, patch: Note, check?: (current: Note) => boolean) {
    if (readOnly) return false;
    return apply((tree) => change(tree, item.id, (current) => {
      if (check && !check(current.pacNote ?? {})) {
        toast(ui("这个主题已在别处更新，未覆盖新的内容"), "info");
        return current;
      }
      return annotate(current, patch);
    }));
  }

  async function copyText(text: string, success: string) {
    const ok = await writeClipboard({ "text/plain": text });
    toast(ok ? success : ui("无法访问剪贴板"), ok ? "ok" : "error");
  }

  // Recovery stays in this editor's memory. Never persist private drafts to
  // shared data or overwrite a collaborator's text when restoring one.
  function keepDraft(value: Draft, message: string) {
    if (!value.text.trim() || (value.text === value.initial && !value.pastedLink)) {
      toast(message, "info");
      return;
    }
    storeText([{ ...value, link: value.pastedLink?.url }]);
    toast(ui("{0}，已暂存你的文字", message), "info", { label: ui("查看草稿"), run: () => setRecovering(true) });
  }

  function storeText(values: SavedText[]) {
    setUnsaved((old) => {
      const seen = new Set<string>();
      return values.concat(old).filter(({ id, text, description, references, link }) => {
        const key = JSON.stringify([id, text, description, references, link]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
  }

  function recover(values: RecoveredText[], message = ui("多处同时修改了相同的内容，已暂存另一版本")) {
    storeText(values);
    toast(message, "info", { label: ui("查看草稿"), run: () => setRecovering(true) });
  }

  function discard(value: SavedText) {
    setUnsaved((all) => all.filter((item) => item !== value));
    if (unsaved.length <= 1) setRecovering(false);
  }

  function restore(value: SavedText) {
    if (readOnly) return;
    const link = safeLink(value.link);
    const description = value.link && !link ? [value.description, value.link].filter(Boolean).join("\n") : value.description;
    if (description && description.length > limits.description) {
      toast(ui("说明与未完成的网址合计过长，请先复制草稿"), "info");
      return;
    }
    const item = annotate(child(value.text.trim()), {
      references: value.references?.filter((ref) => value.text.includes("@" + ref.label)),
      link, description,
    });
    const target = selected?.item ?? branch;
    if (apply((tree) => insert(tree, target.id, [item]))) {
      discard(value);
      setRecovering(false);
      reveal(item.id);
      focus();
    }
  }

  // 协作者收起了上级或删除了当前主题。卸载输入框时不会触发可靠的 blur。
  useEffect(() => {
    const current = pending.current;
    if (!draft || current?.id !== draft.id || scene.byId.has(draft.id)) return;
    setDraft(null);
    setActive(null);
    if (current.text.trim() && current.text !== current.initial) {
      keepDraft(current, ui("正在编辑的主题已被收起或删除"));
    }
  }, [draft, scene]);

  function finish(action: Finish, sourceId?: string): boolean {
    const current = pending.current;
    if (!current || (sourceId && sourceId !== current.id)) return false;
    const box = scene.byId.get(current.id);
    if (box && (action === "previous" || action === "next") &&
        !scene.boxes[box.index + (action === "next" ? 1 : -1)]) return false;
    if (box && (action === "indent" || action === "outdent")) {
      if (action === "indent" && current.id === branch.id) return finish("child");
      reorder(box.item, action === "indent" ? "in" : "out", true);
      return true;
    }
    if (action !== "cancel" && !readOnly) {
      const request: { result?: Result; unchanged?: boolean } = {};
      const ok = apply((tree) => {
        const result = commitDraft(tree, branch.id, current, action);
        request.result = result;
        request.unchanged = result?.root === tree;
        return result?.root ?? tree;
      });
      if (!ok && !request.unchanged) {
        if (action === "removeEmpty") return false;
        // Keep the input on a rejected size/depth check, even when Enter would
        // normally advance to a sibling. On blur the original row may unmount.
        if (request.result && action !== "blur") return false;
        keepDraft(current, request.result ? ui("当前修改未能保存") : ui("该主题已在别处修改或删除"));
        setDraft(null);
        if (action !== "blur") focus();
        return false;
      }
      setDraft(null);
      if (request.result?.added) {
        selectAdded(current.id, request.result);
        return true;
      }
      if (box && (action === "previous" || action === "next" || action === "removeEmpty")) {
        const next = scene.boxes[box.index + (action === "next" ? 1 : -1)];
        if (next) {
          edit(next.item, { caret: action === "next" ? 0 : label(next.item).length });
          return true;
        }
      }
    } else setDraft(null);
    if (action !== "blur") focus();
    return true;
  }

  // 刷新或页面切入后台时也提交仍在编辑的主题。
  useEffect(() => {
    if (!draft) return;
    const save = () => finish("blur");
    const visibility = () => { if (document.hidden) save(); };
    window.addEventListener("pagehide", save, true);
    document.addEventListener("visibilitychange", visibility, true);
    return () => {
      window.removeEventListener("pagehide", save, true);
      document.removeEventListener("visibilitychange", visibility, true);
    };
  }, [draft?.id]);

  function toggle(box: Box) {
    if (!box.item.children.length) return;
    setRevealed("");
    if (readOnly || (branch !== root && box.item.id === branch.id)) {
      setFolds((old) => new Map(old).set(box.item.id, !box.collapsed));
    } else {
      setFolds((old) => { const local = new Map(old); local.delete(box.item.id); return local; });
      apply((tree) => change(tree, box.item.id, (item) => ({ ...item, isCollapsed: !box.collapsed })));
    }
    setActive(box.item.id);
    focus();
  }

  function fold(level: number) {
    setRevealed("");
    const local = new Map<string, boolean>();
    if (readOnly) {
      const visit = (item: Topic, depth: number) => {
        local.set(item.id, depth >= level);
        item.children.forEach((node) => visit(node, depth + 1));
      };
      visit(branch, 0);
    } else apply((tree) => change(tree, branch.id, (item) => foldTo(item, level)));
    setFolds(local);
    setActive(branch.id);
    focus();
  }

  function erase(item: Topic, checkSnapshot = false) {
    const from = visibleSiblings(scene.byId.get(item.id));
    if (readOnly || !from) return;
    const next = from.next ?? from.prev ?? from.parent;
    if (apply((tree) => {
      if (checkSnapshot && JSON.stringify(locate(tree, item.id)?.node) !== JSON.stringify(item)) {
        toast(ui("分支已更新，已复制原内容并保留新版本"), "info");
        return tree;
      }
      return remove(tree, item.id);
    })) setActive(next.id);
    focus();
  }

  function paste(item: Topic, text: string, encoded: string) {
    if (readOnly || !text.trim()) return;
    const copied = decodeBranches(encoded, text);
    if (!copied && (text.length > 64000 || text.split("\n").length > 500)) {
      toast(ui("大纲较长，请使用「导入文件」"), "info");
      return;
    }
    try {
      const items = copied ?? fromOutline(text);
      if (!items.length) return;
      if (apply((tree) => insert(tree, item.id, items))) reveal(items[0].id);
      focus();
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("无法粘贴这段内容"), "error");
    }
  }

  function pasteOutline(text: string) {
    const current = pending.current;
    if (!current || readOnly) return false;
    try {
      if (text.length > 64000 || text.split("\n").length > 500) {
        toast(ui("大纲较长，请使用「导入文件」"), "info");
        return true;
      }
      const [first, ...rest] = fromOutline(text);
      if (!first) return false;
      const saved = apply((tree) => {
        const original = locate(tree, current.id)?.node;
        if (!original || label(original) !== current.initial) {
          toast(ui("这个主题已在别处修改，未覆盖新内容"), "info");
          return tree;
        }
        let next = change(tree, current.id, (item) => annotate(rename(item, label(first)), {
          references: undefined, ...first.pacNote,
        }));
        if (first.children.length) next = insert(next, current.id, first.children);
        if (rest.length) next = insert(next, current.id, rest, current.id === branch.id ? "inside" : "after");
        return next;
      });
      if (saved) { setDraft(null); reveal(current.id); focus(); }
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("大纲格式有误"), "error");
    }
    return true;
  }

  function clone(item: Topic) {
    if (readOnly || item.id === branch.id) return;
    const fresh = duplicate(item);
    if (apply((tree) => insert(tree, item.id, [fresh], "after"))) setActive(fresh.id);
    focus();
  }

  function relocate(id: string, target: string, placement: Placement, keepEditing = false) {
    if (readOnly || id === branch.id || (target === branch.id && placement !== "inside")) return;
    if (apply((tree) => move(tree, id, target, placement))) reveal(id);
    if (!keepEditing) focus();
  }

  function reorder(item: Topic, action: Reorder, keepEditing = false) {
    const from = visibleSiblings(scene.byId.get(item.id));
    if (!from) return;
    const { parent, prev, next } = from;
    if (action === "out" && parent.id !== branch.id) relocate(item.id, parent.id, "after", keepEditing);
    else if (action === "in" && prev) relocate(item.id, prev.id, "inside", keepEditing);
    else if (action === "up" && prev) relocate(item.id, prev.id, "before", keepEditing);
    else if (action === "down" && next) relocate(item.id, next.id, "after", keepEditing);
    else if (keepEditing) toast(action === "in" ? ui("当前主题前没有同级主题") : ui("已经是一级主题"), "info");
  }

  async function copy(item: Topic, list: boolean, cut = false) {
    if (cut && (readOnly || item.id === branch.id)) return;
    if (!await writeClipboard(branchData(item, list))) return toast(ui("无法访问剪贴板"), "error");
    if (cut) erase(item, true);
    else toast(list ? ui("已复制大纲") : ui("已复制分支"));
  }

  return {
    scene, selected, draft, multi, setActive, edit, add, erase, paste, pasteOutline, clone, copy, toggle, fold, updateNote,
    path, branch, zoomInto, reveal, hideDone, setHideDone, copyText, copyOutline: (item: Topic) => copyText(outline(item), ui("已复制大纲")),
    expandLocal: (id: string) => setFolds((old) => new Map(old).set(id, false)),
    relocate, reorder, finish, unsaved, recovering, setRecovering, recover, restore, discard,
    onText(next: Draft, list: boolean) {
      const current = pending.current;
      if (!current || current.id !== next.id) return;
      pending.current = next;
      if (list) return;
      if (next.fixedEditWidth) {
        const box = scene.byId.get(current.id);
        if (box) {
          const lines = wrap(next.text, box.wrapWidth, (text) => measure(text, box.font, box.weight));
          if (Math.min(6, lines.length) === box.lines.length) return;
        }
      }
      setEditing(next);
    },
  };
}
