const mono = "Menlo,Consolas,monospace";
const tokens = "=+<>{}01_:/[]#*%.-";
// Background texture uses fixed source text, never session contents.
const code = [
  "const paths = nodes.map(node => ({x: node.x, y: node.y}));",
  "for (const path of paths) { const {x, y} = path; moveTo(x, y); lineTo(x + step, y); }",
  "const time = Math.floor(elapsed / 95); const edge = progress * (width + 240) - 120;",
  "return branches.flatMap(item => item.open ? outline(item.children) : []);",
].join(" ");

function smooth(t: number) {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

interface Glyph {
  offset: number;
  symbol: string;
  advance: number;
}

// Fit whole glyphs so the sweep never divides a wide character.
function measure(ctx: CanvasRenderingContext2D, text: string, width: number, cell: number) {
  const glyphs: Glyph[] = [];
  const fit = Math.max(0.8, Math.min(1, width / Math.max(1, ctx.measureText(text).width)));
  let offset = 0;
  for (const symbol of text) {
    const advance = ctx.measureText(symbol).width * fit;
    if (offset + advance > width + 1) {
      while (glyphs.length && offset + cell > width) offset = glyphs.pop()!.offset;
      glyphs.push({ offset: Math.max(0, width - cell), symbol: "…", advance: cell });
      break;
    }
    glyphs.push({ offset, symbol, advance });
    offset += advance;
  }
  return glyphs;
}

// Read the rendered text instead of depending on the current result card markup.
// A range can span several lines, including balanced headings and mixed scripts.
function progressLines(
  pane: Element,
  add: (el: Element, rect: DOMRect, text: string, title: boolean) => void,
) {
  const area = pane.getBoundingClientRect();
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    const text = node.textContent;
    if (
      !el ||
      !text?.trim() ||
      el.closest("svg, [aria-hidden=true], [data-topic-form]") ||
      !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    )
      continue;
    const bounds = el.getBoundingClientRect();
    if (!bounds.width || bounds.bottom <= area.top || bounds.top >= area.bottom) continue;
    const title = el.matches("[data-topic-label] > span, strong");
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    if (!rects.length) continue;
    if (rects[0]!.bottom >= rects[rects.length - 1]!.top) {
      add(el, range.getBoundingClientRect(), text, title);
      continue;
    }
    let start = 0;
    let offset = 0;
    let bottom = rects[0]!.bottom;
    for (const symbol of text) {
      range.setStart(node, offset);
      range.setEnd(node, offset + symbol.length);
      const rect = range.getBoundingClientRect();
      if (rect.top >= bottom) {
        range.setStart(node, start);
        range.setEnd(node, offset);
        add(el, range.getBoundingClientRect(), text.slice(start, offset), title && !start);
        if (rect.top >= area.bottom) break;
        start = offset;
        bottom = rect.bottom;
      }
      offset += symbol.length;
    }
    if (offset === text.length) {
      range.setStart(node, start);
      range.setEnd(node, offset);
      add(el, range.getBoundingClientRect(), text.slice(start), title && !start);
    }
  }
}

// Capture the visible rows and connections in the stage's own coordinate system.
// The supervisor's animation clock drives both passes, including pause/resume.
export function createWorkSweep(canvas: HTMLCanvasElement) {
  const stage = canvas.closest<HTMLElement>("[data-work-stage]")!;

  const text = document.createElement("canvas");
  const context = text.getContext("2d");
  const output = canvas.getContext("2d");
  if (!context || !output) return;
  const ctx = context;
  canvas.hidden = false;
  const box = canvas.getBoundingClientRect();
  const { width: w, height: h } = box;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  text.width = canvas.width;
  text.height = canvas.height;
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  const dark = !!stage.closest(".dark");
  const font = w < 650 ? 10 : 12;
  const cell = font * 0.602;
  const paint = ctx.createLinearGradient(0, h * 0.9, w, h * 0.15);
  (dark
    ? ["#63dffa", "#819eff", "#d8e2ff", "#ac97ff", "#f68edf"]
    : ["#007595", "#2549ce", "#3859f6", "#653fc3", "#b03798"]
  ).forEach((color, i) => paint.addColorStop(i / 4, color));
  const streams: { x: number; y: number; lit: boolean; title: boolean; glyphs: Glyph[] }[] = [];
  const twigs: [number, number, string][] = [];
  const points: { x: number; y: number; lit: boolean }[] = [];
  function capture() {
    streams.length = twigs.length = points.length = 0;
    ctx.font = font + "px " + mono;
    const origin = canvas.getBoundingClientRect();
    for (const pane of stage.querySelectorAll("[data-work-pane]")) {
      const area = pane.getBoundingClientRect();
      if (!area.width) continue;
      function add(el: Element, r: DOMRect, text: string, title: boolean) {
        if (!r.width || r.top < area.top || r.bottom > area.bottom || r.left >= area.right) return;
        const width = Math.min(r.width, area.right - r.left);
        streams.push({
          x: r.left - origin.left,
          y: r.top + r.height / 2 - origin.top,
          lit: !!el.closest("[data-lit]"),
          title,
          glyphs: measure(ctx, text.trim(), width, cell),
        });
      }
      if (pane.matches("[data-work-right]")) {
        progressLines(pane, add);
        continue;
      }
      for (const el of pane.querySelectorAll("[data-glyph], [data-work-row] small")) {
        if (el.parentElement?.closest("[data-glyph], small")) continue;
        const r = el.getBoundingClientRect();
        const strip = el.closest("[data-work-agents]")?.getBoundingClientRect();
        if (strip && (r.left < strip.left || r.right > strip.right)) continue;
        add(el, r, el.textContent, el.matches("[data-glyph]"));
      }
      for (const branch of pane.querySelectorAll("li")) {
        const r = branch.getBoundingClientRect();
        if (!r.width || r.bottom < area.top || r.top > area.bottom) continue;
        const line = getComputedStyle(branch, "::before");
        const x = r.left - origin.left + (Number.parseFloat(line.left) || 0);
        const row = branch.querySelector("[data-work-row]")?.getBoundingClientRect();
        if (!row?.height) continue;
        const y = row.top + row.height / 2 - origin.top;
        const root = branch.matches("[data-work-left] > ul > li:first-child");
        const top = Math.max(root ? row.top + row.height / 2 : r.top, area.top) - origin.top;
        const bottom = Math.min(r.bottom, area.bottom) - origin.top;
        const first = Math.max(top, Math.ceil((top - y) / 10) * 10 + y);
        const end = branch.nextElementSibling ? bottom : Math.min(bottom, y + 1);
        for (let py = first; py < end; py += 10) {
          twigs.push([x, py, Math.abs(py - y) < 1 ? "+-" : "|"]);
        }
      }
    }
    for (const path of stage.querySelectorAll<SVGPathElement>("[data-work-wire]")) {
      const transform = path.getScreenCTM();
      if (!transform) continue;
      const length = path.getTotalLength();
      const lit = !!path.closest("[data-lit]");
      for (let i = 0; i < length; i += 7) {
        const p = path.getPointAtLength(i).matrixTransform(transform);
        points.push({ x: p.x - origin.x, y: p.y - origin.y, lit });
      }
    }
  }
  let dirty = true;
  const progress = stage.querySelector("[data-work-right]");
  function invalidate() {
    dirty = true;
  }
  const changes = new MutationObserver(invalidate);
  changes.observe(stage.querySelector("[data-work-panes]")!, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["open", "hidden", "data-lit", "d"],
  });
  progress?.addEventListener("scroll", invalidate);
  let last = -100;
  function paintText(ms: number) {
    last = ms;
    if (dirty) {
      capture();
      dirty = false;
    }
    const time = ms / 1000;
    const tick = Math.floor(ms / 95);
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = dark ? "#0a0a0c" : "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = paint;
    ctx.font = font + "px " + mono;
    for (let j = 0, y = (font + 4) * 0.55; y < h; j++, y += font + 4) {
      if (j % 3 === 0 || y < 76) continue;
      const phase = j * 17.03 + time * 0.8;
      const s = (j * 97 + Math.floor(time * (2 + (j % 5)))) % code.length;
      const text = (code + code).slice(s, s + Math.ceil(w / cell));
      ctx.globalAlpha = (0.035 + 0.032 * Math.cos(phase)) * smooth(ms / 950);
      ctx.fillText(text, 0, y);
      const a = Math.max(0, Math.floor(((((time * 0.29 + j * 0.37) % 1.2) - 0.1) * w) / cell));
      ctx.globalAlpha = 0.07 + 0.035 * Math.cos(phase);
      ctx.fillText(text.slice(a, a + 6), a * cell, y);
    }
    ctx.globalAlpha = 0.42;
    ctx.font = "11px " + mono;
    for (const [x, y, ch] of twigs) ctx.fillText(ch, x - 3, y);
    ctx.font = font + "px " + mono;
    for (const { x, y, lit, title, glyphs } of streams) {
      const seed = Math.floor(y * 71 + x * 17) + tick;
      ctx.globalAlpha = lit ? 1 : title ? 0.91 : 0.72;
      for (const { offset, symbol, advance } of glyphs) {
        const gx = x + offset;
        const cycle = (time * 0.42 - (gx / w) * 0.56 - (y / h) * 0.28 + 1) % 1;
        if (cycle > 0.22 && cycle < 0.46) {
          const k =
            Math.abs((seed * 31 + Math.round(offset * 11)) ^ Math.floor(offset * 1.7 + tick)) %
            tokens.length;
          const token =
            tokens.charAt(k) + (advance > cell * 1.5 ? tokens.charAt((k + 5) % tokens.length) : "");
          ctx.fillText(token, gx, y, advance);
        } else ctx.fillText(symbol, gx, y, advance);
      }
      ctx.globalAlpha = 0.68 + 0.28 * Math.cos(x * 0.1 + time * 3);
      if (title) ctx.fillText(">", x - 14, y);
    }
    ctx.font = "10px " + mono;
    for (const { x, y, lit } of points) {
      const v = Math.sin((x + y) / 25 - time * 5);
      ctx.globalAlpha = lit ? 1 : 0.54;
      ctx.fillText(v > 0.65 ? "#" : v > 0.1 ? "+" : ":", x - 3, y);
    }
    ctx.globalAlpha = 1;
  }
  const present = (mask?: HTMLCanvasElement) => {
    output.drawImage(text, 0, 0);
    if (mask) {
      output.globalCompositeOperation = "destination-in";
      output.drawImage(mask, 0, 0, canvas.width, canvas.height);
      output.globalCompositeOperation = "source-over";
    }
  };
  return {
    present,
    draw(u: number, ms: number, mask?: HTMLCanvasElement) {
      // Keep the expensive type rendering independent from the moving light.
      if (dirty || ms - last >= 32 || u === 1) paintText(ms);
      else if (!mask) return;
      present(mask);
    },
    dispose() {
      changes.disconnect();
      progress?.removeEventListener("scroll", invalidate);
    },
  };
}
