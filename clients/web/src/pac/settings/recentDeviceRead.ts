export const DEVICE_RECHECK_MS = 20_000;

/** One bounded read per connection or desktop bridge, shared across short page visits. */
export function recentDeviceRead<Key extends object, Value>(
  load: (key: Key) => Promise<Value>,
  maxAgeMs: number,
) {
  const entries = new WeakMap<Key, { promise: Promise<Value>; at: number; value?: Value }>();
  return {
    peek: (key: Key) => entries.get(key)?.value,
    invalidate: (key: Key) => entries.delete(key),
    read(key: Key) {
      const previous = entries.get(key);
      if (previous && performance.now() - previous.at < maxAgeMs) return previous.promise;
      const promise = load(key);
      entries.set(key, { promise, at: performance.now() });
      void promise.then(
        (value) => {
          if (entries.get(key)?.promise !== promise) return;
          if (value == null) entries.delete(key);
          else entries.set(key, { promise, at: performance.now(), value });
        },
        () => {
          if (entries.get(key)?.promise === promise) entries.delete(key);
        },
      );
      return promise;
    },
  };
}
