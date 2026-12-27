// 任务与正文共用一份数据。只读任务的首段，嵌套子任务独立成行。
/**
 * @typedef {import("@tiptap/pm/model").Node} PMNode
 * @typedef {{id: string, label: string}} Owner
 * @typedef {{taskId: string | null, blockId: string | null, title: string, section: string,
 *   done: boolean, owner: Owner | null, due: string | null, pending: boolean}} Task
 * @typedef {{node: PMNode, pos: number, task: Task}} TaskEntry
 */

export function isoToday(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 保持已有任务的判断规则，首个 @人 是负责人，最后一个日期是截止日期。
// 编辑任务设置时只更新这两个节点，保留正文中其余提及和日期。
/** @param {PMNode} item */
export function taskSlots(item) {
  let owner = -1;
  let due = -1;
  item.firstChild?.forEach((child, offset) => {
    if (child.type.name === "userMention" && owner < 0) owner = offset;
    if (child.type.name === "dateChip" && child.attrs.date) due = offset;
  });
  return { owner, due };
}

/** @param {PMNode} item */
export function taskInfo(item) {
  const slots = taskSlots(item);
  const person = slots.owner < 0 ? null : item.firstChild?.nodeAt(slots.owner)?.attrs;
  const owner = person ? { id: person.id, label: person.label } : null;
  const due = slots.due < 0 ? null : item.firstChild?.nodeAt(slots.due)?.attrs.date;
  let title = "";
  let pending = !!(item.attrs.suggest || item.firstChild?.attrs.suggest);
  item.firstChild?.forEach((child, offset) => {
    if (child.marks.some((mark) => mark.type.name.startsWith("suggest"))) pending = true;
    if (offset === slots.owner || offset === slots.due || child.marks.some((mark) => mark.type.name === "suggestInsert")) return;
    if (child.type.name === "dateChip") title += child.attrs.date || "";
    else if (child.type.name === "userMention") title += "@" + child.attrs.label;
    else if (child.type.name === "docMention") title += child.attrs.title || "文档";
    else if (child.isText) title += child.text;
    else title += " ";
  });
  return { title: title.trim(), owner, due, done: !!item.attrs.checked, pending };
}

/** @param {PMNode} doc @returns {TaskEntry[]} */
export function listTasks(doc) {
  const entries = [];
  let section = "";
  doc.descendants((node, pos, parent) => {
    if (parent === doc && node.type.name === "heading") section = node.textContent;
    if (node.isTextblock) return false;
    if (node.type.name !== "taskItem") return;
    const $pos = doc.resolve(pos);
    const task = {
      taskId: node.attrs["block-id"], blockId: $pos.node(1).attrs["block-id"],
      section, ...taskInfo(node),
    };
    for (let d = 1; d <= $pos.depth; d++) {
      if ($pos.node(d).attrs.suggest) task.pending = true;
    }
    entries.push({ pos, node, task });
  });
  return entries;
}
