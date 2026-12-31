// Inset strokes stay inside selection bounds, even when a layer is rotated.
// Fill the ring and interior separately to keep layer opacity uniform.
export const closedShape = (n) => ["rect", "ellipse", "frame"].includes(n.kind);
export const hasBorder = (n) => closedShape(n) && n.stroke > 0 && n.strokeColor !== undefined;
export function validShapeStyle(n) {
  if (
    n.strokeColor !== undefined &&
    (!closedShape(n) || typeof n.strokeColor !== "string" || !/^#[a-fA-F\d]{6}$/.test(n.strokeColor))
  )
    return false;
  if (
    n.noFill !== undefined &&
    (!closedShape(n) || typeof n.noFill !== "boolean" || (n.noFill && !hasBorder(n)))
  )
    return false;
  return true;
}
export function shapeStyle(n, key, value) {
  if (!closedShape(n)) return { [key]: value };
  if (key === "stroke")
    return { stroke: value, strokeColor: n.strokeColor ?? "#222222", noFill: !!value && !!n.noFill };
  if (key === "noFill" || key === "strokeColor")
    return {
      stroke: n.stroke || 3,
      strokeColor: n.strokeColor ?? "#222222",
      [key]: value,
    };
  return key === "color" ? { color: value, noFill: false } : { [key]: value };
}

function contour(n, inset) {
  const w = Number(n.w),
    h = Number(n.h),
    x = w - inset,
    y = h - inset;
  if (x <= inset || y <= inset) return "";
  if (n.kind === "ellipse") {
    const arc = "A" + (w / 2 - inset) + " " + (h / 2 - inset) + " 0 0 1 ";
    return "M" + inset + " " + h / 2 + arc + x + " " + h / 2 + arc + inset + " " + h / 2 + "Z";
  }
  const r = Math.max(0, Math.min(n.radius || 0, w / 2, h / 2) - inset);
  if (!r) return "M" + inset + " " + inset + "H" + x + "V" + y + "H" + inset + "Z";
  const arc = "A" + r + " " + r + " 0 0 1 ";
  return (
    "M" +
    (inset + r) +
    " " +
    inset +
    "H" +
    (x - r) +
    arc +
    x +
    " " +
    (inset + r) +
    "V" +
    (y - r) +
    arc +
    (x - r) +
    " " +
    y +
    "H" +
    (inset + r) +
    arc +
    inset +
    " " +
    (y - r) +
    "V" +
    (inset + r) +
    arc +
    (inset + r) +
    " " +
    inset +
    "Z"
  );
}
function regions(n) {
  const inner = contour(n, Number(n.stroke));
  const parts = [[contour(n, 0) + inner, n.strokeColor]];
  if (inner && !n.noFill) parts.push([inner, n.color ?? (n.kind === "frame" ? "#ffffff" : "#161619")]);
  return parts;
}
export function shapeMarkup(n) {
  return regions(n)
    .map(
      ([d, fill]) =>
        '<path fill-rule="evenodd" d="' +
        d +
        '" fill="' +
        (/^#[a-f\d]{6}$/i.test(fill) ? fill : "#161619") +
        '"/>',
    )
    .join("");
}
export function paintBorderedShape(ctx, n) {
  for (const [d, fill] of regions(n)) {
    ctx.fillStyle = fill;
    ctx.fill(new Path2D(d), "evenodd");
  }
}
