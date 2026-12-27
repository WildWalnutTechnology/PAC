export const IDLE_TRICKS = [
  { kind: "music", dur: 4.6 },
  { kind: "coffee", dur: 4.0 },
  { kind: "patrol", dur: 3.8 },
  { kind: "bounce", dur: 2.6 },
  { kind: "daydream", dur: 4.2 },
  { kind: "peekaboo", dur: 3.4 },
] as const;
export const COMPACT_IDLE_TRICKS = [
  { kind: "tilt", dur: 2.0 },
  { kind: "nod", dur: 1.2 },
  { kind: "look", dur: 2.1 },
] as const;
export const NEAR_TRICKS = [
  { kind: "greet", dur: 1.3 },
  { kind: "scan", dur: 1.5 },
  { kind: "eyeroll", dur: 1.25 },
  { kind: "doubleBlink", dur: 0.9 },
] as const;
export const SHAKE_TRICKS = [
  { kind: "dizzy", dur: 2.1 },
  { kind: "headbang", dur: 2.0 },
  { kind: "chase", dur: 1.85 },
] as const;

export type Trick = (
  | typeof IDLE_TRICKS
  | typeof COMPACT_IDLE_TRICKS
  | typeof NEAR_TRICKS
  | typeof SHAKE_TRICKS
)[number];

export function motionSample() {
  // oxlint-disable-next-line effecttsgo/global-random -- Cosmetic timing in both renderers runs outside the Effect runtime.
  return Math.random();
}

export function pickTrick(list: readonly Trick[], previous: string) {
  const pool = list.filter((trick) => trick.kind !== previous);
  return pool[Math.floor(motionSample() * pool.length)] ?? list[0]!;
}

export function idlePause(compact: boolean) {
  return compact ? 4.5 + motionSample() * 5 : 2.8 + motionSample() * 3.6;
}

// Pointer distances are measured in the portrait's 190-unit viewBox.
export function isShake(samples: readonly { x: number; y: number }[]) {
  if (samples.length < 6) return false;
  let travel = 0,
    flipsX = 0,
    flipsY = 0,
    lastDx = 0,
    lastDy = 0;
  for (let i = 1; i < samples.length; i++) {
    const dx = samples[i]!.x - samples[i - 1]!.x;
    const dy = samples[i]!.y - samples[i - 1]!.y;
    travel += Math.hypot(dx, dy);
    if (Math.abs(dx) > 5) {
      if (lastDx !== 0 && Math.sign(dx) !== Math.sign(lastDx)) flipsX++;
      lastDx = dx;
    }
    if (Math.abs(dy) > 5) {
      if (lastDy !== 0 && Math.sign(dy) !== Math.sign(lastDy)) flipsY++;
      lastDy = dy;
    }
  }
  return travel > 95 && Math.max(flipsX, flipsY) >= 3;
}
