/**
 * Client for the PAC runtime's `/pac/*` routes on one computer, bound to that computer's prepared
 * connection (its HTTP base URL and credential). React code gets one from `usePacApi()`.
 */
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { PacError } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { getActiveLocale, m } from "~/i18n/messages";

/**
 * `http`: an error status (`status`, `code` from the runtime's PacError body). `network`: no
 * answer. `aborted`: the caller's signal. `invalid-response`: a 2xx body that is not what the route
 * promises. `unsupported`: a connection that cannot carry PAC requests (T3 Connect relay).
 */
export type PacApiErrorKind = "http" | "network" | "aborted" | "invalid-response" | "unsupported";

// oxlint-disable-next-line effecttsgo/extends-native-error -- PacApiError rejects browser promises outside Effect.
export class PacApiError extends Error {
  readonly kind: PacApiErrorKind;
  /** HTTP status for `http`, otherwise null. */
  readonly status: number | null;
  /** The runtime's machine code (`not_found`, `scope_required`, ...) or the kind. */
  readonly code: string;
  readonly details: unknown;
  /** Legacy routes can require the original diagnostic for recovery. */
  readonly originalMessage: string;

  constructor(input: {
    kind: PacApiErrorKind;
    message: string;
    localizedMessage?: string;
    status?: number | null;
    code?: string;
    details?: unknown;
    cause?: unknown;
  }) {
    super(
      input.localizedMessage ?? input.message,
      input.cause === undefined ? undefined : { cause: input.cause },
    );
    this.originalMessage = input.message;
    this.name = "PacApiError";
    this.kind = input.kind;
    this.status = input.status ?? null;
    this.code = input.code ?? input.kind;
    this.details = input.details;
  }
}

export const isPacApiError = (value: unknown): value is PacApiError => value instanceof PacApiError;

/** Where requests go and how they authenticate. `authorization: null` sends the session cookie. */
export interface PacConnection {
  readonly baseUrl: string;
  readonly authorization: string | null;
}

export function pacConnectionFromPrepared(
  prepared: Pick<PreparedConnection, "httpBaseUrl" | "httpAuthorization">,
): PacConnection {
  const authorization = prepared.httpAuthorization;
  if (authorization?._tag === "Dpop") {
    throw new PacApiError({
      kind: "unsupported",
      message: m(msg("PAC pages need a direct or SSH connection to the computer.")),
    });
  }
  return {
    baseUrl: prepared.httpBaseUrl,
    authorization: authorization === null ? null : `Bearer ${authorization.token}`,
  };
}

export type PacQuery = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface PacRequestOptions {
  readonly cache?: "no-store";
  readonly query?: PacQuery;
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
}

function requestHeaders(options: PacRequestOptions): Record<string, string> {
  const headers = { ...options.headers };
  if (!Object.keys(headers).some((name) => name.toLowerCase() === "accept-language")) {
    headers["accept-language"] = getActiveLocale();
  }
  return headers;
}

export interface PacProgress {
  readonly loaded: number;
  /** null when the size is not known up front. */
  readonly total: number | null;
}

export interface PacTransferOptions extends PacRequestOptions {
  readonly onProgress?: (progress: PacProgress) => void;
}

/** One server-sent event. `data` is parsed as JSON when it is JSON, else the raw text. */
export interface PacServerEvent {
  readonly event: string;
  readonly data: unknown;
  readonly id: string | null;
}

export interface PacSubscribeHandlers {
  readonly onEvent: (event: PacServerEvent) => void;
  readonly onOpen?: () => void;
  /** A stream ended or failed, including a clean EOF. Unsubscribing never fires this. */
  readonly onDisconnect?: () => void;
  /** Every failure; the subscription keeps retrying until unsubscribed. */
  readonly onError?: (error: PacApiError) => void;
}

export interface PacSubscribeOptions extends PacRequestOptions {
  /** For streams with an initial event and a heartbeat. Comments count after the first event. */
  readonly idleTimeoutMs?: number;
}

/** Minimal XMLHttpRequest surface `upload` needs; tests pass a fake. */
export interface PacUploadRequest {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  withCredentials: boolean;
  readonly upload: {
    onprogress:
      | ((event: { loaded: number; total: number; lengthComputable: boolean }) => void)
      | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  readonly status: number;
  readonly responseText: string;
  send(body: Blob | null): void;
  abort(): void;
}

export const isSpacePath = (path: string): boolean =>
  /^\/pac\/(space|project-spaces)(?:\/|$)/.test(path);

interface SpaceIdentity {
  readonly computerId: string;
  readonly issue: (computerId: string, challenge: string) => Promise<string>;
}

export interface PacApiDeps {
  readonly spaceIdentity?: () => SpaceIdentity | null;
  readonly fetch?: typeof fetch;
  readonly createUploadRequest?: () => PacUploadRequest;
  /** Wait before an event stream reconnects. */
  readonly retryMs?: number;
}

const isAbort = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

const isTimeout = (reason: unknown) =>
  reason instanceof DOMException && reason.name === "TimeoutError";

// A tunnel can close after fetch resolves but before the body arrives.
function transportError(cause: unknown, signal?: AbortSignal): PacApiError {
  const aborted = signal?.aborted || isAbort(cause);
  // A deadline aborts the request too, but then nobody cancelled it.
  const timedOut = signal?.aborted ? isTimeout(signal.reason) : isTimeout(cause);
  return new PacApiError({
    kind: aborted ? "aborted" : "network",
    message:
      aborted && !timedOut
        ? m(msg("The request was cancelled."))
        : m(msg("The computer did not answer.")),
    cause,
  });
}

async function errorFromResponse(response: Response, signal?: AbortSignal): Promise<PacApiError> {
  // A stalled non-2xx response also owns a connection until its reader is cancelled.
  const content =
    signal && response.body
      ? new Response(response.body.pipeThrough(new TransformStream(), { signal }))
      : response;
  const text = await content.text().catch(() => "");
  let body: Partial<PacError> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) body = parsed as Partial<PacError>;
  } catch {
    // not a PacError body (proxy page, plain text)
  }
  return new PacApiError({
    kind: "http",
    status: response.status,
    code: typeof body.error === "string" ? body.error : `http_${response.status}`,
    message:
      typeof body.message === "string" && body.message.length > 0
        ? body.message
        : `${response.status} ${response.statusText}`.trim(),
    ...(typeof body.localizedMessage === "string" && body.localizedMessage.trim()
      ? { localizedMessage: body.localizedMessage }
      : {}),
    details:
      body.details !== undefined
        ? body.details
        : Object.keys(body).some(
              (key) => key !== "error" && key !== "message" && key !== "localizedMessage",
            )
          ? body
          : undefined,
  });
}

/** Splits a text/event-stream into events. Feed it decoded chunks in order. */
export function createServerEventParser(
  onEvent: (event: PacServerEvent) => void,
  initialId: string | null = null,
) {
  let buffer = "";
  let trailingCR = false;
  let event = "message";
  let data: string[] = [];
  let id = initialId;
  const dispatch = () => {
    if (data.length > 0) {
      const text = data.join("\n");
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // plain text payload
      }
      onEvent({ event, data: parsed, id });
    }
    event = "message";
    data = [];
  };
  return (chunk: string) => {
    if (!chunk) return false;
    // A CR already ended the line. Its LF may arrive in a later transport chunk.
    buffer += trailingCR && chunk.startsWith("\n") ? chunk.slice(1) : chunk;
    trailingCR = chunk.endsWith("\r");
    let newline = buffer.search(/\r\n|\r|\n/);
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + (buffer.startsWith("\r\n", newline) ? 2 : 1));
      if (line === "") dispatch();
      else if (!line.startsWith(":")) {
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
        else if (field === "id" && !value.includes("\0")) id = value;
      }
      newline = buffer.search(/\r\n|\r|\n/);
    }
    // A large initial snapshot can take multiple chunks to finish.
    return data.length > 0 || buffer.startsWith("data:");
  };
}

/** A host transport may ignore abort. Never deliver a late stream to a new subscription. */
function openEventStream(request: Promise<Response>, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void request
      .then((response) => {
        if (signal.aborted) void response.body?.cancel().catch(() => undefined);
        else resolve(response);
      }, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export class PacApi {
  readonly connection: PacConnection;
  private readonly spaceIdentity: PacApiDeps["spaceIdentity"];
  private verifiedSpaceRoute = false;
  private spaceChallenge: Promise<string | null> | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly createUploadRequest: () => PacUploadRequest;
  private readonly retryMs: number;
  private readonly openingStreams = new Set<string>();
  private startup:
    | { readonly paths: ReadonlySet<string>; readonly ready: Promise<void> }
    | undefined;

  constructor(connection: PacConnection, deps: PacApiDeps = {}) {
    this.connection = connection;
    this.spaceIdentity = deps.spaceIdentity;
    this.fetchImpl = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.createUploadRequest =
      deps.createUploadRequest ?? (() => new XMLHttpRequest() as unknown as PacUploadRequest);
    this.retryMs = deps.retryMs ?? 3_000;
  }

  /** Leave the first HTTP connections for the active page. Never hold a write or a stream. */
  deferInitialReads(paths: ReadonlySet<string>, ms: number): void {
    if (this.startup) return;
    const ready = new Promise<void>((resolve) => {
      window.setTimeout(() => {
        this.startup = undefined;
        resolve();
      }, ms);
    });
    this.startup = { paths, ready };
  }

  /** Absolute URL of a `/pac/...` path on this computer. */
  url(path: string, query?: PacQuery): string {
    const url = new URL(path, this.connection.baseUrl);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private init(method: string, options: PacRequestOptions, extra: RequestInit = {}): RequestInit {
    const headers = requestHeaders(options);
    if (this.connection.authorization !== null)
      headers.authorization = this.connection.authorization;
    return {
      method,
      headers: { ...headers, ...(extra.headers as Record<string, string> | undefined) },
      ...(this.connection.authorization === null ? { credentials: "include" as const } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.cache ? { cache: options.cache } : {}),
      ...(extra.body === undefined ? {} : { body: extra.body }),
    };
  }

  /**
   * Where an event stream is opened. Chromium and WebKit allow six HTTP/1.1 connections per
   * host and keep every open stream on one, so with the App's usual streams every other request
   * to the computer would wait until it times out. Over the App's loopback forward the
   * streams go to `localhost` instead: the same port under another host name, with its own six.
   */
  streamUrl(path: string, query?: PacQuery): string {
    const url = new URL(this.url(path, query));
    if (this.connection.authorization !== null && url.hostname === "127.0.0.1") {
      url.hostname = "localhost";
    }
    return url.toString();
  }

  private async readSpaceChallenge(computerId: string): Promise<string | null> {
    const response = await this.fetchImpl(this.url("/pac/space-identity"), {
      ...this.init("GET", { signal: AbortSignal.timeout(6000) }),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      const error = await errorFromResponse(response);
      // Only pre-protocol ACO installations keep using session-only access.
      if (!this.verifiedSpaceRoute && error.status === 404 && error.code === "not_found")
        return null;
      throw error;
    }
    const body = (await response.json()) as { serverId?: unknown; challenge?: unknown };
    if (
      typeof body?.serverId !== "string" ||
      "server-" + body.serverId !== computerId ||
      typeof body.challenge !== "string" ||
      !/^[a-f0-9]{64}$/.test(body.challenge)
    )
      throw new PacApiError({ kind: "invalid-response", message: "Invalid Space identity." });
    this.verifiedSpaceRoute = true;
    return body.challenge;
  }

  private async spaceRequest(
    url: string,
    init: RequestInit,
    identity: SpaceIdentity,
    retry?: { binding: string; error: PacApiError },
  ): Promise<Response> {
    const challenge = (this.spaceChallenge ??= this.readSpaceChallenge(identity.computerId));
    try {
      const binding = await challenge;
      if (retry && binding === retry.binding) throw retry.error;
      if (!binding) return await this.fetchImpl(url, init);
      init.signal?.throwIfAborted();
      const grant = await identity.issue(identity.computerId, binding);
      init.signal?.throwIfAborted();
      if (typeof grant !== "string" || !/^[a-f0-9]{64}$/.test(grant))
        throw new PacApiError({ kind: "invalid-response", message: "Invalid Space grant." });
      const headers = new Headers(init.headers);
      headers.set("x-pac-space-grant", grant);
      const response = await this.fetchImpl(url, {
        ...init,
        headers,
        redirect: "error",
        cache: "no-store",
      });
      if (response.status === 403) {
        const error = await errorFromResponse(response);
        // ACO rotates its challenge on restart. Recover a read only if it
        // actually changed. Never replay mutations or retry an ACL rejection.
        if (error.code === "space_grant_invalid" && init.method === "GET" && !retry) {
          if (this.spaceChallenge === challenge) this.spaceChallenge = undefined;
          return this.spaceRequest(url, init, identity, { binding, error });
        }
        throw error;
      }
      return response;
    } catch (error) {
      if (this.spaceChallenge === challenge) this.spaceChallenge = undefined;
      throw error;
    }
  }

  /** Sends a request; resolves with the response only for 2xx, else throws `PacApiError`. */
  async request(
    method: string,
    path: string,
    options: PacRequestOptions & {
      readonly body?: BodyInit | null;
      /** An event stream: opened at `streamUrl`. */
      readonly stream?: boolean;
    } = {},
  ): Promise<Response> {
    let response: Response;
    let opening: string | undefined;
    try {
      if (method === "GET" && !options.stream && this.startup?.paths.has(path)) {
        await this.startup.ready;
        options.signal?.throwIfAborted();
      }
      const init = this.init(
        method,
        options,
        options.body === undefined ? {} : { body: options.body },
      );
      const url = options.stream
        ? this.streamUrl(path, options.query)
        : this.url(path, options.query);
      if (options.stream) {
        // Chromium can queue same-URL GETs until headers arrive. Only bypass
        // the cache in that case so normal visits can reuse CORS preflights.
        if (this.openingStreams.has(url)) init.cache = "no-store";
        else {
          opening = url;
          this.openingStreams.add(url);
        }
      }
      const identity =
        this.spaceIdentity && isSpacePath(new URL(url).pathname) ? this.spaceIdentity() : null;
      response =
        identity && new URL(url).origin === new URL(this.connection.baseUrl).origin
          ? await this.spaceRequest(url, init, identity)
          : await this.fetchImpl(url, init);
    } catch (error) {
      if (isPacApiError(error)) throw error;
      throw transportError(error, options.signal);
    } finally {
      if (opening) this.openingStreams.delete(opening);
    }
    if (!response.ok)
      throw await errorFromResponse(response, options.stream ? options.signal : undefined);
    return response;
  }

  private async json<T>(
    method: string,
    path: string,
    body: unknown,
    options: PacRequestOptions,
  ): Promise<T> {
    const response = await this.request(method, path, {
      ...options,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 204) return undefined as T;
    const text = await response.text().catch((cause: unknown) => {
      throw transportError(cause, options.signal);
    });
    if (text.length === 0) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new PacApiError({
        kind: "invalid-response",
        message: m(msg`${{ path }} did not answer with JSON.`),
        cause: error,
      });
    }
  }

  get<T>(path: string, options: PacRequestOptions = {}): Promise<T> {
    return this.json<T>("GET", path, undefined, options);
  }

  post<T>(path: string, body?: unknown, options: PacRequestOptions = {}): Promise<T> {
    return this.json<T>("POST", path, body, options);
  }

  put<T>(path: string, body?: unknown, options: PacRequestOptions = {}): Promise<T> {
    return this.json<T>("PUT", path, body, options);
  }

  patch<T>(path: string, body?: unknown, options: PacRequestOptions = {}): Promise<T> {
    return this.json<T>("PATCH", path, body, options);
  }

  delete<T>(path: string, options: PacRequestOptions = {}): Promise<T> {
    return this.json<T>("DELETE", path, undefined, options);
  }

  /**
   * Follows a `text/event-stream` route, reconnecting after drops (with `Last-Event-ID`) until the
   * returned function is called. Uses fetch, so the bearer credential travels as a header.
   */
  subscribe(
    path: string,
    handlers: PacSubscribeHandlers,
    options: PacSubscribeOptions = {},
  ): () => void {
    const controller = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    let lastId: string | null = null;
    const { idleTimeoutMs } = options;
    let delay = this.retryMs;
    const wait = () =>
      new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          if (typeof window !== "undefined") window.removeEventListener("online", finish);
          resolve();
        };
        const timer = setTimeout(finish, delay);
        signal.addEventListener("abort", finish, { once: true });
        if (typeof window !== "undefined")
          window.addEventListener("online", finish, { once: true });
      });
    const run = async () => {
      while (!signal.aborted) {
        const attempt = new AbortController();
        const transport = AbortSignal.any([signal, attempt.signal]);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let receivedEvent = false;
        const arm = (ms: number) => {
          clearTimeout(timer);
          timer = setTimeout(() => attempt.abort(), ms);
        };
        // A silent handshake should not cost an entire heartbeat window.
        if (idleTimeoutMs) arm(Math.min(12_000, idleTimeoutMs));
        try {
          const request = this.request("GET", path, {
            ...options,
            stream: true,
            signal: transport,
            headers: {
              accept: "text/event-stream",
              ...(lastId === null ? {} : { "last-event-id": lastId }),
              ...options.headers,
            },
          });
          const response = await openEventStream(request, transport);
          const reader = response.body?.getReader();
          if (!reader)
            throw new PacApiError({
              kind: "invalid-response",
              message: m(msg("The computer did not send an event stream.")),
            });
          // Only the last delivered id survives a reconnect. Discard any unfinished event.
          const parse = createServerEventParser((event) => {
            if (transport.aborted) return;
            handlers.onEvent(event);
            receivedEvent = true;
            lastId = event.id || null;
          }, lastId);
          const decoder = new TextDecoder();
          const cancel = () => void reader.cancel().catch(() => undefined);
          transport.addEventListener("abort", cancel, { once: true });
          try {
            transport.throwIfAborted();
            handlers.onOpen?.();
            while (!signal.aborted) {
              const { done, value } = await reader.read();
              transport.throwIfAborted();
              if (done) break;
              if (value.byteLength === 0) continue;
              const pendingData = parse(decoder.decode(value, { stream: true }));
              if (idleTimeoutMs && receivedEvent) arm(idleTimeoutMs);
              else if (idleTimeoutMs && pendingData) arm(Math.min(12_000, idleTimeoutMs));
            }
          } finally {
            transport.removeEventListener("abort", cancel);
            cancel();
          }
        } catch (error) {
          if (signal.aborted) return;
          handlers.onError?.(
            !attempt.signal.aborted && isPacApiError(error)
              ? error
              : new PacApiError({
                  kind: "network",
                  message: m(msg("The event stream dropped.")),
                  cause: error,
                }),
          );
        } finally {
          clearTimeout(timer);
        }
        if (signal.aborted) return;
        handlers.onDisconnect?.();
        if (signal.aborted) return;
        if (receivedEvent) delay = this.retryMs;
        await wait();
        if (idleTimeoutMs && !receivedEvent) delay = Math.min(4 * this.retryMs, 2 * delay);
      }
    };
    void run();
    return () => controller.abort();
  }

  /** Sends a file body with upload progress (XMLHttpRequest: fetch reports no upload progress). */
  upload<T>(
    path: string,
    body: Blob,
    options: PacTransferOptions & { readonly method?: "PUT" | "POST" } = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const request = this.createUploadRequest();
      request.open(options.method ?? "PUT", this.url(path, options.query));
      if (this.connection.authorization === null) request.withCredentials = true;
      else request.setRequestHeader("authorization", this.connection.authorization);
      request.setRequestHeader("content-type", body.type || "application/octet-stream");
      for (const [name, value] of Object.entries(requestHeaders(options))) {
        request.setRequestHeader(name, value);
      }
      request.upload.onprogress = (event) =>
        options.onProgress?.({
          loaded: event.loaded,
          total: event.lengthComputable ? event.total : null,
        });
      const onAbort = () => request.abort();
      options.signal?.addEventListener("abort", onAbort);
      const done = () => options.signal?.removeEventListener("abort", onAbort);
      request.onload = () => {
        done();
        const response = new Response(request.responseText, { status: request.status });
        if (!response.ok) {
          void errorFromResponse(response).then(reject);
          return;
        }
        if (request.responseText.length === 0) return resolve(undefined as T);
        try {
          resolve(JSON.parse(request.responseText) as T);
        } catch (error) {
          reject(
            new PacApiError({
              kind: "invalid-response",
              message: m(msg`${{ path }} did not answer with JSON.`),
              cause: error,
            }),
          );
        }
      };
      request.onerror = () => {
        done();
        reject(
          new PacApiError({
            kind: "network",
            message: m(msg("The upload did not reach the computer.")),
          }),
        );
      };
      request.onabort = () => {
        done();
        reject(new PacApiError({ kind: "aborted", message: m(msg("The upload was cancelled.")) }));
      };
      request.send(body);
    });
  }

  /** Reads a body to the end with download progress. */
  async download(path: string, options: PacTransferOptions = {}): Promise<Blob> {
    const response = await this.request("GET", path, options);
    const length = Number(response.headers.get("content-length"));
    const total = Number.isFinite(length) && length > 0 ? length : null;
    const type = response.headers.get("content-type") ?? "application/octet-stream";
    const reader = response.body?.getReader();
    if (!reader) return new Blob([await response.arrayBuffer()], { type });
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loaded = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value as Uint8Array<ArrayBuffer>);
        loaded += value.byteLength;
        options.onProgress?.({ loaded, total });
      }
    } catch (error) {
      if (isAbort(error)) {
        throw new PacApiError({
          kind: "aborted",
          message: m(msg("The download was cancelled.")),
          cause: error,
        });
      }
      throw new PacApiError({
        kind: "network",
        message: m(msg("The download stopped.")),
        cause: error,
      });
    }
    return new Blob(chunks, { type });
  }
}
