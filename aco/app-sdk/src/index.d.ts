/// <reference types="node" />
import type * as NodeHttp from "node:http";

export declare const VISITOR_HEADER: "x-pac-visitor";
export declare const MCP_PROTOCOL_VERSION: string;

export interface PacVisitor {
  kind: "user" | "thread" | "bot";
  id: string;
  label: string;
  threadId?: string;
  botId?: string;
}

export declare function readVisitor(
  source:
    | NodeHttp.IncomingMessage
    | NodeHttp.IncomingHttpHeaders
    | Headers
    | string
    | null
    | undefined,
): PacVisitor | null;
export declare function visitorLabel(visitor: PacVisitor | null): string;
export interface AppEditRequest {
  id: string;
  resource: string;
}
export declare function readEditRequest(req: NodeHttp.IncomingMessage): AppEditRequest | undefined;

export interface VersionedDoc {
  version: number;
  updatedAt: string;
  updatedBy?: PacVisitor | string;
  [key: string]: unknown;
}

export declare class VersionConflictError extends Error {
  readonly code: "version_conflict";
  readonly expectedVersion: number;
  readonly latestVersion: number;
  readonly latest: unknown;
  /** The part of the object the rejected write touched, as it is now (e.g. a sheet range). */
  conflict: unknown;
  constructor(expectedVersion: number, latestVersion: number, latest: unknown);
  toJSON(): {
    error: "version_conflict";
    message: string;
    expectedVersion: number;
    latestVersion: number;
    latest: unknown;
    conflict?: unknown;
  };
}

export declare function checkVersion(
  current: { version: number },
  expectedVersion: number | null | undefined,
): void;

export declare class VersionedStore<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly dir: string;
  constructor(dir: string);
  init(): Promise<this>;
  list(): Promise<Array<T & VersionedDoc>>;
  read(key: string): Promise<(T & VersionedDoc) | null>;
  probeEdit(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    key: string,
  ): Promise<void>;
  write(
    key: string,
    expectedVersion: number | null | undefined,
    update: (current: (T & VersionedDoc) | null) => T | Promise<T>,
    meta?: { updatedBy?: PacVisitor | string; edit?: AppEditRequest; keepEdit?: boolean },
  ): Promise<T & VersionedDoc>;
  remove(key: string, expectedVersion?: number): Promise<void>;
}

/** `listProjected()` returns `project(doc)` per document and re-reads only changed files. */
export declare class ProjectedStore<
  P,
  T extends Record<string, unknown> = Record<string, unknown>,
> extends VersionedStore<T> {
  constructor(dir: string, project: (doc: T & VersionedDoc) => P);
  /** The entries are frozen; copy one before changing it. */
  listProjected(): Promise<Array<Readonly<P>>>;
}

export declare function readJsonBody(
  req: NodeHttp.IncomingMessage,
  limitBytes?: number,
): Promise<unknown>;
export declare function sendJson(
  res: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): void;

export interface SseHub {
  handle(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse, topic?: string): void;
  publish(topic: string, event: string, data: unknown): void;
  readonly size: number;
  close(): void;
}
export declare function createSseHub(options?: { heartbeatMs?: number }): SseHub;

export declare class McpToolError extends Error {
  readonly data: unknown;
  constructor(message: string, data?: unknown);
}

export interface McpToolContext {
  visitor: PacVisitor | null;
  req: NodeHttp.IncomingMessage;
}

/** See permissions.<tool>.action in pac-app.json. */
export interface AppAction {
  object: string;
  version: "none" | "optional" | "required" | "agent-required";
  versionFields?: string[];
  preview: string | false;
  receipt: string[];
  undo: string | false;
  userOnly?: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    title?: string;
  };
  handler(args: Record<string, unknown>, ctx: McpToolContext): unknown | Promise<unknown>;
}

export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpServer {
  dispatch(message: JsonRpcMessage, ctx: McpToolContext): Promise<unknown | null>;
  handle(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse): Promise<void>;
  readonly tools: McpTool[];
}

export declare function createMcpServer(options: {
  name: string;
  version: string;
  tools: McpTool[];
  instructions?: string;
  permissions?: Record<string, { effect: "read" | "write"; action?: AppAction }>;
  /** Largest request body, 5 MB by default. */
  maxBodyBytes?: number;
}): McpServer;
