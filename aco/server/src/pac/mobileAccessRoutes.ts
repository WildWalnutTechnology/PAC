import { MOBILE_ACCESS } from "@t3tools/pac-contracts";
import { isRecord } from "@t3tools/pac-aco-runtime/util.ts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as MobileAccess from "./mobileAccessService.ts";

const statuses = {
  invalid_request: 400,
  invalid_registration: 400,
  scope_required: 403,
  login_revoked: 403,
  device_changed: 409,
  still_authorized: 409,
  mobile_access_failed: 500,
} as const;
const noStore = { "cache-control": "no-store" };
const problem = ({ code }: MobileAccess.MobileAccessError) =>
  Response.jsonUnsafe(
    { code, message: code },
    {
      status: statuses[code],
      headers: code === "login_revoked" ? { ...noStore, "x-pac-mobile-revoked": "1" } : noStore,
    },
  );

export function mobileExchange(
  mobile: Option.Option<MobileAccess.MobileAccess["Service"]>,
  request: HttpServerRequest.HttpServerRequest,
  exchange: ReturnType<
    EnvironmentAuth.EnvironmentAuth["Service"]["exchangeBootstrapCredentialForAccessToken"]
  >,
  proof: boolean,
) {
  const login = request.headers["x-pac-mobile-login"];
  if (login === undefined || proof || Option.isNone(mobile)) return exchange;
  return mobile.value
    .exchange(login, exchange)
    .pipe(Effect.catchTags({ MobileAccessError: (cause) => Effect.succeed(problem(cause)) }));
}

const readBody = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json"
    ? Effect.succeed(null)
    : request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(8192)),
        Effect.orElseSucceed(() => null),
      );

export const mobileAccessRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const service = yield* MobileAccess.MobileAccess;
    const handle = Effect.fnUntraced(
      function* (operation: keyof typeof MOBILE_ACCESS) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (operation === "check") {
          const body = yield* readBody(request);
          yield* service.check(isRecord(body) ? body.loginId : null);
        } else {
          const caller = yield* auth
            .authenticateHttpRequest(request)
            .pipe(Effect.orElseSucceed(() => null));
          if (!caller)
            return Response.jsonUnsafe(
              { code: "unauthorized", message: "unauthorized" },
              { status: 401 },
            );
          if (operation === "list")
            return Response.jsonUnsafe(yield* service.list(caller), { headers: noStore });
          yield* service[operation](caller, yield* readBody(request));
        }
        return Response.jsonUnsafe({ ok: true }, { headers: noStore });
      },
      Effect.catch((cause) => Effect.succeed(problem(cause))),
    );
    return Layer.mergeAll(
      HttpRouter.add("GET", MOBILE_ACCESS.list, handle("list")),
      HttpRouter.add("POST", MOBILE_ACCESS.check, handle("check")),
      HttpRouter.add("POST", MOBILE_ACCESS.register, handle("register")),
      HttpRouter.add("POST", MOBILE_ACCESS.manage, handle("manage")),
    );
  }),
).pipe(Layer.provide(MobileAccess.layer));
