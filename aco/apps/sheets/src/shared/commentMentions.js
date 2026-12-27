// start 与文本框的 selectionStart 一样，单位是 UTF-16。选中的账号可以重名或包含空格。
// 手填的 @姓名 只作标记和搜索，不能据此判断收件人。
export function validTargets(text, targets) {
  if (!Array.isArray(targets) || targets.length > 100) return false;
  let end = 0;
  for (const it of targets) {
    if (!it || typeof it.id !== "string" || !it.id || it.id.length > 512 ||
        typeof it.kind !== "string" || !it.kind || it.kind.length > 64 ||
        typeof it.label !== "string" || !it.label.trim() || it.label !== it.label.trim() || it.label.length > 200 ||
        /[\r\n]/.test(it.label) || Object.keys(it).some((k) => !["id", "kind", "label", "start"].includes(k)) ||
        !Number.isSafeInteger(it.start) || it.start < end || !text.startsWith("@" + it.label, it.start)) return false;
    end = it.start + it.label.length + 1;
  }
  return true;
}

export function mentionSpans(text, targets = []) {
  const spans = [];
  let offset = 0;
  function plain(end) {
    for (const match of text.slice(offset, end).matchAll(/@([^\s@,，。:：;；!！?？]+)/g)) {
      spans.push({ start: offset + match.index, label: match[1] });
    }
  }
  for (const target of targets) {
    plain(target.start);
    spans.push(target);
    offset = target.start + target.label.length + 1;
  }
  plain(text.length);
  return spans;
}

// 一次输入、粘贴或光标选区替换。整段保留的提及随文字移动，改名后需要重新选择账号。
export function shiftTargets(before, after, targets = [], picked, caret) {
  if (!targets.length) return picked ? [picked] : [];
  let left = 0, right = 0;
  const length = Math.min(before.length, after.length);
  // 用输入事件后的光标确定未编辑的尾部，区分例如删除两个同名提及中的第一个。
  if (Number.isInteger(caret) && caret >= 0 && caret <= after.length && before.endsWith(after.slice(caret))) {
    right = after.length - caret;
  }
  while (left < length - right && before[left] === after[left]) left++;
  while (right < length - left && before[before.length - 1 - right] === after[after.length - 1 - right]) right++;
  const moved = [];
  for (const target of targets) {
    const end = target.start + target.label.length + 1;
    if (target.start >= before.length - right) moved.push({ ...target, start: target.start + after.length - before.length });
    else if (end <= left && (end < left || !/^[^\s@,，。:：;；!！?？]/.test(after.slice(left)))) moved.push(target);
  }
  if (!picked) return moved;
  const others = moved.filter((target) => target.start !== picked.start);
  return [...others, picked].sort((a, b) => a.start - b.start);
}
