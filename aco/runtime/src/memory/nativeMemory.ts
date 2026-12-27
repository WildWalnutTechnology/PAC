import type {
  MemoryItem,
  MemoryProfile,
  MemoryRecord,
  MemorySearchMethod,
} from "@t3tools/pac-contracts";

import type { EverOSLike } from "./everos.ts";
import { declinesMemory, looksSecret } from "./privacy.ts";
import { PacHttpError } from "../util.ts";

export const DEFAULT_EPISODE_FLOOR = 0.14;
export const episodeId = /^pac_ep_\d{8}_\d+$/u;
export const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();
export const memoryRoot = (peer: string) => "pac-memory://" + peer;

// EverOS facts name their subject. One that narrates an agent's step or suggestion should not
// crowd the person's own requests, decisions and corrections out of a short excerpt.
const AGENT_SUBJECT =
  /^(?:the\s+)?(?:assistant|ai|agent|codex|claude(?:\s+code)?|antigravity|opencode|cursor|助手|智能体)(?![a-z])/iu;
export const agentFact = (text: string) => AGENT_SUBJECT.test(text.trim());

/** The person's facts first, each group in the engine's order. */
export const personFirst = <T extends { text: string }>(facts: readonly T[]) =>
  facts.toSorted((a, b) => Number(agentFact(a.text)) - Number(agentFact(b.text)));

export function memoryItem(peer: string, row: MemoryRecord, scope?: string): MemoryItem {
  return {
    ...row,
    scope: scope ?? (peer === "personal" ? "user" : "peer:" + peer),
    uri: memoryRoot(peer) + "/" + row.kind + "/" + encodeURIComponent(row.id),
  };
}

export function memoryText(row: MemoryRecord): string {
  const facts = personFirst(row.facts)
    .map((fact) => singleLine(fact.text))
    .filter(Boolean)
    .slice(0, 4);
  return [
    [row.timestamp, singleLine(row.subject)].filter(Boolean).join(" · "),
    singleLine(row.summary || row.text),
    ...facts,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1800);
}

export function checkedText(input: string, max = 4000) {
  const text = input.trim();
  if (!text || text.length > max || looksSecret(text) || declinesMemory(text))
    throw new PacHttpError(400, "invalid_memory", "请检查长度，并移除凭据和不希望记录的内容。");
  return text;
}

export interface MemoryReference {
  uri: string;
  text: string;
}

export function profileReferences(peer: string, profile: MemoryProfile | null): MemoryReference[] {
  if (!profile) return [];
  // A position only identifies a profile item in the exact version the caller read.
  const address = memoryRoot(peer) + "/profile/" + profile.etag + "/";
  const items = (["explicit_info", "implicit_traits"] as const).flatMap((field) =>
    profile[field]
      .map((item, index) => ({
        uri: address + field + "/" + index,
        text: (field === "implicit_traits" ? "(inferred) " : "") + singleLine(item.description),
        when: item.observed_at ?? 0,
      }))
      .toSorted((a, b) => b.when - a.when),
  );
  if (profile.summary)
    items.push({
      uri: address + "summary",
      text: singleLine(profile.summary),
      when: profile.timestamp,
    });
  return items
    .filter(({ text }) => text && text !== "(no summary)" && !looksSecret(text))
    .map(({ uri, text }) => ({ uri, text: text.slice(0, 500) }));
}

export async function recallReferences(
  engine: EverOSLike,
  peer: string,
  query: string,
  method: MemorySearchMethod = "hybrid",
  limit = 8,
): Promise<MemoryReference[]> {
  const epoch = () => (engine.recallToken ? engine.recallToken([peer]) : engine.recallEpoch);
  const started = epoch();
  const search = query.trim();
  if (search) checkedText(search, 2000);
  const [profile, episodes, experience] = await Promise.all([
    engine.profile(peer),
    search
      ? engine.recall({ peer, query: search, method, limit })
      : engine.list({ peer, kind: "episode", pageSize: limit }).then((page) => page.items),
    search && method !== "llm_multiround"
      ? engine.recall({ peer, query: search, agent: true, method, limit: 3 }).catch(() => [])
      : [],
  ]);
  if (started !== epoch()) return [];
  return [
    ...profileReferences(peer, profile).slice(0, 12),
    ...[...episodes, ...experience]
      .map((row) => ({
        uri: memoryItem(peer, row).uri,
        text: memoryText(row),
      }))
      .filter(({ text }) => text && !looksSecret(text)),
  ];
}

const wrongAddress = () => new PacHttpError(400, "invalid_memory", "请使用当前范围内的记忆地址。");

export async function forgetReference(engine: EverOSLike, peer: string, uri: string) {
  const prefix = memoryRoot(peer) + "/";
  if (!uri.startsWith(prefix)) throw wrongAddress();
  const address = uri.slice(prefix.length);
  const match = /^profile\/([0-9a-f]{64})\/(summary|(?:explicit_info|implicit_traits)\/\d+)$/u.exec(
    address,
  );
  if (match) {
    const [field, index] = match[2]!.split("/");
    if (field !== "explicit_info" && field !== "implicit_traits" && field !== "summary")
      throw wrongAddress();
    await engine.setProfile(peer, {
      etag: match[1]!,
      field,
      ...(index !== undefined ? { index: Number(index) } : {}),
      text: "",
    });
    return true;
  }
  if (!address.startsWith("episode/")) throw wrongAddress();
  const id = address.slice("episode/".length);
  if (!episodeId.test(id)) throw wrongAddress();
  return (await engine.forgetEpisodes(peer, [id])) > 0;
}
