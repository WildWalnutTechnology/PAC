/** Automatic snapshots run at 03:00 on this device's clock. */
export const SNAPSHOT_LOCAL_MINUTE = 3 * 60;

/** A local minute of the day as the control plane's UTC minute (`getTimezoneOffset()` is UTC − local). */
export const localMinuteToUtc = (localMinute: number, timezoneOffset: number): number =>
  (((localMinute + timezoneOffset) % 1440) + 1440) % 1440;
