import {
  COMPACT_IDLE_TRICKS,
  IDLE_TRICKS,
  NEAR_TRICKS,
  SHAKE_TRICKS,
  idlePause,
  isShake,
  motionSample,
  pickTrick,
  type Trick,
} from "../portrait/activities.ts";

// Offsets are percentages of the avatar. The paws already reach 5% and 95% of the frame.
type Pose = [x: number, y: number, roll: number, height?: number];
const rest: Pose = [0, 0, 0];
const steps: Record<Trick["kind"], Pose[]> = {
  music: [
    [0, 1, 0],
    [-1, -1, -5],
    [0, 1, -2],
    [1, -1, 5],
    [0, 1, 2],
    [-1, -1, -5],
    [0, 1, -2],
    [1, -1, 5],
  ],
  coffee: [
    [0, -0.7, -2],
    [1, 2, 4, 0.97],
    [1, 2, 4, 0.97],
    [0, -1, -3],
  ],
  patrol: [
    [-1, -1.6, -3],
    [-3, 0, -2],
    [-3, 0, 1],
    [0, -1.8, 3],
    [3, 0, 2],
    [1, -1.5, -1],
  ],
  bounce: [
    [0, 1, 0, 0.94],
    [0, -2.8, 4, 1.01],
    [0, -3, -3],
    [0, 1, 0, 0.96],
    [0, -0.6, 0],
  ],
  daydream: [
    [1.8, -1, 2],
    [0, -2.4, 0],
    [-1.8, -1, -3],
  ],
  peekaboo: [
    [1.2, 2.8, 5, 0.96],
    [1.2, 1.5, 3, 0.97],
    [1.2, 2.8, 5, 0.96],
    [0, -1.5, -1],
  ],
  tilt: [
    [0, 0, 5],
    [0, 0, 5],
  ],
  nod: [[0, 2, 1, 0.97], rest, [0, 1, -1, 0.98]],
  look: [[-2, 0, -3], rest, [2, 0, 3]],
  greet: [
    [0, -2.6, 3],
    [0, 0, 0, 0.97],
    [0, -1.6, -3],
  ],
  scan: [
    [-1, -1, -4],
    [1, -1, 4],
    [0, 1, 0],
  ],
  // Translate facial reactions into a circular lean and two quick beats of the body.
  eyeroll: [
    [-1, 1, -4],
    [0, -2, 0],
    [1, 1, 4],
  ],
  doubleBlink: [
    [0, 0, 0, 0.95],
    [0, -1, 0],
    [0, 0, 0, 0.96],
  ],
  dizzy: [
    [-1, -1, -6],
    [1, 1, 6],
    [-1, -1, -5],
    [1, 1, 4],
    [0, 0, -2],
  ],
  headbang: [
    [0, 1, 2, 0.94],
    [0, -2, -4],
    [0, 1, -2, 0.94],
    [0, -2, 4],
    [0, 1, 1, 0.97],
  ],
  chase: [
    [-2, 0, -2],
    [2, 0, 2],
    [-2, 0, -2],
    [2, 0, 2],
    [0, -1, 0],
  ],
};

export function playGestures(
  host: HTMLElement,
  actor: HTMLElement,
  size: number,
  interactive: boolean,
  idleTricks: boolean,
  rate: number,
) {
  const compact = size < 44;
  const idle = compact ? COMPACT_IDLE_TRICKS : IDLE_TRICKS;
  const amplitude = size < 72 ? 0.78 : 1;
  const events = new AbortController();
  const { signal } = events;
  let timer: number | undefined;
  let animation: Animation | undefined;
  let hovering = false;
  let lastIdle = "";
  let lastNear = "";
  let lastShake = "";
  let shakeUntil = 0;
  const samples: { x: number; y: number; t: number }[] = [];

  function schedule(seconds: number) {
    window.clearTimeout(timer);
    timer = undefined;
    if (!hovering && !idleTricks) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      const trick = hovering ? pickTrick(NEAR_TRICKS, lastNear) : pickTrick(idle, lastIdle);
      if (hovering) lastNear = trick.kind;
      else lastIdle = trick.kind;
      play(trick);
    }, seconds * 1000);
  }

  function play({ kind, dur }: Trick) {
    const direction = motionSample() < 0.5 ? -amplitude : amplitude;
    const frames = [rest, ...steps[kind], rest].map(([x, y, roll, height = 1]) => ({
      transform: `translate(${x * direction}%, ${y * amplitude}%) rotate(${roll * direction}deg) scaleY(${height})`,
      easing: "ease-in-out",
    }));
    animation?.cancel();
    actor.dataset.action = kind;
    actor.style.setProperty("--gesture-duration", dur / rate + "s");
    animation = actor.animate(frames, (dur * 1000) / rate);
    animation.onfinish = (event) => {
      if (signal.aborted || event.target !== animation) return;
      delete actor.dataset.action;
      if (timer === undefined) schedule(idlePause(compact));
    };
  }

  schedule(2 + motionSample() * 3.2);
  if (interactive) {
    host.addEventListener(
      "pointerenter",
      (event) => {
        if (event.pointerType === "touch") return;
        hovering = true;
        schedule(0.35);
      },
      { signal },
    );
    host.addEventListener(
      "pointerleave",
      () => {
        hovering = false;
        samples.length = 0;
        schedule(idlePause(compact));
      },
      { signal },
    );
    host.addEventListener(
      "pointermove",
      (event) => {
        const t = event.timeStamp;
        if (!hovering || t < shakeUntil) return;
        const scale = 190 / size;
        samples.push({ x: event.clientX * scale, y: event.clientY * scale, t });
        while (samples[0] && t - samples[0].t > 650) samples.shift();
        if (!isShake(samples)) return;
        samples.length = 0;
        window.clearTimeout(timer);
        timer = undefined;
        const trick = pickTrick(SHAKE_TRICKS, lastShake);
        lastShake = trick.kind;
        shakeUntil = t + (trick.dur / rate + 2.2) * 1000;
        play(trick);
      },
      { signal },
    );
  }
  return () => {
    window.clearTimeout(timer);
    events.abort();
    animation?.cancel();
    delete actor.dataset.action;
    actor.style.removeProperty("--gesture-duration");
  };
}
