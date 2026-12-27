/**
 * 5.10 问 PAC: answers from the file index, the session index and EverOS
 * (when it runs), with citations. Read-only: it never writes or runs anything.
 */
import type { FileAskAnswer, FileCitation, FileEntry } from "@t3tools/pac-contracts";

import type { PacCaller } from "../module.ts";
import { PacHttpError } from "../util.ts";
import type { FilesService } from "./service.ts";

/** What we use from the memory module (09) when it offers more than status(). */
export interface MemoryLike {
  status(): Promise<{ available: boolean }>;
  /** Optional: semantic memory search in EverOS (09 workstream). */
  search?(query: string, options?: { limit?: number }): Promise<unknown>;
}

interface VikingHit {
  text: string;
  path?: string;
  uri?: string;
  score?: number;
}

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/** Normalises memory search result shapes ({result:{...}}, {items}, {results}, [...]). */
export function recalledHits(body: unknown): { hits: VikingHit[]; answer?: string } {
  const root = (body as { result?: unknown })?.result ?? body;
  const answer = str((root as { answer?: unknown })?.answer);
  const lists: unknown[] = [];
  if (Array.isArray(root)) lists.push(...root);
  else if (root && typeof root === "object") {
    for (const key of ["items", "resources", "memories", "skills", "results"]) {
      const value = (root as Record<string, unknown>)[key];
      if (Array.isArray(value)) lists.push(...value);
    }
  }
  const hits: VikingHit[] = [];
  for (const raw of lists) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const text =
      str(item.abstract) ??
      str(item.overview) ??
      str(item.content) ??
      str(item.text) ??
      str(item.snippet);
    if (!text) continue;
    const path = str(item.path) ?? str(item.source_path) ?? str(item.sourcePath);
    const uri = str(item.uri);
    hits.push({
      text,
      ...(path ? { path } : {}),
      ...(uri ? { uri } : {}),
      ...(typeof item.score === "number" ? { score: item.score } : {}),
    });
  }
  return { hits, ...(answer ? { answer } : {}) };
}

async function recallMemory(memory: MemoryLike | undefined, question: string, limit: number) {
  if (!memory?.search) return undefined;
  try {
    return recalledHits(await memory.search(question, { limit }));
  } catch {
    return undefined;
  }
}

const STOP =
  /[\s,，。？?！!、:：;；"“”'‘’()（）]+|有没有|什么|怎么|哪里|哪个|哪些|一下|关于|请问|帮我|在哪|是否|的|了|吗|呢|吧|是|在|我|你|和|与|把|给|找/;

/** Keywords of a question: split on punctuation and common function words (Chinese has no spaces). */
export function keywords(question: string): string[] {
  return question
    .split(new RegExp(STOP.source, "g"))
    .map((word) => word.trim())
    .filter((word) => word.length >= 2)
    .slice(0, 8);
}

const clip = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max)}…` : text);

export async function askPac(
  files: FilesService,
  input: { question?: unknown; limit?: unknown },
  options: { memory?: MemoryLike; caller?: PacCaller } = {},
): Promise<FileAskAnswer> {
  const question = typeof input?.question === "string" ? input.question.trim() : "";
  if (!question) throw new PacHttpError(400, "invalid_argument", "question is required.");
  const limit = Math.min(Math.max(1, typeof input.limit === "number" ? input.limit : 6), 20);

  // Match project and purpose together before one common word fills the page.
  const terms = keywords(question);
  const combined = terms.join(" ");
  const queries = [...new Set([question, ...(terms.length > 1 ? [combined] : []), ...terms])];
  const fileHits = new Map<string, { name: string; snippet?: string; entry: FileEntry }>();
  for (const query of queries) {
    if (fileHits.size >= limit) break;
    const hits = await files.search({ query, limit }, options.caller, { indexedOnly: true });
    for (const { match: _match, snippet, ...entry } of hits.results) {
      if (fileHits.size >= limit) break;
      if (fileHits.has(entry.path)) continue;
      fileHits.set(entry.path, { name: entry.name, entry, ...(snippet && { snippet }) });
    }
    if (
      (query === question || query === combined) &&
      hits.results.some((hit) => hit.match === "metadata")
    )
      break;
  }
  const sessionHits = new Map<string, { title: string; snippet?: string; at?: string }>();
  for (const query of queries) {
    if (sessionHits.size >= limit) break;
    for (const hit of files.index.querySessions(query, limit)) {
      if (sessionHits.size >= limit) break;
      if (!sessionHits.has(hit.threadId))
        sessionHits.set(hit.threadId, {
          title: hit.title,
          ...(hit.snippet ? { snippet: hit.snippet } : {}),
          ...(hit.at ? { at: hit.at } : {}),
        });
    }
  }

  const recalled = await recallMemory(options.memory, question, limit);
  for (const hit of recalled?.hits ?? []) {
    const rel = hit.path
      ? (files.paths.toRel(hit.path) ?? (hit.path.startsWith("/") ? undefined : hit.path))
      : undefined;
    if (rel && !fileHits.has(rel) && fileHits.size < limit * 2) {
      try {
        const entry = await files.entry(rel);
        fileHits.set(rel, { name: entry.name, entry, snippet: clip(hit.text, 200) });
      } catch {
        // not a file we have
      }
    }
  }

  const citations: FileCitation[] = [
    ...[...fileHits].map(([path, hit]): FileCitation => ({
      kind: "file",
      path,
      name: hit.name,
      entry: hit.entry,
      ...(hit.snippet ? { snippet: hit.snippet } : {}),
    })),
    ...[...sessionHits].map(([threadId, hit]): FileCitation => ({
      kind: "session",
      threadId,
      title: hit.title,
      ...(hit.snippet ? { snippet: hit.snippet } : {}),
      ...(hit.at ? { at: hit.at } : {}),
    })),
  ];

  let answer: string;
  const engine: FileAskAnswer["engine"] =
    recalled && (recalled.answer || recalled.hits.length > 0) ? "memory" : "search";
  if (recalled?.answer) {
    answer = recalled.answer;
  } else if (citations.length === 0 && !recalled?.hits.length) {
    answer = `没有找到和「${clip(question, 40)}」有关的文件或会话。换个说法，或者用文件名里的词试试。`;
  } else {
    const lines: string[] = [];
    const fileList = [...fileHits.values()];
    const sessionList = [...sessionHits.values()];
    lines.push(
      `找到 ${fileList.length} 个相关文件${sessionList.length > 0 ? `、${sessionList.length} 个相关会话` : ""}。` +
        (fileList[0]
          ? `最相关的是「${fileList[0].name}」。`
          : sessionList[0]
            ? `最相关的是会话「${sessionList[0].title}」。`
            : ""),
    );
    for (const [index, hit] of fileList.slice(0, 5).entries()) {
      lines.push(`${index + 1}. 「${hit.name}」${hit.snippet ? `：${clip(hit.snippet)}` : ""}`);
    }
    for (const hit of sessionList.slice(0, 3))
      lines.push(`· 会话「${hit.title}」${hit.snippet ? `：${clip(hit.snippet)}` : ""}`);
    for (const hit of (recalled?.hits ?? []).filter((candidate) => !candidate.path).slice(0, 3))
      lines.push(`· 资料：${clip(hit.text)}`);
    answer = lines.join("\n");
  }
  return {
    question,
    answer,
    citations,
    engine,
    readOnly: true,
    read: { files: fileHits.size, sessions: sessionHits.size },
  };
}
