export const MINIMAP_MUSIC_MIN_LEVEL = 0.08;
export const MINIMAP_MUSIC_IDLE_LEVEL = 0.333;

/** Each strip samples a different instant of the waveform, without normalizing away the beat. */
export function minimapMusicLevels(samples: Float32Array, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const center = Math.floor(((index + 0.5) / count) * samples.length);
    let amplitude = 0;
    for (let offset = -2; offset <= 2; offset++) {
      amplitude += Math.abs(
        samples[Math.max(0, Math.min(samples.length - 1, center + offset))] ?? 0,
      );
    }
    return MINIMAP_MUSIC_MIN_LEVEL + 1.42 * Math.min(1, amplitude / 5) ** 0.65;
  });
}

/** Fast attack, slower release; independent of display refresh rate. */
export function smoothMinimapMusicLevel(previous: number, target: number, elapsedMs: number) {
  const timeConstant = target > previous ? 45 : 140;
  return (
    previous +
    (target - previous) * (1 - Math.exp(-Math.min(50, Math.max(0, elapsedMs)) / timeConstant))
  );
}
