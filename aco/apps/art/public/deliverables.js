// Agent output is untrusted data. These compact records never contain executable
// markup, CSS, a path or a destination outside the current document.
const hex = (s) => typeof s === "string" && /^#[\da-f]{6}$/i.test(s);
const clean = (s, n) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");
function check(value) {
  if (!value) throw Error("无效的设计参数。");
}
export function skillValue(raw) {
  const { title, description, prompt, example } = JSON.parse(raw);
  check(
    clean(title, 70) &&
      typeof prompt === "string" &&
      prompt.trim() &&
      prompt.length <= 3500 &&
      !prompt.includes("\0"),
  );
  return {
    title: clean(title, 70),
    kind: "chat",
    description: clean(description, 160),
    prompt: prompt.trim(),
    example: clean(example, 300),
  };
}
export function paletteValue(raw) {
  const { title, layout, ratio, colors } = JSON.parse(raw);
  check(Array.isArray(colors) && colors.length >= 2 && colors.length <= 10);
  const seen = new Set();
  return {
    title: clean(title, 60) || "品牌配色",
    layout: ["equal", "weighted", "geometry", "cards"].includes(layout) ? layout : "cards",
    ratio: ["1:1", "4:5", "3:4", "2:3", "9:16", "16:9"].includes(ratio) ? ratio : "4:5",
    colors: colors.map((v, i) => {
      const [color, name, use, weight] = Array.isArray(v) ? v : [v.hex, v.name, v.use, v.weight];
      check(hex(color) && !seen.has(color.toUpperCase()));
      seen.add(color.toUpperCase());
      return {
        hex: color.toUpperCase(),
        name: clean(name, 24) || "色彩 " + (i + 1),
        use: clean(use, 42),
        weight: Number.isFinite(weight) ? Math.max(1, Math.min(100, weight)) : 1,
      };
    }),
  };
}
export function shotValue(raw, previous) {
  const [start, end, description, subtitle] = JSON.parse(raw);
  check(
    [start, end].every(Number.isFinite) &&
      start >= (previous?.end ?? 0) &&
      end - start >= 0.05 &&
      end <= 21600 &&
      clean(description, 280),
  );
  return { start, end, description: clean(description, 280), subtitle: clean(subtitle, 240) };
}
export function prototypeValue(raw) {
  const { title, accent, background, pages } = JSON.parse(raw);
  check(Array.isArray(pages) && pages.length >= 2 && pages.length <= 16);
  return {
    title: clean(title, 60) || "交互原型",
    accent: hex(accent) ? accent : "#18574f",
    background: hex(background) ? background : "#f5f5f4",
    pages: pages.map((p) => {
      check(
        clean(p.title, 60) &&
          Array.isArray(p.items) &&
          p.items.length <= 10 &&
          Array.isArray(p.links) &&
          p.links.length > 0 &&
          p.links.length <= 6,
      );
      return {
        title: clean(p.title, 60),
        subtitle: clean(p.subtitle, 120),
        items: p.items.map((v) => clean(v, 100)).filter(Boolean),
        links: p.links.map(([name, destination]) => {
          check(
            clean(name, 40) &&
              Number.isInteger(destination) &&
              destination >= 1 &&
              destination <= pages.length,
          );
          return { name: clean(name, 40), to: destination };
        }),
      };
    }),
  };
}
export function stamp(seconds, srt = false) {
  const ms = Math.round(seconds * 1000);
  const hh = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const mm = String(Math.floor(ms / 60000) % 60).padStart(2, "0");
  const ss = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  return (
    (srt || hh !== "00" ? hh + ":" : "") +
    mm +
    ":" +
    ss +
    (srt ? "," : ".") +
    String(ms % 1000).padStart(3, "0")
  );
}
export function subtitles(shots) {
  return shots
    .filter((s) => s.subtitle)
    .map(
      (s, i) =>
        i +
        1 +
        "\n" +
        stamp(s.start, true) +
        " --> " +
        stamp(s.end, true) +
        "\n" +
        s.subtitle.replace(/[<>]/g, "") +
        "\n",
    )
    .join("\n");
}
export function tokens(palette) {
  return (
    ":root {\n" +
    palette.colors
      .map(({ hex }, i) => "  --color-" + String(i + 1).padStart(2, "0") + ": " + hex + ";")
      .join("\n") +
    "\n}"
  );
}
export function ink(bg) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(bg.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? "#000000" : "#ffffff";
}

export function deckValue(raw) {
  const { title, accent, pages } = JSON.parse(raw);
  check(clean(title, 80) && Array.isArray(pages) && pages.length > 0 && pages.length <= 16);
  return {
    title: clean(title, 80),
    accent: hex(accent) ? accent : "#195D48",
    pages: pages.map(({ title, label, points }) => {
      check(clean(title, 48) && Array.isArray(points) && points.length <= 4);
      return {
        title: clean(title, 48),
        label: clean(label, 42),
        points: points.map((p) => {
          check(clean(p, 90));
          return clean(p, 90);
        }),
      };
    }),
  };
}
