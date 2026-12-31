import type { SupervisorPlan } from "@t3tools/pac-contracts";
import { createWorkGlow, retreatMs } from "./workGlow";
import { createWorkSweep } from "./WorkSweep";

export type LeadActivity = "rest" | "desk" | "think" | "approve" | "back" | "done" | "failed";
export interface LeadSnapshot {
  id: string;
  activity: LeadActivity;
  plan: SupervisorPlan | undefined;
}

export function leadTransition(before: LeadSnapshot | undefined, next: LeadSnapshot) {
  if (!before || before.id !== next.id) return;
  const { plan, activity } = next;
  const returning: string[] = [];
  const sending: string[] = [];
  if (plan && before.plan?.id === plan.id) {
    for (const task of plan.tasks) {
      const last = before.plan.tasks.find((t) => t.id === task.id)?.state;
      if (!last || last === task.state) continue;
      const target = task.botId
        ? "bot:" + task.botId
        : task.sessionId
          ? "session:" + task.sessionId
          : null;
      if (!target) continue;
      if (task.state === "running" && last !== "waiting") sending.push(target);
      if (task.state === "completed") returning.push(target);
    }
  }
  if (returning.length || sending.length || before.activity !== activity)
    return { returning, sending, serial: plan?.mode === "serial", activity };
}

interface Target {
  row: HTMLElement;
  x: number;
  y: number;
}
interface Step {
  duration: number;
  coding?: boolean;
  paint?: ((u: number, elapsed: number, mask?: HTMLCanvasElement) => void) | undefined;
}

const limit = (t: number) => Math.max(0, Math.min(1, t));
const ease = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const arch = (t: number) => Math.sin(t * Math.PI);

function visibleSessions(pane: HTMLElement, origin: DOMRect, targets: readonly string[]) {
  const area = pane.getBoundingClientRect();
  const rows: Target[] = [];
  for (const row of pane.querySelectorAll<HTMLElement>("[data-dispatch-target]")) {
    if (!targets.includes(row.dataset.dispatchTarget!)) continue;
    const icon = row.querySelector("[data-work-avatar]")?.getBoundingClientRect();
    if (!icon?.width) continue;
    const y = icon.top + icon.height / 2;
    if (y < area.top + 12 || y > area.bottom - 12) continue;
    rows.push({ row, x: icon.left + icon.width / 2 - origin.left, y: y - origin.top });
  }
  return rows;
}

// All coordinates are relative to the top of the tree trunk. The canvas is
// transparent and never intercepts a click or writes to the underlying sessions.
export function animateLead(
  host: HTMLElement,
  event: NonNullable<ReturnType<typeof leadTransition>>,
) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const mode = event.activity;
  const stage = host.closest<HTMLElement>("[data-work-stage]")!;
  const pane = stage.querySelector<HTMLElement>('[data-work-pane="people"]')!;
  const actor = host.querySelector<HTMLElement>("[data-lead-actor]")!;
  const field = host.querySelector<HTMLCanvasElement>("[data-work-sweep]")!;
  const route = host.querySelector<HTMLCanvasElement>("[data-lead-route]")!;
  const origin = host.querySelector("[data-lead-origin]")!.getBoundingClientRect();
  const style = getComputedStyle(host);
  const x = Number.parseFloat(style.getPropertyValue("--lead-x"));
  const left = pane.getBoundingClientRect().left - origin.left;
  const size = Number.parseFloat(style.getPropertyValue("--lead-size"));
  const signal = style.getPropertyValue("--work-accent").trim();
  const touched = new Set<Target>();
  const box = route.getBoundingClientRect();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  route.width = Math.ceil(box.width * scale);
  route.height = Math.ceil(box.height * scale);
  const context = route.getContext("2d");
  if (!context) return;
  const glow = createWorkGlow(host, x, size * 0.555);
  const running =
    mode === "desk" || mode === "think" || event.returning.length > 0 || event.sending.length > 0;
  const ctx = context;
  ctx.scale(scale, scale);
  ctx.translate(0, origin.top - box.top);
  ctx.lineCap = "round";

  function position(cx: number, cy: number, zoom = 1, turn = 0, squash = 1) {
    const f = (size / 48) * zoom;
    // Keep the enlarged portrait inside the frame through jumps and landings.
    const radius = (size * zoom) / 2;
    const safeX = Math.max(cx, radius / squash + 2);
    const safeY = Math.max(cy, box.top - origin.top + radius * squash + 2);
    actor.style.transform = `translate3d(${safeX}px,${safeY}px,0) rotate(${turn}deg) scale(${f / squash},${f * squash})`;
  }

  function line(path: string, color: string, width = 1, alpha = 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.stroke(new Path2D(path));
  }

  function clearRoute() {
    ctx.clearRect(0, box.top - origin.top, box.width, box.height);
  }

  function home(depth = 4, angle = 0, squash = 1, lift = 0) {
    clearRoute();
    position(x, depth - size * 0.445 * squash - lift, 1, angle, squash);
  }

  function pulse(cx: number, cy: number, r: number, alpha: number) {
    ctx.fillStyle = signal;
    for (const glow of [true, false]) {
      ctx.beginPath();
      ctx.globalAlpha = alpha * (glow ? 0.14 : 1);
      ctx.arc(cx, cy, r * (glow ? 2.2 : 1), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function receive(item: Target, back = false) {
    touched.add(item);
    item.row.dataset.receiving = back ? "done" : "working";
  }

  let present: ((mask: HTMLCanvasElement) => void) | undefined;
  function clearField() {
    field.hidden = true;
    field.width = field.height = 1;
    present = undefined;
  }
  clearField();
  function* coding(duration: number): Generator<Step> {
    home();
    const sweep = createWorkSweep(field);
    present = sweep?.present;
    try {
      yield { duration, coding: true, paint: sweep?.draw };
    } finally {
      sweep?.dispose();
    }
    clearField();
  }

  function* deliver(rows: Target[]): Generator<Step> {
    yield {
      duration: 360,
      paint(u) {
        const dip = arch(u);
        home(4 + 4 * dip, -8 * dip, 1 - 0.15 * dip);
      },
    };
    const edge = x - 10;
    const restingY = 4 - size * 0.445;
    yield {
      duration: 510,
      paint(u) {
        const k = ease(u);
        clearRoute();
        position(
          lerp(x, edge, k) - Math.min(x - left - 17, 23) * arch(u),
          lerp(restingY, 24, k) - 8 * arch(u),
          1 - 0.3 * ease(limit(u * 3)),
          -360 * k,
        );
      },
    };
    let y = 24;
    function rail(end: number) {
      clearRoute();
      line(`M${x} 1V${end}`, signal, 1.4, 0.56);
    }
    for (const item of rows) {
      yield {
        duration: Math.min(620, 280 + (item.y - y) * 1.2),
        paint(u) {
          const h = lerp(y, item.y, ease(u));
          rail(h);
          position(edge, h, 0.7, 10 * arch(u), 1 + 0.1 * arch(u));
        },
      };
      y = item.y;
      yield {
        duration: 535,
        paint(u, ms) {
          rail(y);
          const cx = lerp(x, item.x, ease(limit(u / 0.63)));
          position(edge + 3 * arch(u), y, 0.7, -9 * arch(u), 1 - 0.09 * arch(u));
          line(`M${x} ${y} H${cx}`, signal, 1, 0.46);
          pulse(cx, y, 3.5, 1 - limit((u - 0.64) / 0.36));
          if (ms >= 330 && !touched.has(item)) receive(item);
        },
      };
    }
    rail(y);
    yield {
      duration: 235,
      paint: (u) => position(edge, y + 5 * arch(u), 0.7, 0, 1 - 0.21 * arch(u)),
    };
    yield {
      duration: 710,
      paint(u) {
        const k = 1 - (1 - u) ** 2;
        const cy = lerp(y, restingY, k) - 12 * arch(u);
        rail(Math.max(0, cy));
        position(lerp(edge, x, k), cy, 0.7 + 0.3 * k, 13 * arch(u), 1 + 0.1 * arch(u));
      },
    };
    yield {
      duration: 620,
      paint(u) {
        const ring = Math.sin(u * 14) * Math.exp(-4.5 * u);
        home(4 + 10 * ring, 0, 1 - 0.25 * ring);
      },
    };
  }

  function signals(items: Target[], back: boolean): Step {
    const sent = new Set<Target>();
    return {
      duration: 1490,
      paint(u) {
        home(4 + arch(u) * 2, 0, 1 - 0.05 * arch(u));
        for (const [j, item] of items.entries()) {
          const k = limit((u - (j * 0.25) / Math.max(1, items.length - 1)) / 0.71);
          if (k <= 0) continue;
          const d = (back ? 1 - ease(k) : ease(k)) * (item.y + item.x - x);
          const cy = Math.min(d, item.y);
          const cx = x + Math.max(0, d - item.y);
          if (!sent.has(item) && (back || k > 0.96)) {
            sent.add(item);
            receive(item, back);
          }
          const path = back ? `M${item.x} ${item.y}H${cx}V${cy}` : `M${x} 0V${cy}H${cx}`;
          line(path, signal, 1.3, 0.42 * (1 - k));
          pulse(cx, cy, 3.2, limit((1 - k) * 8));
        }
      },
    };
  }

  let routing = false;
  function* perform(): Generator<Step> {
    const results = visibleSessions(pane, origin, event.returning);
    if (results.length) {
      routing = true;
      yield signals(results, true);
    }
    const outgoing = visibleSessions(pane, origin, event.sending);
    if (outgoing.length) {
      routing = true;
      if (event.serial) yield* deliver(outgoing);
      else yield signals(outgoing, false);
    }
    routing = false;
    if (outgoing.length || (results.length && mode !== "done")) return;
    if (mode === "desk") yield* coding(3600);
    if (mode === "rest") {
      yield {
        duration: 2200,
        paint(u) {
          const swing = Math.sin(u * Math.PI * 5) * arch(u);
          home(4 + Math.abs(swing) * 1.7, 8 * swing);
        },
      };
      home();
    }
    if (mode === "think") {
      yield {
        duration: 1350,
        paint(u, ms) {
          const amount = Math.min(1, arch(u) * 3);
          home(4, -9 * amount, 1, 2 * amount);
          for (let j = 0; j < 3; j++) {
            pulse(
              x + size * 0.41 + j * 8,
              -size * 0.73 - arch(u) * 4,
              1.7,
              amount * (0.6 + 0.35 * Math.sin(ms / 160 - j * 1.6)),
            );
          }
        },
      };
    }
    if (mode === "approve") {
      yield {
        duration: 1800,
        paint: (u, ms) =>
          home(4, 5 * Math.sin(ms / 460) * arch(u), 1, (3 + Math.sin(ms / 280) * 2) * arch(u)),
      };
    }
    if (mode === "back" || mode === "failed") {
      yield { duration: 940, paint: (u) => home(4, Math.sin(u * 15) * 11 * (1 - u)) };
    }
    if (mode === "done") {
      yield {
        duration: 1580,
        paint(u) {
          const nod = Math.sin(Math.min(1, u * 2.5) * Math.PI * 2);
          home(4 + nod * 2, 0, 1 - 0.13 * nod, Math.max(0, -nod) * 6);
        },
      };
    }
  }

  const steps = perform();
  let step = steps.next();
  const anchor = pane.scrollTop;
  let last = performance.now();
  let elapsed = 0;
  function tick(now: number) {
    // A phone can hide the target list without resizing the stage. Drop only
    // routes tied to its old coordinates, keeping the normal work sweep alive.
    if (step.done || (routing && pane.hidden)) {
      stop();
      return;
    }
    const dt = Math.min(50, Math.max(0, now - last));
    elapsed += dt;
    last = now;
    const u = limit(elapsed / step.value.duration);
    const coding = !!step.value.coding;
    const returning = coding && step.value.duration - elapsed <= retreatMs;
    const mask = glow?.draw(dt, running && !returning, coding);
    step.value.paint?.(u, elapsed, mask);
    if (u === 1) {
      step = steps.next();
      elapsed = 0;
    }
    frame = requestAnimationFrame(tick);
  }
  let frame = requestAnimationFrame(tick);
  function scroll(event: Event) {
    if (event.target === pane && Math.abs(pane.scrollTop - anchor) > 1) stop();
  }
  stage.addEventListener("scroll", scroll, true);
  let stopped = false;
  host.dataset.moving = "";
  function stop() {
    if (stopped) return;
    stopped = true;
    delete host.dataset.moving;
    cancelAnimationFrame(frame);
    steps.return(undefined);
    if (glow && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      glow.release(present, clearField);
    else {
      clearField();
      host.querySelector<HTMLCanvasElement>("[data-work-halo]")!.width = 1;
    }
    stage.removeEventListener("scroll", scroll, true);
    for (const { row } of touched) delete row.dataset.receiving;
    route.width = route.height = 1;
    actor.style.removeProperty("transform");
  }
  return stop;
}
