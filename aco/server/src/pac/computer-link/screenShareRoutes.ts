import * as NodeRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  isScreenTargetId,
  type PacDeviceDownloadCheckpoint,
  type PacScreenOpening,
} from "@t3tools/pac-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";
import * as ByteSize from "effect/ByteSize";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import type { SessionStore } from "../../auth/SessionStore.ts";
import { bindDeviceTickets, withMediaSession } from "../mobileDisconnect.ts";
import { requestUrl } from "../../requestUrl.ts";
import { errorResponse, isRecord, PacHttpError } from "@t3tools/pac-aco-runtime/util.ts";
import { contentDisposition } from "@t3tools/pac-aco-runtime/computer-link/render.ts";
import {
  ScreenShareStream,
  ScreenShareTickets,
  type ShareAdmission,
} from "@t3tools/pac-aco-runtime/computer-link/screenShare.ts";
import { isScreenControllerKey } from "@t3tools/pac-aco-runtime/computer-link/screenController.ts";
import { screenOpenOptions } from "@t3tools/pac-aco-runtime/computer-link/screenProtocol.ts";
import type { ComputerLinkService } from "@t3tools/pac-aco-runtime/computer-link/service.ts";

type ScreenLink = Pick<
  ComputerLinkService,
  | "terminalTarget"
  | "openTerminal"
  | "screenTarget"
  | "screenOpening"
  | "openScreenShare"
  | "screenDirectTicket"
  | "browse"
  | "downloadsDir"
  | "downloadFile"
  | "uploadFile"
  | "cancelUpload"
>;
const failure = (cause: unknown) => Response.fromWeb(errorResponse(cause));
const attempt = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({ try: run, catch: failure });

const serveSocket = Effect.fn("pac.serveScreenSocket")(function* (
  request: HttpServerRequest.HttpServerRequest,
  link: ScreenLink,
  admission: ShareAdmission,
) {
  const incoming = NodeRequest.toIncomingMessage(request);
  // JPEG is already compressed. Deflate would queue frames outside the TCP writable buffer used below.
  delete incoming.headers["sec-websocket-extensions"];
  const socket = yield* request.upgrade;
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const stream = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const opened = await link.openScreenShare(admission);
        return new ScreenShareStream(
          opened.child,
          admission.mode,
          admission.controllerKey ? admission.target.id : undefined,
          opened.session,
        );
      },
      catch: (error) => (error instanceof PacHttpError ? error.message : "无法连接这台设备。"),
    }).pipe(Effect.tapError((message) => writer.write(JSON.stringify({ type: "error", message })))),
    (stream) => Effect.sync(() => stream.close()),
  );
  const iterator = stream.frames(() => incoming.socket.writableLength > 128 * 1024);
  const send = Effect.gen(function* () {
    while (true) {
      const frame = yield* Effect.promise(() => iterator.next());
      if (frame.done) break;
      yield* writer.write(frame.value);
    }
  });
  const receive = Effect.gen(function* () {
    while (true) {
      const commands = yield* reader.pull;
      for (const command of commands) if (!stream.fromViewer(command)) return;
    }
  });
  const consentDeadline = Effect.sleep("90 seconds").pipe(
    Effect.andThen(() =>
      stream.mode
        ? Effect.never
        : writer.write(JSON.stringify({ type: "error", message: "这台设备上的确认已超时。" })),
    ),
  );
  yield* Effect.raceFirst(Effect.raceFirst(send, receive), consentDeadline);
});

const serveTerminalSocket = Effect.fn("pac.serveTerminalSocket")(function* (
  request: HttpServerRequest.HttpServerRequest,
  link: ScreenLink,
  admission: ShareAdmission,
) {
  const incoming = NodeRequest.toIncomingMessage(request);
  delete incoming.headers["sec-websocket-extensions"];
  const socket = yield* request.upgrade;
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const transport = incoming.socket;
  // Keep waiting for a pending device refresh interruptible. Only the synchronous
  // snapshot check and spawn belong inside acquireRelease's uninterruptible section.
  yield* Effect.tryPromise({
    try: () => link.terminalTarget(admission.target.slug, admission.target.id),
    catch: () => "terminal_unavailable",
  });
  const disconnected = () =>
    transport.destroyed || transport.readableEnded || transport.writableEnded;
  if (disconnected()) return;
  const terminal = yield* Effect.acquireRelease(
    Effect.try({
      try: () => link.openTerminal(admission.target),
      catch: () => "terminal_unavailable",
    }),
    (stream) => Effect.sync(() => stream.close()),
  );
  // ws.send queues immediately. Wait for the underlying TCP writer before reading
  // the PTY again so its own pause/resume limits bound output without dropping bytes.
  const drained = Effect.callback<void>((resume) => {
    if (!transport.writableNeedDrain || transport.destroyed) return resume(Effect.void);
    const detach = () => transport.off("drain", done).off("close", done);
    const done = () => {
      detach();
      resume(Effect.void);
    };
    transport.on("drain", done).on("close", done);
    return Effect.sync(detach);
  }).pipe(Effect.timeout("30 seconds"));
  const send = Effect.gen(function* () {
    while (true) {
      const output = yield* Effect.promise(() => terminal.read());
      if (output === null) return;
      yield* writer.write(output);
      if (transport.writableNeedDrain) yield* drained;
      if (disconnected()) return;
    }
  });
  const receive = Effect.gen(function* () {
    while (true) {
      const commands = yield* reader.pull;
      if (disconnected()) return;
      for (const command of commands) if (!terminal.fromViewer(command)) return;
    }
  });
  yield* Effect.raceFirst(send, receive);
});

const terminalAllowed = (scopes: readonly string[]) =>
  scopes.includes(AuthTerminalOperateScope) && scopes.includes(AuthTerminalReadScope);

/** Same scope as opening a screen: reading or writing a device's files operates that device. */
const operateSession = Effect.fn("pac.computerLinkOperateSession")(function* (
  auth: Pick<
    EnvironmentAuth.EnvironmentAuth["Service"],
    "authenticateHttpRequest" | "authenticateWebSocketUpgrade"
  >,
  request: HttpServerRequest.HttpServerRequest,
  credential: "http" | "media",
) {
  const session = yield* (
    credential === "http"
      ? auth.authenticateHttpRequest(request)
      : auth.authenticateWebSocketUpgrade(request, "media")
  ).pipe(
    Effect.mapError((e) =>
      failure(
        EnvironmentAuth.isServerAuthCredentialError(e)
          ? new PacHttpError(401, "unauthorized", "请先连接云电脑。")
          : new PacHttpError(500, "auth_failed", "验证会话失败。"),
      ),
    ),
  );
  if (!session.scopes.includes(AuthOrchestrationOperateScope))
    return yield* Effect.fail(
      failure(new PacHttpError(403, "scope_required", "当前会话没有操作权限。")),
    );
  return session;
});

/** undefined when absent, null when not a whole number. */
const wholeNumber = (value: string | null): number | null | undefined => {
  if (value === null) return undefined;
  return /^\d{1,15}$/u.test(value) ? Number(value) : null;
};

const jsonBody = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json"
    ? Effect.fail(failure(new PacHttpError(415, "invalid_request", "请求必须使用 JSON。")))
    : request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(1024)),
        Effect.mapError(() => failure(new PacHttpError(400, "invalid_json", "请求无效。"))),
      );

export function screenShareRoutes(
  link: ScreenLink,
  auth: Pick<
    EnvironmentAuth.EnvironmentAuth["Service"],
    "authenticateHttpRequest" | "authenticateWebSocketUpgrade"
  >,
  sessions: SessionStore["Service"],
) {
  // Never redeem a screen ticket for a terminal, even when both scopes are granted.
  const tickets = { screen: new ScreenShareTickets(), terminal: new ScreenShareTickets() };
  bindDeviceTickets(sessions, Object.values(tickets));
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  const issue = Effect.fn("pac.issueDeviceTicket")(
    function* (kind: keyof typeof tickets, checkAccess = false) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      if (Option.isNone(url)) return failure(new PacHttpError(400, "bad_request", "无效的请求。"));
      const session = yield* operateSession(auth, request, "http");
      if (checkAccess && !session.scopes.includes(AuthOrchestrationReadScope))
        return failure(new PacHttpError(403, "scope_required", "当前会话没有读取权限。"));
      if (kind === "terminal" && !terminalAllowed(session.scopes))
        return failure(new PacHttpError(403, "scope_required", "当前会话没有终端权限。"));
      const body = yield* jsonBody(request);
      const { slug } = yield* HttpRouter.params;
      let details: Pick<ShareAdmission, "target" | "mode" | "controllerKey" | "options">;
      let opening: PacScreenOpening | undefined;
      if (kind === "terminal") {
        const deviceId = isRecord(body) ? body.deviceId : null;
        if (typeof deviceId !== "string" || !deviceId)
          return failure(new PacHttpError(400, "invalid_device", "请指定要连接的设备。"));
        const target = yield* attempt(() => link.terminalTarget(slug ?? "", deviceId));
        details = { target, mode: "control" };
      } else {
        if (!isRecord(body) || (body.mode !== "view" && body.mode !== "control"))
          return failure(new PacHttpError(400, "invalid_mode", "请选择查看或接管。"));
        const options = yield* Effect.try({ try: () => screenOpenOptions(body), catch: failure });
        const controllerKey = body.hostControllerKey;
        if (controllerKey !== undefined && !isScreenControllerKey(controllerKey))
          return failure(
            new PacHttpError(400, "invalid_controller_key", "控制端公钥无效，请重新打开。"),
          );
        const { deviceId, mode } = body;
        let target: ShareAdmission["target"];
        if (checkAccess) {
          if (!isScreenTargetId(deviceId))
            return failure(new PacHttpError(400, "invalid_device", "请指定要连接的设备。"));
          const checked = yield* attempt(() => link.screenOpening(slug ?? "", deviceId, mode));
          opening = { device: checked.device };
          if (!checked.target) return Response.jsonUnsafe(opening, { headers });
          target = checked.target;
        } else {
          target = yield* attempt(() => link.screenTarget(slug ?? ""));
        }
        if (deviceId !== undefined && deviceId !== target.id)
          return failure(new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。"));
        details = {
          target,
          mode: body.mode,
          options,
          ...(controllerKey === undefined ? {} : { controllerKey }),
        };
      }
      const media = yield* sessions
        .issueWebSocketToken(session.sessionId, { audience: "media", ttl: Duration.seconds(30) })
        .pipe(
          Effect.mapError(() =>
            failure(new PacHttpError(500, "auth_failed", "无法签发设备会话凭据。")),
          ),
        );
      const admission = {
        ...details,
        sessionId: session.sessionId,
        origin: request.headers.origin ?? url.value.origin,
        mediaToken: media.token,
      } satisfies ShareAdmission;
      const reply = yield* Effect.try({
        try: () => tickets[kind].issue(admission),
        catch: failure,
      });
      return Response.jsonUnsafe(
        opening ? { ...opening, canPinDeviceFiles: true, ...reply } : reply,
        {
          headers,
        },
      );
    },
    Effect.catch((response) => Effect.succeed(response)),
  );
  const open = Effect.fn("pac.openDeviceSocket")(
    function* (kind: keyof typeof tickets) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      if (Option.isNone(url) || request.headers.upgrade?.toLowerCase() !== "websocket")
        return failure(new PacHttpError(400, "websocket_required", "需要 WebSocket 连接。"));
      const { slug } = yield* HttpRouter.params;
      const ticket = url.value.searchParams.get("wsTicket") ?? "";
      const origin = request.headers.origin ?? url.value.origin;
      const admission = yield* Effect.try({
        try: () => tickets[kind].lookup(ticket, slug ?? "", origin),
        catch: failure,
      });
      const verified = yield* sessions
        .verifyWebSocketToken(admission.mediaToken)
        .pipe(
          Effect.mapError(() => failure(new PacHttpError(401, "invalid_session", "会话已失效。"))),
        );
      if (
        verified.sessionId !== admission.sessionId ||
        !verified.scopes.includes(AuthOrchestrationOperateScope) ||
        (kind === "terminal" && !terminalAllowed(verified.scopes))
      )
        return failure(new PacHttpError(403, "scope_required", "当前会话没有操作权限。"));
      // A disconnect can invalidate the ticket while its media credential is verified.
      yield* Effect.try({
        try: () => tickets[kind].consume(ticket, slug ?? "", origin),
        catch: failure,
      });
      const serve = kind === "terminal" ? serveTerminalSocket : serveSocket;
      yield* withMediaSession(
        sessions,
        admission.sessionId,
        Effect.scoped(serve(request, link, admission)),
      ).pipe(Effect.ignore);
      return Response.empty();
    },
    Effect.catch((response) => Effect.succeed(response)),
  );
  const directTicket = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    yield* operateSession(auth, request, "http");
    const body = yield* jsonBody(request);
    const { slug } = yield* HttpRouter.params;
    const ticket = yield* attempt(() => link.screenDirectTicket(slug ?? "", body));
    return Response.jsonUnsafe(ticket, { headers });
  }).pipe(Effect.catch((response) => Effect.succeed(response)));
  const fileTarget = Effect.gen(function* () {
    const { slug, deviceId } = yield* HttpRouter.params;
    // Only old endpoints omit the registration. Never turn a malformed ID into a slug lookup.
    if (deviceId !== undefined && !isScreenTargetId(deviceId))
      return yield* Effect.fail(
        failure(new PacHttpError(400, "invalid_argument", "设备 ID 无效。")),
      );
    return { slug: slug ?? "", deviceId };
  });
  // Two windows can share an authenticated session and choose the same filename. A
  // retry, a fresh first chunk or a cancellation must only affect its own transfer.
  const uploadOwner = (session: string, deviceId: string | undefined, query: URLSearchParams) => {
    const ids = query.getAll("uploadId");
    if (deviceId === undefined && !ids.length) return session;
    if (deviceId && ids.length === 1 && /^[a-f0-9]{32}$/u.test(ids[0]!))
      return JSON.stringify([session, ids[0]]);
    return null;
  };
  const browse = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    yield* operateSession(auth, request, "http");
    const url = requestUrl(request);
    if (Option.isNone(url)) return failure(new PacHttpError(400, "bad_request", "无效的请求。"));
    const { slug, deviceId } = yield* fileTarget;
    const directory = yield* attempt(() =>
      link.browse(slug, url.value.searchParams.get("path") ?? undefined, deviceId),
    );
    return Response.jsonUnsafe(directory, { headers });
  }).pipe(Effect.catch((response) => Effect.succeed(response)));
  const downloadsDir = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    yield* operateSession(auth, request, "media");
    const { slug, deviceId } = yield* fileTarget;
    return Response.jsonUnsafe(yield* attempt(() => link.downloadsDir(slug, deviceId)), {
      headers,
    });
  }).pipe(Effect.catch((response) => Effect.succeed(response)));
  const download = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return failure(new PacHttpError(400, "bad_request", "无效的请求。"));
    yield* operateSession(auth, request, "media");
    const { slug, deviceId } = yield* fileTarget;
    const query = url.value.searchParams;
    const prefix = query.get("prefix");
    const total = wholeNumber(query.get("total"));
    let checkpoint: PacDeviceDownloadCheckpoint | undefined;
    if (prefix !== null || total !== undefined) {
      const match = /^bytes=([1-9]\d{0,14})-$/u.exec(request.headers.range ?? "");
      const offset = Number(match?.[1]);
      if (
        !deviceId ||
        !match ||
        !total ||
        offset >= total ||
        !prefix ||
        !/^[a-f0-9]{64}$/u.test(prefix)
      )
        return failure(new PacHttpError(400, "invalid_argument", "下载断点无效。"));
      checkpoint = { offset, total, prefix };
    }
    const file = yield* attempt((signal) =>
      link.downloadFile(slug, query.get("path") ?? "", deviceId, checkpoint, signal),
    );
    return Response.fromWeb(
      new globalThis.Response(file.body, {
        status: checkpoint ? 206 : 200,
        headers: {
          ...headers,
          "content-type": "application/octet-stream",
          "content-length": String(file.size - (checkpoint?.offset ?? 0)),
          ...(checkpoint
            ? { "content-range": `bytes ${checkpoint.offset}-${file.size - 1}/${file.size}` }
            : {}),
          "content-disposition": contentDisposition(file.name),
          "x-content-type-options": "nosniff",
        },
      }),
    );
  }).pipe(Effect.catch((response) => Effect.succeed(response)));
  const upload = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return failure(new PacHttpError(400, "bad_request", "无效的请求。"));
    const session = yield* operateSession(auth, request, "http");
    const query = url.value.searchParams;
    const overwrite = query.get("overwrite") ?? "0";
    if (overwrite !== "0" && overwrite !== "1")
      return failure(new PacHttpError(400, "invalid_argument", "overwrite 要是 0 或 1。"));
    const offset = wholeNumber(query.get("offset"));
    const total = wholeNumber(query.get("total"));
    const declared = wholeNumber(request.headers["content-length"] ?? null);
    if (offset === null || total === null || declared === null)
      return failure(
        new PacHttpError(400, "invalid_argument", "offset、total 要是不小于 0 的整数。"),
      );
    const { slug, deviceId } = yield* fileTarget;
    const owner = uploadOwner(session.sessionId, deviceId, query);
    if (!owner) return failure(new PacHttpError(400, "invalid_argument", "上传 ID 无效。"));
    // The body goes to the device as it arrives; it is never buffered or written here.
    const body = NodeRequest.toIncomingMessage(request);
    const result = yield* attempt(() =>
      link.uploadFile(slug, query.get("path") ?? "", body, {
        ...(deviceId === undefined ? {} : { deviceId }),
        overwrite: overwrite === "1",
        owner,
        ...(offset === undefined ? {} : { offset }),
        ...(total === undefined ? {} : { total }),
        ...(declared === undefined ? {} : { declared }),
      }),
    );
    return Response.jsonUnsafe(result, { headers });
  }).pipe(Effect.catch((response) => Effect.succeed(response)));
  const cancelUpload = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return failure(new PacHttpError(400, "bad_request", "无效的请求。"));
    const session = yield* operateSession(auth, request, "http");
    const { slug, deviceId } = yield* fileTarget;
    const owner = uploadOwner(session.sessionId, deviceId, url.value.searchParams);
    if (!owner) return failure(new PacHttpError(400, "invalid_argument", "上传 ID 无效。"));
    const result = yield* attempt(() =>
      link.cancelUpload(slug, url.value.searchParams.get("path") ?? "", owner, deviceId),
    );
    return Response.jsonUnsafe(result, { headers });
  }).pipe(Effect.catch((response) => Effect.succeed(response)));
  return Layer.mergeAll(
    HttpRouter.add("POST", COMPUTER_LINK.screenTicket, issue("screen")),
    HttpRouter.add("POST", COMPUTER_LINK.screenOpen, issue("screen", true)),
    HttpRouter.add("GET", COMPUTER_LINK.screenSocket, open("screen")),
    HttpRouter.add("POST", COMPUTER_LINK.terminalTicket, issue("terminal")),
    HttpRouter.add("GET", COMPUTER_LINK.terminalSocket, open("terminal")),
    HttpRouter.add("POST", COMPUTER_LINK.screenDirectTicket, directTicket),
    HttpRouter.add("GET", COMPUTER_LINK.boundBrowse, browse),
    HttpRouter.add("GET", COMPUTER_LINK.boundDownloadsDir, downloadsDir),
    HttpRouter.add("GET", COMPUTER_LINK.boundFiles, download),
    HttpRouter.add("PUT", COMPUTER_LINK.boundFiles, upload),
    HttpRouter.add("DELETE", COMPUTER_LINK.boundFiles, cancelUpload),
    HttpRouter.add("GET", COMPUTER_LINK.downloadsDir, downloadsDir),
    HttpRouter.add("GET", COMPUTER_LINK.files, download),
    HttpRouter.add("PUT", COMPUTER_LINK.files, upload),
    HttpRouter.add("DELETE", COMPUTER_LINK.files, cancelUpload),
  );
}
