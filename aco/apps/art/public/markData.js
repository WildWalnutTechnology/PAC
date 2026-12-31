export const MAX_MARKS = 10;
const rad = (angle) => ((angle || 0) * Math.PI) / 180;
const oriented = (value, flipped) => (flipped ? 1 - value : value);
const fraction = (value) => Math.max(0, Math.min(1, value));
const atPercent = (n) => Math.round(n * 1000) / 10 + "%";

// Marks refer to the original file, even when its canvas instance has been
// cropped, turned or mirrored. Keep the two projections inverse to one another.
export function sourcePoint(node, point) {
  const a = rad(node.angle);
  const dx = point.x - node.x - node.w / 2,
    dy = point.y - node.y - node.h / 2;
  const [x, y, w, h] = node.crop ?? [0, 0, 1, 1];
  return {
    x: fraction(x + w * oriented(0.5 + (dx * Math.cos(a) + dy * Math.sin(a)) / node.w, node.flipX)),
    y: fraction(y + h * oriented(0.5 + (dy * Math.cos(a) - dx * Math.sin(a)) / node.h, node.flipY)),
  };
}
export function worldPoint(node, mark) {
  const [x, y, w, h] = node.crop ?? [0, 0, 1, 1];
  const u = oriented((mark.x - x) / w, node.flipX),
    v = oriented((mark.y - y) / h, node.flipY);
  if (u < -1e-5 || u > 1.00001 || v < -1e-5 || v > 1.00001) return;
  const dx = (u - 0.5) * node.w,
    dy = (v - 0.5) * node.h,
    a = rad(node.angle);
  return {
    x: node.x + node.w / 2 + dx * Math.cos(a) - dy * Math.sin(a),
    y: node.y + node.h / 2 + dy * Math.cos(a) + dx * Math.sin(a),
  };
}
export function markedPrompt(draft) {
  const text = draft.prompt.trim();
  const marks = draft.marks;
  if (!marks?.length) return text;
  if (draft.kind !== "image" || marks.length > MAX_MARKS) throw Error("请在图片编辑中使用最多 10 个标记。");
  if (!text && !marks.some((m) => m.note.trim())) return "";
  const details = marks.map((mark, i) => {
    const index = draft.refs.indexOf(mark.asset);
    if (index < 0 || ![mark.x, mark.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1))
      throw Error("标记的参考图已移除，请重新标记。");
    return (
      "标记 " +
      (i + 1) +
      " · 参考图 " +
      (index + 1) +
      "，距左 " +
      atPercent(mark.x) +
      "，距上 " +
      atPercent(mark.y) +
      (mark.color ? "，取样色 " + mark.color : "") +
      (mark.note.trim() ? "。" + mark.note.trim() : "")
    );
  });
  const prompt = [
    "只编辑参考图中标记位置的对象。坐标以原图左上角为原点，不要画出标记、坐标或取样色。保留未指定的区域。",
    ...details,
    text,
  ]
    .filter(Boolean)
    .join("\n");
  if (prompt.length > 4000) throw Error("描述与标记合计超过 4000 字，请缩短描述。");
  return prompt;
}
