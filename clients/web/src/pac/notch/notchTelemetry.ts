import type { Live } from "./NotchPresenter";

type Samples = NonNullable<Live["telemetry"]>;

/** Publish the latest route reading immediately, even between system samples.
 * Panel visibility changes the polling rate, never the published data. */
export function notchTelemetry(
  sample: Samples | undefined,
  latencyMs: number | null,
  thumbnail: string | undefined,
): Samples {
  const history = sample?.latencyMs ?? [];
  const preview = sample?.preview ?? thumbnail;
  return {
    cpu: sample?.cpu ?? [],
    memory: sample?.memory ?? [],
    latencyMs:
      latencyMs === null || latencyMs < 0
        ? []
        : history.at(-1) === latencyMs
          ? history
          : [...history.slice(-29), latencyMs],
    ...(preview ? { preview } : {}),
  };
}
