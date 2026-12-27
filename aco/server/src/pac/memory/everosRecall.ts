import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import type { MemoryProfile } from "@t3tools/pac-contracts";
import {
  DEFAULT_EPISODE_FLOOR,
  memoryItem,
  personFirst,
  singleLine,
} from "@t3tools/pac-aco-runtime/memory/nativeMemory.ts";
import { pacEverOS } from "@t3tools/pac-aco-runtime/memory/policy.ts";
import { declinesMemory, looksSecret } from "@t3tools/pac-aco-runtime/memory/privacy.ts";

export const episodeFloor = Config.Number("PAC_MEMORY_EPISODE_FLOOR").pipe(
  Config.withDefault(DEFAULT_EPISODE_FLOOR),
  Effect.orDie,
  Effect.map((n) => Math.min(1, Math.max(0, n))),
);

export interface RecalledEpisode {
  readonly uri: string;
  readonly text: string;
  readonly score: number;
}

export function profileBlock(
  profiles: ReadonlyArray<{ peer: string; profile: MemoryProfile | null }>,
) {
  const seen = new Set<string>();
  const rows = profiles
    .flatMap(({ peer, profile }) => {
      if (!profile) return [];
      const scope = peer === "personal" ? "personal" : "project";
      const summary = singleLine(profile.summary);
      return [
        ...profile.explicit_info.map((item) => ({ ...item, scope, kind: "explicit" })),
        ...profile.implicit_traits.map((item) => ({ ...item, scope, kind: "inferred" })),
        ...(summary && summary !== "(no summary)" && !profile.summary_from_facts
          ? [{ description: summary, observed_at: profile.timestamp, scope, kind: "summary" }]
          : []),
      ];
    })
    // Keep explicit corrections ahead of summaries and inferences, even after
    // truncation. A project-specific instruction wins over a general default.
    .toSorted(
      (a, b) =>
        Number(a.kind !== "explicit") - Number(b.kind !== "explicit") ||
        Number(a.scope === "personal") - Number(b.scope === "personal") ||
        (b.observed_at ?? 0) - (a.observed_at ?? 0),
    );
  const lines: string[] = [];
  for (const item of rows) {
    const text = singleLine(item.description);
    if (!text || seen.has(text) || looksSecret(text)) continue;
    seen.add(text);
    const label = item.kind === "explicit" ? item.scope : item.scope + ", " + item.kind;
    lines.push("- [" + label + "] " + text.slice(0, 400));
    if (lines.length === 12) break;
  }
  return lines.length
    ? "User preferences from earlier conversations. Use project preferences over personal defaults. Later corrections supersede older history. Inferences may be wrong.\n" +
        lines.join("\n")
    : "";
}

export const recallFromEverOS = Effect.fn("EverOSRecall.recall")(function* (input: {
  readonly peers: readonly string[];
  readonly query: string;
  readonly profilePeers: readonly string[];
  readonly timeoutMs: number;
  readonly minSimilarity?: number;
}) {
  const engine = pacEverOS();
  const empty = {
    profile: "",
    episodes: [] as RecalledEpisode[],
    lanesMissed: 0,
    lanesTimedOut: 0,
  };
  if (!engine || looksSecret(input.query) || declinesMemory(input.query)) return empty;
  const floor = input.minSimilarity ?? (yield* episodeFloor);
  const deadlineMs = (yield* Clock.currentTimeMillis) + input.timeoutMs;
  // A search lane that timed out or failed left its memories out of this turn. Count it, so a
  // turn without episodes can be told apart from a turn without anything relevant, and a slow
  // engine from a failing one.
  let lanesMissed = 0;
  let lanesTimedOut = 0;
  // The bridge stops at deadlineMs and still answers with its confident matches. Give that answer
  // time to cross the IPC boundary instead of racing it with an equal local timeout.
  const localTimeout = input.timeoutMs + 250;
  const miss = <A>(fallback: A, lane: boolean, timedOut: boolean) =>
    Effect.sync(() => {
      if (lane) {
        lanesMissed++;
        if (timedOut) lanesTimedOut++;
      }
      return fallback;
    });
  const attempt = <A>(task: () => Promise<A>, fallback: A, lane = false) =>
    Effect.tryPromise({ try: task, catch: () => undefined }).pipe(
      Effect.timeoutOption(localTimeout),
      Effect.flatMap((result) =>
        result._tag === "Some" ? Effect.succeed(result.value) : miss(fallback, lane, true),
      ),
      // The bridge rejects an expired search too. Anything earlier is an outage, not slowness.
      Effect.catch(() =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => miss(fallback, lane, now >= deadlineMs)),
      ),
    );
  const targets = input.query.trim()
    ? [...new Set(input.peers)].flatMap((peer) => [
        { peer, agent: false },
        { peer, agent: true },
      ])
    : [];
  const [profiles, groups] = yield* Effect.all(
    [
      Effect.forEach(
        new Set(input.profilePeers),
        (peer) =>
          attempt(() => engine.profile(peer), null).pipe(
            Effect.map((profile) => ({ peer, profile })),
          ),
        { concurrency: "unbounded" },
      ),
      Effect.forEach(
        targets,
        ({ peer, agent }) =>
          attempt(
            async () => {
              if (!engine.searchReady()) return [];
              const rows = await engine.recall({
                peer,
                query: input.query,
                agent,
                limit: agent ? 2 : 5,
                deadlineMs,
                ...(!agent ? { autoFloor: floor } : {}),
              });
              return rows.flatMap((row, rank) => {
                // Cases use vector-anchored fusion. A weak vector match can
                // score much higher than an unrelated episode or reranked skill.
                const minimum = row.kind === "agent_case" ? Math.max(floor, 0.5) : floor;
                if ((row.kind === "episode") === agent || row.score === null || row.score < minimum)
                  return [];
                const facts = personFirst(
                  row.facts.filter((f) => f.score !== null && f.score >= floor),
                )
                  .slice(0, 3)
                  .map((f) => singleLine(f.text));
                const body = facts.length ? facts.join("\n") : singleLine(row.summary || row.text);
                const text = [row.timestamp, singleLine(row.subject), body]
                  .filter(Boolean)
                  .join(" · ");
                return text && !looksSecret(text)
                  ? [{ uri: memoryItem(peer, row).uri, text, score: row.score, agent, rank }]
                  : [];
              });
            },
            [],
            true,
          ),
        { concurrency: "unbounded" },
      ),
    ],
    { concurrency: "unbounded" },
  );
  // Agent experience has its own ranking. It must not crowd out user facts. Each lane comes back
  // in the engine's order, which may follow the cross-encoder rather than the hybrid score shown,
  // so merge lanes by position and use the score only to break ties.
  const found = groups.flat().toSorted((a, b) => a.rank - b.rank || b.score - a.score);
  const episodes = [
    ...found.filter((row) => !row.agent).slice(0, 3),
    ...found.filter((row) => row.agent).slice(0, 1),
  ].map(({ uri, text, score }) => ({ uri, text, score }));
  yield* Effect.annotateCurrentSpan({
    "pac.memory.lanes": targets.length,
    "pac.memory.lanes_missed": lanesMissed,
    "pac.memory.lanes_timed_out": lanesTimedOut,
    "pac.memory.episodes": episodes.length,
  });
  return { profile: profileBlock(profiles), episodes, lanesMissed, lanesTimedOut };
});
