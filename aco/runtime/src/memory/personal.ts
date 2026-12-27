import type { MemoryProfile, MemoryRecord, MemoryScope, PacUiLocale } from "@t3tools/pac-contracts";
import { declinesMemory, looksSecret } from "./privacy.ts";

type Reference = { id: string; session: string };
type PatternGroup = { source: string; episodes: (Reference & { fresh: boolean })[] };
type Draft = { ticket: string; profile: MemoryProfile } | null;

export interface NativePersonal {
  preparePersonal(input: {
    source: string;
    since?: number;
    name: string;
    episodes: Reference[];
    etag: string | null;
  }): Promise<Draft>;
  preparePatterns?(input: {
    groups: PatternGroup[];
    since?: number;
    etag: string | null;
  }): Promise<Draft>;
  preparePortrait?(input: { etag: string; name: string; locale?: PacUiLocale }): Promise<Draft>;
  commitPersonal(ticket: string): Promise<void>;
}
export interface PersonalSource extends NativePersonal {
  enabled(): boolean;
  name: string;
  locale?: PacUiLocale | undefined;
  idle(): Promise<boolean>;
  since(): number;
  scopes(): Promise<MemoryScope[]>;
  sessions(scope: MemoryScope): Promise<Set<string>>;
  profile(scope: string): Promise<MemoryProfile | null>;
  list(scope: string): Promise<MemoryRecord[]>;
  seen(peer: string, id: string): "pending" | "prior" | "skipped" | undefined;
  mark(peer: string, ids: string[], reviewed: number, changed: boolean, accepted: string[]): void;
  patternsReviewed(): void;
  profileUpdated(): void;
}
function privateProjects(scopes: MemoryScope[]) {
  return scopes.filter(
    (s) =>
      s.kind === "project" &&
      s.projectId &&
      s.peerId?.startsWith("project-") &&
      !s.deleted &&
      !s.spaceId &&
      !scopes.some((other) => other.kind === "space" && other.projectId === s.projectId),
  );
}

// Native timestamps and evidence can change without changing what the owner sees.
function portrait(profile: MemoryProfile | null) {
  return JSON.stringify([
    profile?.summary === "(no summary)" ? "" : (profile?.summary ?? ""),
    profile?.explicit_info.map((r) => r.description) ?? [],
    profile?.implicit_traits.map((r) => r.description) ?? [],
    profile?.pending?.map((r) => r.description) ?? [],
  ]);
}

function safeText(content: string) {
  return (
    !looksSecret(content) &&
    !/(?:https?:\/\/|\/(?:home|Users|root)\/|[\w.+-]+@[\w.-]+\.[a-z]{2,})/iu.test(content)
  );
}

function safeDraft(profile: MemoryProfile, previous: MemoryProfile | null) {
  // An unchanged, owner-entered URL shouldn't block every future update. Still
  // check all new evidence, including the private fields of pending candidates.
  // The extractor restamps observed_at on entries it keeps, which changes nothing the owner sees.
  const stable = (row: object) => JSON.stringify({ ...row, observed_at: undefined });
  const unchanged = (rows: object[] = []) => new Set(rows.map(stable));
  const facts = unchanged(previous?.explicit_info);
  const traits = unchanged(previous?.implicit_traits);
  const exclusions = unchanged(previous?.do_not_record);
  // Only descriptions of committed pending entries are visible here, and each was checked when
  // it was staged. Skip a known description, but keep checking whatever evidence comes with it.
  const waiting = new Set(previous?.pending?.map((row) => row.description));
  const content = JSON.stringify({
    ...profile,
    summary: profile.summary === previous?.summary ? "" : profile.summary,
    explicit_info: profile.explicit_info.filter((row) => !facts.has(stable(row))),
    implicit_traits: profile.implicit_traits.filter((row) => !traits.has(stable(row))),
    do_not_record: profile.do_not_record.filter((row) => !exclusions.has(stable(row))),
    pending: profile.pending?.map((row) =>
      waiting.has(row.description) ? { ...row, description: "" } : row,
    ),
  });
  return safeText(content);
}

function eligible(row: MemoryRecord, since: number): row is MemoryRecord & { session: string } {
  return (
    row.kind === "episode" &&
    !!row.session &&
    (!since || (!!row.timestamp && Date.parse(row.timestamp) > since)) &&
    !!row.text.trim() &&
    ![row.subject, row.summary, row.text].some((t) => looksSecret(t) || declinesMemory(t))
  );
}

async function allowedSessions(source: PersonalSource, project: MemoryScope) {
  if ((await source.profile(project.id))?.do_not_record.length) return new Set<string>();
  return source.sessions(project);
}

async function revalidate(
  source: PersonalSource,
  groups: { source: string; episodes: Reference[] }[],
  current: () => boolean,
) {
  const projects = privateProjects(await source.scopes());
  for (const group of groups) {
    const project = projects.find((s) => s.peerId === group.source);
    if (!project || !current()) return false;
    const allowed = await allowedSessions(source, project);
    if (!group.episodes.every((e) => allowed.has(e.session))) return false;
  }
  return (await source.idle()) && current();
}

// Only pass addresses to the bridge. EverOS reads the native episodes, validates
// their memcells, and owns evidence, categories, pending entries and merging.
async function learnProject(
  source: PersonalSource,
  project: MemoryScope,
  current: () => boolean,
  groups: PatternGroup[],
) {
  const peer = project.peerId!;
  const records = await source.list(project.id);
  if (!current()) return false;
  const unique = new Map(records.map((row) => [row.id, row]));
  const fresh: MemoryRecord[] = [];
  const since = source.since();
  const accepted = new Map<string, boolean>();
  for (const row of unique.values()) {
    const state = source.seen(peer, row.id);
    if (!state) fresh.push(row);
    else if (source.preparePatterns && state !== "skipped" && eligible(row, since))
      accepted.set(row.id, state === "pending");
  }
  fresh.reverse();
  for (let i = 0; i < fresh.length; i += 3) {
    if (!current()) return false;
    const batch = fresh.slice(i, i + 3);
    const allowed = await allowedSessions(source, project);
    const episodes = batch.flatMap((r) =>
      eligible(r, since) && allowed.has(r.session) ? [{ id: r.id, session: r.session }] : [],
    );
    const approved: string[] = [];
    let changed = false;
    if (episodes.length) {
      const personal = await source.profile("user");
      if (!(await source.idle()) || !current()) return false;
      const draft = await source.preparePersonal({
        source: peer,
        ...(since ? { since } : {}),
        episodes,
        name: source.name,
        etag: personal?.etag ?? null,
      });
      if (!current()) return false;
      if (!draft || safeDraft(draft.profile, personal)) {
        if (draft) {
          if (!(await revalidate(source, [{ source: peer, episodes }], current))) return false;
          await source.commitPersonal(draft.ticket);
          changed = portrait(draft.profile) !== portrait(personal);
        }
        for (const { id } of episodes) {
          accepted.set(id, true);
          approved.push(id);
        }
      }
    }
    if (!current()) return false;
    source.mark(
      peer,
      batch.map((r) => r.id),
      episodes.length,
      changed,
      approved,
    );
  }
  if (accepted.size && source.preparePatterns) {
    const episodes = Array.from(unique.values()).flatMap(({ id, session }) => {
      const fresh = accepted.get(id);
      return fresh === undefined || !session ? [] : [{ id, session, fresh }];
    });
    groups.push({ source: peer, episodes });
  }
  return true;
}

// Spend the comparison window on this night's evidence first. Interleave
// projects and prefer distinct conversations over repeats within each tier.
function selectPatterns(groups: PatternGroup[]) {
  const rows = groups.flatMap(({ source, episodes }) => {
    const sessions = new Set<string>();
    return episodes
      .toSorted((a, b) => Number(b.fresh) - Number(a.fresh))
      .map((episode, index) => {
        const repeat = sessions.has(episode.session);
        sessions.add(episode.session);
        return { source, episode, index, repeat };
      });
  });
  rows.sort(
    (a, b) =>
      Number(b.episode.fresh) - Number(a.episode.fresh) ||
      Number(a.repeat) - Number(b.repeat) ||
      a.index - b.index,
  );
  const chosen = rows.slice(0, 120);
  const first = chosen[0]?.episode;
  if (!first?.fresh) return [];
  // A single very long new thread can still be compared to an older one.
  const other = rows.find((r) => r.episode.session !== first.session);
  if (!other) return [];
  if (!chosen.includes(other)) chosen[chosen.length - 1] = other;
  return Array.from(
    Map.groupBy(chosen, (r) => r.source),
    ([source, refs]) => ({
      source,
      episodes: refs.map((r) => r.episode),
    }),
  );
}

async function learnPatterns(
  source: PersonalSource,
  candidates: PatternGroup[],
  current: () => boolean,
) {
  if (!source.preparePatterns || !candidates.some((g) => g.episodes.some((e) => e.fresh)))
    return current();
  const projects = privateProjects(await source.scopes());
  const allowed: PatternGroup[] = [];
  for (const group of candidates) {
    if (!current()) return false;
    const project = projects.find((s) => s.peerId === group.source);
    if (!project) continue;
    const sessions = await allowedSessions(source, project);
    allowed.push({
      source: group.source,
      episodes: group.episodes.filter((e) => sessions.has(e.session)),
    });
  }
  const groups = selectPatterns(allowed);
  if (!groups.length) return current();
  const personal = await source.profile("user");
  // Only the native extractor can interpret partial exclusions.
  if (personal?.do_not_record.length) return current();
  if (!(await source.idle()) || !current()) return false;
  const since = source.since();
  const draft = await source.preparePatterns({
    groups,
    ...(since ? { since } : {}),
    etag: personal?.etag ?? null,
  });
  if (!current()) return false;
  if (draft && safeDraft(draft.profile, personal)) {
    if (!(await revalidate(source, groups, current))) return false;
    await source.commitPersonal(draft.ticket);
    if (current() && portrait(draft.profile) !== portrait(personal)) source.profileUpdated();
  }
  return current();
}

async function refreshPortrait(source: PersonalSource, current: () => boolean) {
  if (!source.preparePortrait) return current();
  const personal = await source.profile("user");
  if (
    !personal?.explicit_info.length ||
    personal.do_not_record.length ||
    personal.explicit_info.some(
      ({ description }) => !safeText(description) || declinesMemory(description),
    )
  )
    return current();
  if (!(await source.idle()) || !current()) return false;
  const draft = await source.preparePortrait({
    etag: personal.etag,
    name: source.name === "User" ? "" : source.name,
    ...(source.locale ? { locale: source.locale } : {}),
  });
  if (!current()) return false;
  if (draft && safeDraft(draft.profile, personal)) {
    if (!(await source.idle()) || !current()) return false;
    await source.commitPersonal(draft.ticket);
    if (current() && draft.profile.summary !== personal.summary) source.profileUpdated();
  }
  return current();
}

export async function learnPersonal(source: PersonalSource) {
  if (!source.enabled()) return false;
  const since = source.since();
  const current = () => source.enabled() && source.since() === since;
  const candidates: PatternGroup[] = [];
  let failed: unknown;
  for (const project of privateProjects(await source.scopes())) {
    if (!current()) return false;
    try {
      if (!(await learnProject(source, project, current, candidates))) return false;
    } catch (error) {
      // One malformed partition must not starve all the other projects.
      failed = error;
    }
  }
  if (failed) throw failed;
  if (!current() || !(await learnPatterns(source, candidates, current)) || !current()) return false;
  // A failed portrait retry must not pay for the same cross-conversation comparison again.
  source.patternsReviewed();
  return refreshPortrait(source, current);
}
