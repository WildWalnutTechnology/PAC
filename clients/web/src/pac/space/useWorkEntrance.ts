import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "~/lib/observeResize";


// Own the first visit at the project level. A refresh can change the
// selected period, the work map and even the entire stage without replaying it.
export function useWorkEntrance(pending: boolean, playOnEntry: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const preload = useRef<HTMLDivElement>(null);
  const started = useRef(0);
  const [phase, setPhase] = useState<"waiting" | "fading" | "ready">(pending ? "waiting" : "ready");
  const waiting = phase === "waiting" && pending;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand the mounted sheet to the browser's animation timeline once per project.
  useLayoutEffect(() => {
    if (waiting) {
      started.current = performance.now();
      return;
    }
    const host = root.current;
    if (!host) return;
    const logo = preload.current;
    const sheet = host.querySelector<HTMLElement>("[data-work-sheet]");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const fast = !logo || performance.now() - started.current < 300;
    const stop =
      sheet && playOnEntry && !reduced.matches && sheet.querySelector("[data-clock-track]")
        ? playEntrance(sheet, (sheet), fast ? 0.46 : 1, reduced)
        : undefined;
    if (!logo) return stop;
    setPhase("fading");
    const fade = logo.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: reduced.matches ? 0 : fast ? 110 : 200,
      fill: "forwards",
    });
    fade.onfinish = () => setPhase("ready");
    return () => {
      fade.cancel();
      stop?.();
    };
  }, [waiting, playOnEntry]);
  return { root, waiting, preload: phase === "ready" ? null : preload };
}

function playEntrance(
  sheet: HTMLElement,
  surface: HTMLElement,
  scale: number,
  reduced: MediaQueryList,
) {
  // On the phone the supervisor dock sits outside the sheet. Keep it on the
  // same timeline and let input anywhere in the project finish the reveal.
  const dock = surface.querySelector("[data-space-supervisor-dock]");
  const animations: Animation[] = [];
  const controller = new AbortController();
  const { signal } = controller;
  const canvas = document.createElement("canvas");
  canvas.ariaHidden = "true";
  canvas.className = "pointer-events-none absolute inset-0 z-10 size-full";
  const context = canvas.getContext("2d");
  if (!context) return;
  const ink = context;
  let frame = 0;
  function finish() {
    if (signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    canvas.remove();
    for (const animation of animations) animation.cancel();
    animations.length = 0;
    canvas.width = canvas.height = 0;
  }
  for (const event of ["pointerdown", "keydown", "wheel", "focusin", "scroll"]) {
    surface.addEventListener(event, finish, { capture: true, passive: true, signal });
  }
  document.addEventListener("visibilitychange", finish, { signal });
  reduced.addEventListener("change", finish, { signal });

  // Wait for the ruler to measure its pitch and the supervisor pane to dock.
  const cover = surface.animate([{ opacity: 0 }, { opacity: 0 }], { fill: "both" });
  animations.push(cover);
  frame = requestAnimationFrame((start) => {
    const area = sheet.getBoundingClientRect();
    const track = sheet.querySelector<HTMLElement>("[data-clock-track]");
    const actor = sheet.querySelector<HTMLElement>("[data-lead-actor]");
    const panes = sheet.querySelector<HTMLElement>("[data-work-panes]");
    if (!track || !actor || !panes || !area.width || !area.height) return finish();
    const bounds = track.getBoundingClientRect();
    const lead = actor.getBoundingClientRect();
    const pane = panes.getBoundingClientRect();
    // The header can settle after a cached tree mounts. Its height changes
    // the panes, but the canvas still fits the same sheet.
    const unwatch = observeResize(sheet, () => {
      const current = sheet.getBoundingClientRect();
      if (current.width !== area.width || current.height !== area.height) finish();
    });
    signal.addEventListener("abort", unwatch);
    const color = getComputedStyle(track).getPropertyValue("--shine");
    const ratio = Math.min(2, window.devicePixelRatio);
    canvas.width = Math.ceil(area.width * ratio);
    canvas.height = Math.ceil(area.height * ratio);
    ink.scale(ratio, ratio);
    ink.translate(-area.left, -area.top);
    ink.fillStyle = color;
    ink.textAlign = "center";
    ink.textBaseline = "middle";
    const draws: Array<(time: number) => void> = [];
    const seen = new WeakSet<Element>();
    // Measure all visible text and branches before starting any animations. A style
    // write between rows forces another layout on the next getBoundingClientRect.
    const pending: Array<() => void> = [];
    function animate(el: Element, delay: number, duration: number, frames: Keyframe[]) {
      pending.push(() => {
        const animation = el.animate(frames, {
          delay: delay * scale,
          duration: duration * scale,
          fill: "backwards",
          easing: "linear",
        });
        animation.startTime = start;
        animations.push(animation);
      });
    }
    function playMeasured() {
      for (const play of pending) play();
      pending.length = 0;
    }
    function fade(el: Element, delay: number, duration = 310) {
      animate(el, delay, duration, [{ opacity: 0, offset: 0 }, {}]);
    }
    function reveal(selector: string, delay: number) {
      for (const el of sheet.querySelectorAll(selector)) fade(el, delay);
    }
    function glyph(text: string, x: number, y: number, alpha: number, size = 13) {
      if (alpha <= 0) return;
      ink.globalAlpha = Math.min(1, alpha);
      ink.font = size + "px Menlo, monospace";
      ink.fillText(text, x, y);
    }

    // Reveal the browser's real, selectable text. A short band of ASCII covers
    // the leading edge only; never scramble accessible labels or file names.
    function decode(el: Element, delay: number) {
      const text = el.firstChild;
      if (!(text instanceof Text) || !text.length) return;
      const box = el.getBoundingClientRect();
      if (!box.width || box.top >= area.bottom) return;
      const clip =
        el.closest("[data-work-summary], [data-work-pane]")?.getBoundingClientRect() ?? area;
      if (box.top >= clip.bottom || box.left >= clip.right) return;
      const range = new Range();
      range.selectNodeContents(text);
      const lines = Array.from(range.getClientRects()).filter((r) => r.width && r.top < box.bottom);
      if (!lines.length || lines.length > 5) return;
      const duration = 380 + 65 * lines.length;
      const frames: Keyframe[] = [];
      for (const [i, line] of lines.entries()) {
        const top = Math.max(0, line.top - box.top - 1);
        const bottom = line.bottom - box.top + 1;
        const right = Math.min(line.right, box.right);
        for (const x of [line.left, right]) {
          frames.push({
            clipPath: `polygon(-1px -1px,101% -1px,101% ${top}px,${x - box.left}px ${top}px,${x - box.left}px ${bottom}px,-1px ${bottom}px)`,
            offset: (i + Number(x === right)) / lines.length,
          });
        }
      }
      animate(el, delay, duration, frames);
      const seed = Math.round(box.top + box.left);
      const alphabet = "01247XF#%:+=*/<>!?[]{}";
      draws.push((time) => {
        const t = (time - delay) / duration;
        if (t < -0.14 || t >= 1 || !el.isConnected) return;
        const index = Math.max(0, Math.floor(t * lines.length));
        const line = lines[index]!;
        const end = Math.min(box.right, line.right, clip.right);
        const x = line.left + (end - line.left) * Math.max(0, t * lines.length - index);
        const y = line.top + line.height / 2;
        if (y + 6 > clip.bottom || y - 6 < clip.top) return;
        for (let j = 0; j < 10 && x + 8 * j + 7 < end; j++) {
          glyph(
            alphabet[(seed + j * 7 + Math.floor(time / 60)) % alphabet.length]!,
            x + 8 * j + 4,
            y,
            Math.min(1, (t + 0.14) * 8) * (1 - j / 10) * 0.76,
          );
        }
      });
    }

    fade(sheet, 0, 250);
    reveal("[data-clock-return]", 90);
    reveal("[data-work-stage]", 170);
    reveal("[data-work-lead], [data-work-navigation]", 350);
    if (dock) fade(dock, 350);
    reveal("[data-clock-reading]", 910);
    const sources = new Map<string, number>();
    const stops = Array.from(track.querySelectorAll<HTMLElement>("[data-clock-stop]"));
    const active = stops.filter(
      (stop) =>
        !stop.hasAttribute("data-empty") &&
        stop.getBoundingClientRect().left + stop.offsetWidth / 2 >= bounds.left,
    );
    for (const stop of stops) {
      const i = active.indexOf(stop);
      const hit = i < 0 ? 950 : 145 + i * Math.min(330, 865 / Math.max(1, active.length - 1));
      fade(stop, hit - 70);
      if (i < 0) continue;
      const id = stop.dataset.clockSession;
      if (id && !sources.has(id)) sources.set(id, hit + 475);
      const box = stop.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const trunk = lead.left + lead.width / 2;
      const bend = bounds.bottom - 3;
      const width = Math.abs(x - trunk);
      const length = width + lead.top - bend;
      draws.push((time) => {
        const age = time - hit;
        if (age < -120 || age > 530) return;
        glyph("│", x, box.top + box.height / 2, 1 - Math.abs(age) / 150, 18);
        const head = (length * age) / 450;
        for (let d = 0; d <= Math.min(head, length); d += 9) {
          const horizontal = d < width;
          glyph(
            d % 36 ? "·" : horizontal ? "┄" : "┊",
            horizontal ? x + Math.sign(trunk - x) * d : trunk,
            bend + Math.max(0, d - width),
            Math.min(1, (530 - age) / 100) * (1 - (head - d) / 140),
          );
        }
      });
    }
    function files(group: Element, delay: number) {
      let i = 0;
      for (const name of group.querySelectorAll(
        "[data-work-file] span, [data-work-filelist] > div > span.truncate",
      )) {
        if (i >= 8) break;
        decode(name, delay + Math.min(145, i++ * 50));
      }
    }
    const branches = () => {
      let index = 0;
      for (const row of panes.querySelectorAll<HTMLElement>(
        "[data-work-left] [data-work-source]",
      )) {
        const order = index++;
        if (seen.has(row)) continue;
        const box = row.getBoundingClientRect();
        if (box.top >= pane.bottom) break;
        seen.add(row);
        const id = row.dataset.workSource!;
        const item = row.closest("li");
        const parent = item?.parentElement
          ?.closest("li")
          ?.querySelector<HTMLElement>("[data-work-row]");
        const after = sources.get(parent?.dataset.workSource ?? "") ?? 0;
        const delay = Math.min(1510, Math.max(after + 85, sources.get(id) ?? 435 + order * 98));
        sources.set(id, delay);
        // Grow the spine in layout order even when the newest session is at the top.
        if (item && row.hasAttribute("data-work-row"))
          fade(item, Math.min(delay - 140, 295 + order * 40), 210);
        fade(row, delay - 80);
        const label = row.querySelector("[data-glyph]");
        if (label) decode(label, delay);
        if (!item || !row.hasAttribute("data-work-row")) continue;
        const x = item.getBoundingClientRect().left + 8;
        const y = box.top + box.height / 2;
        const fork = item.nextElementSibling ? "├" : "└";
        draws.push((time) => {
          const alpha = 1 - Math.abs(time - delay + 45) / 175;
          glyph("│", x, y - 12, alpha);
          glyph(fork, x, y, alpha);
          glyph("─", x + 8, y, alpha);
        });
      }
      for (const target of panes.querySelectorAll<HTMLElement>("[data-work-owners]")) {
        if (seen.has(target)) continue;
        if (target.getBoundingClientRect().top >= pane.bottom) break;
        seen.add(target);
        const owners = JSON.parse(target.dataset.workOwners!) as string[];
        const delay = Math.min(1550, ...owners.map((id) => sources.get(id) ?? 1050)) + 300;
        const destination = target.closest("[data-project-destination]");
        const group = destination ?? target.closest("[data-work-topic]");
        if (!group || seen.has(group)) continue;
        seen.add(group);
        fade(group, delay - (destination ? 0 : 80));
        const label = target.querySelector(":scope > strong, :scope > span");
        if (label) decode(label, delay + 45);
        if (destination) files(destination, delay + 100);
      }
      for (const route of panes.querySelectorAll<SVGGElement>("[data-work-route]")) {
        const delay = (sources.get(route.dataset.workRoute!) ?? 1050) + 75;
        for (const ribbon of route.querySelectorAll("[data-ribbon]")) {
          if (seen.has(ribbon)) continue;
          seen.add(ribbon);
          animate(ribbon, delay, 670, [
            { opacity: 0, clipPath: "inset(0 100% 0 0) fill-box" },
            { opacity: 0.9, clipPath: "inset(0) fill-box", offset: 0.55 },
            {},
          ]);
        }
      }
    };
    branches();
    // Ribbons are measured on the next frame. A persisted map can also
    // replace the local groups. Join the same clock instead of starting over.
    const changes = new MutationObserver(() => {
      branches();
      playMeasured();
    });
    changes.observe(panes, { childList: true, subtree: true });
    signal.addEventListener("abort", () => changes.disconnect());
    reveal("[data-work-summary]", 1160);
    const heading = sheet.querySelector("[data-work-heading]");
    if (heading) decode(heading, 1220);
    reveal("[data-work-details]", 1480);
    const summary = sheet.querySelector("[data-work-summary]");
    if (summary) files(summary, 1650);
    // A server recap can wrap onto another line while the tree is drawing.
    // Keep the measured branches anchored until the overlay comes off.
    const card = dock && sheet.querySelector<HTMLElement>("[data-work-card]");
    if (card) {
      const height = card.getBoundingClientRect().height;
      card.style.height = height + "px";
      signal.addEventListener("abort", () => {
        card.style.removeProperty("height");
        if (!card.isConnected || reduced.matches || document.hidden) return;
        const next = card.getBoundingClientRect().height;
        if (Math.abs(next - height) > 0.5) {
          card.animate(
            { height: [height + "px", next + "px"] },
            { duration: 180, easing: "ease-out" },
          );
        }
      });
    }
    sheet.append(canvas);
    cover.cancel();
    playMeasured();
    function paint(now: number) {
      const time = (now - start) / scale;
      if (time >= 2550 || !sheet.isConnected) return finish();
      ink.clearRect(area.x, area.y, area.width, area.height);
      for (const draw of draws) draw(time);
      frame = requestAnimationFrame(paint);
    }
    paint(start);
  });
  return finish;
}
