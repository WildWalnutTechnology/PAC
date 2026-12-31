import * as Schema from "effect/Schema";

/** Send changed, immutable snapshots without serializing a second copy of inline images. */
export function makeSnapshotPublisher<A>(
  schema: Schema.Schema<A>,
  send: (value: A) => Promise<void>,
) {
  const same = Schema.toEquivalence(schema);
  let last: { value: A } | undefined;
  return (value: A) => {
    if (last && same(last.value, value)) return;
    const current = { value };
    last = current;
    void send(value).catch(() => {
      // Allow a retry unless a newer send has superseded this attempt.
      if (last === current) last = undefined;
    });
  };
}
