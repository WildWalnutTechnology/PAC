import {
  MEMORY_API,
  type MemoryItem,
  type MemoryProfile,
  type MemoryProfileEdit,
  type MemoryScope,
  type MemorySearchMethod,
} from "@t3tools/pac-contracts";
import type { PacApi } from "../api";

export const itemTitle = (item: MemoryItem) =>
  item.subject.trim() ||
  item.summary.trim().split("\n")[0] ||
  item.text.trim().split("\n")[0] ||
  item.id;

export const profileSummary = (profile: MemoryProfile | null) => {
  const text = profile?.summary.trim();
  return text && text !== "(no summary)" ? text : "";
};

export const readableDate = (value: string | number | null, locale: string) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? ""
    : date.toLocaleDateString(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
};

export const methodsFor = (episode: boolean, online: boolean): MemorySearchMethod[] => {
  if (!online) return ["keyword"];
  return episode
    ? ["hybrid", "keyword", "vector", "agentic", "llm_multiround"]
    : ["hybrid", "keyword", "vector", "agentic"];
};

export type ProfileField = Exclude<MemoryProfileEdit["field"], "reset">;
export type MemoryOperation =
  | { action: "note" }
  | {
      action: "profile";
      field: ProfileField;
      index?: number;
      text: string;
      etag: string | null;
      remove?: boolean;
    }
  | { action: "reset"; etag: string }
  | { action: "personal"; text: string }
  | { action: "episode" | "session"; item: MemoryItem }
  | { action: "clear" | "all" | "reflect" };

export function profileLimit(field: ProfileField) {
  return field === "summary" ? 2000 : 600;
}

export const canWrite = (scope: MemoryScope) => !scope.deleted && scope.role !== "viewer";

export const conversationLink = (scope: MemoryScope, item: MemoryItem) =>
  scope.kind === "project" &&
  !scope.deleted &&
  item.session &&
  !/^(?:note_|thread_[a-f0-9]{64}$|omb-)/u.test(item.session)
    ? item.session
    : null;

export async function applyChange(
  api: PacApi,
  scope: string,
  operation: MemoryOperation,
  value: string,
) {
  const text = value.trim();
  // Wait for the server's result even on a cold start. A note can take five
  // minutes to extract, and a purge can take two minutes to finish locally.
  const timeout =
    operation.action === "note"
      ? 390_000
      : operation.action === "reflect" ||
          operation.action === "profile" ||
          operation.action === "reset" ||
          operation.action === "personal"
        ? 120_000
        : 240_000;
  const options = { signal: AbortSignal.timeout(timeout) };
  switch (operation.action) {
    case "note":
      return api.post(MEMORY_API.create, { scope, content: text }, options);
    case "episode":
      return api.delete(MEMORY_API.item, { ...options, query: { scope, id: operation.item.id } });
    case "session":
      if (!operation.item.session) throw new Error("Missing session");
      return api.post(
        MEMORY_API.forgetSession,
        { scope, session: operation.item.session },
        options,
      );
    case "clear":
      return api.post(MEMORY_API.clear, { scope }, options);
    case "all":
      return api.post(MEMORY_API.clear, { all: true }, options);
    case "reflect":
      return api.post(MEMORY_API.reflect, {}, options);
    case "reset":
      return api.put(
        MEMORY_API.profile,
        { scope, field: "reset", etag: operation.etag, text: "" },
        options,
      );
    case "profile":
      return api.put(
        MEMORY_API.profile,
        {
          scope,
          field: operation.field,
          etag: operation.etag,
          ...(operation.index === undefined ? {} : { index: operation.index }),
          text: operation.remove ? "" : text,
        },
        options,
      );
    case "personal": {
      // Copy only the text that the person confirmed. Evidence and the source conversation stay private.
      const { profile } = await api.get<{ profile: MemoryProfile | null }>(MEMORY_API.profile, {
        ...options,
        query: { scope: "user" },
      });
      if (profile?.explicit_info.some((item) => item.description.trim() === text)) return;
      return api.put(
        MEMORY_API.profile,
        { scope: "user", field: "explicit_info", etag: profile?.etag ?? null, text },
        options,
      );
    }
  }
}
