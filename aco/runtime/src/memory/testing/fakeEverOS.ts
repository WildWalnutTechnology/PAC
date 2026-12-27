import type {
  MemoryProfile,
  MemoryProfileEdit,
  MemoryQuota,
  MemoryRecord,
} from "@t3tools/pac-contracts";
import { type EverOSLike, ProfileConflict } from "../everos.ts";

export const emptyProfile = (): MemoryProfile => ({
  etag: "0".repeat(64),
  timestamp: 1,
  primary_language: null,
  summary: "",
  explicit_info: [],
  implicit_traits: [],
  do_not_record: [],
});

export class FakeEverOS implements EverOSLike {
  readonly records = new Map<string, MemoryRecord[]>();
  readonly profiles = new Map<string, MemoryProfile>();
  readonly added: Array<Parameters<EverOSLike["add"]>[0]> = [];
  readonly calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  private next = 1;
  down = false;
  balance: MemoryQuota = { state: "active", limitUsd: 2, spentUsd: 0.25, remainingUsd: 1.75 };

  private call(tool: string, args: Record<string, unknown>) {
    this.calls.push({ tool, args });
    if (this.down) throw new Error("Offline");
  }

  async health() {
    return { healthy: !this.down, version: "fake" };
  }
  searchReady() {
    return !this.down && this.balance.state === "active";
  }
  async quota() {
    return this.balance;
  }
  async repair() {
    this.call("repair", {});
    return 0;
  }
  async reflect() {
    this.call("reflect", {});
    return "queued";
  }
  async close() {}
  async add(input: Parameters<EverOSLike["add"]>[0]) {
    this.call("add", input);
    this.added.push(input);
  }
  async note(peer: string, content: string, senderName?: string) {
    this.call("note", { peer, content, senderName });
    const id = "pac_ep_20261215_" + String(this.next++).padStart(8, "0");
    const row: MemoryRecord = {
      id,
      kind: "episode",
      timestamp: "2026-12-15T10:00:00Z",
      session: "note_" + id,
      subject: content,
      summary: content,
      text: content,
      facts: [],
      score: null,
    };
    this.records.set(peer, [row, ...(this.records.get(peer) ?? [])]);
    return row;
  }
  async list(input: Parameters<EverOSLike["list"]>[0]) {
    this.call("list", input);
    const rows = (this.records.get(input.peer) ?? []).filter(
      (row) => row.kind === input.kind && (!input.session || input.session === row.session),
    );
    const size = input.pageSize ?? 50;
    const start = ((input.page ?? 1) - 1) * size;
    return { total: rows.length, items: rows.slice(start, start + size) };
  }
  async recall(input: Parameters<EverOSLike["recall"]>[0]): Promise<MemoryRecord[]> {
    this.call("recall", input);
    return (this.records.get(input.peer) ?? [])
      .filter(
        (row) =>
          (row.kind !== "episode") === !!input.agent &&
          row.text.toLowerCase().includes(input.query.toLowerCase()),
      )
      .slice(0, input.limit)
      .map((row) => ({ ...row, score: row.score ?? 0.36 }));
  }
  async profile(peer: string) {
    this.call("profile", { peer });
    return this.profiles.get(peer) ?? null;
  }
  async setProfile(peer: string, edit: MemoryProfileEdit) {
    this.call("profile_set", { peer, edit });
    const current = this.profiles.get(peer);
    if ((current?.etag ?? null) !== edit.etag) throw new ProfileConflict();
    const next = structuredClone(current ?? emptyProfile());
    const { field, text, index } = edit;
    if (field === "summary") next.summary = text;
    else if (field === "reset") {
      Object.assign(next, emptyProfile(), { do_not_record: next.do_not_record });
      delete next.pending;
    } else if (field === "pending") {
      if (index === undefined || !next.pending?.[index]) throw new ProfileConflict();
      next.pending.splice(index, 1);
      if (text && !next.explicit_info.some((item) => item.description === text))
        next.explicit_info.unshift({ description: text });
    } else {
      const items = next[field];
      if (index !== undefined) items.splice(index, 1);
      if (text && field === "do_not_record")
        next.do_not_record.splice(index ?? 0, 0, { topic: text });
      else if (text) {
        if (field === "explicit_info")
          next.explicit_info.splice(index ?? 0, 0, { description: text });
        if (field === "implicit_traits")
          next.implicit_traits.splice(index ?? 0, 0, { description: text });
      }
    }
    next.etag = (this.next++).toString(16).padStart(64, "0");
    this.profiles.set(peer, next);
    return next;
  }
  private remove(peer: string, predicate: (row: MemoryRecord) => boolean) {
    const previous = this.records.get(peer) ?? [];
    const remaining = previous.filter((row) => !predicate(row));
    this.records.set(peer, remaining);
    return previous.length - remaining.length;
  }
  async forgetEpisodes(peer: string, ids: string[]) {
    this.call("forget", { peer, ids });
    return this.remove(peer, (row) => ids.includes(row.id));
  }
  async forgetSession(peer: string, session: string) {
    this.call("forget_session", { peer, session });
    return this.remove(peer, (row) => row.session === session);
  }
  async clear(peer: string | null) {
    this.call("clear", { peer });
    if (peer === null) {
      this.records.clear();
      this.profiles.clear();
    } else {
      this.records.delete(peer);
      this.profiles.delete(peer);
    }
  }
}
