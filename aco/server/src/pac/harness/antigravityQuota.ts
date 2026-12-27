// oxlint-disable effecttsgo/node-builtin-import -- agy usage needs a temporary home with a directory junction on Windows.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type {
  ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import {
  makeUnavailableUsageLimits,
  resolveUsageLimitsAfterProbe,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal("SUCCESS"),
      command: Schema.Struct({
        name: Schema.Literal("usage"),
        data: Schema.Struct({
          groups: Schema.Array(
            Schema.Struct({
              name: Schema.NonEmptyString,
              description: Schema.optional(Schema.String),
              buckets: Schema.Array(
                Schema.Struct({
                  id: Schema.NonEmptyString,
                  name: Schema.NonEmptyString,
                  window: Schema.String,
                  remaining_fraction: Schema.Number.check(
                    Schema.isBetween({ minimum: 0, maximum: 1 }),
                  ),
                  reset_time: Schema.optional(Schema.NullOr(Schema.String)),
                }),
              ),
            }),
          ),
        }),
      }),
    }),
  ),
);

export function parseAntigravityQuota(
  raw: string,
  checkedAt: string,
  models: ServerProvider["models"],
): ServerProviderUsageLimits {
  const { groups } = decode(raw).command.data;
  const windows = groups.flatMap((group) => {
    // The CLI names the models in prose. An unrecognized group can still be displayed,
    // but must never mark another group's models as out of quota.
    const listed = /^Models within this group:\s*(.+)$/i.exec(group.description ?? "")?.[1];
    const names = new Set(
      listed
        ?.toLowerCase()
        .split(",")
        .map((name) => name.trim()),
    );
    const matches = (label: string | undefined) => {
      if (!label) return false;
      const name = label.trim().toLowerCase();
      return names.has(name) || names.has(name.replace(/\s+\((?:high|medium|low)\)$/, ""));
    };
    const modelIds = models
      .filter((model) => matches(model.name) || matches(model.shortName) || matches(model.slug))
      .map((model) => model.slug);
    return group.buckets.map((bucket): ServerProviderUsageWindow => {
      const reset = Date.parse(bucket.reset_time ?? "");
      const kind =
        bucket.window === "5h" ? "session" : bucket.window === "weekly" ? "weekly" : "other";
      return {
        id: bucket.id,
        label: `${group.name} · ${bucket.name}`,
        kind,
        modelIds,
        usedPercent: 100 * (1 - bucket.remaining_fraction),
        ...(kind === "session"
          ? { windowDurationMins: 300 }
          : kind === "weekly"
            ? { windowDurationMins: 10080 }
            : {}),
        ...(reset > 0 ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(reset)) } : {}),
      };
    });
  });
  return { checkedAt, windows };
}

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
async function readAntigravityQuota(
  executable: string,
  profile: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const accountDir = NodePath.join(profile, "antigravity-acp");
  await NodeFSP.access(NodePath.join(accountDir, "antigravity-oauth-token"));
  // usage ignores GEMINI_HOME and ACP's --app-data-dir. Resolve only this instance's file-backed login.
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pac-agy-usage-"));
  try {
    const gemini = NodePath.join(home, ".gemini");
    await NodeFSP.mkdir(gemini);
    await NodeFSP.symlink(accountDir, NodePath.join(gemini, "antigravity-cli"), "junction");
    const { stdout } = await exec(executable, ["usage", "--json"], {
      env: {
        ...Object.fromEntries(
          Object.entries(env).filter(([key]) =>
            /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_.*|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_(?:FILE|DIR)|REQUESTS_CA_BUNDLE|LD_LIBRARY_PATH)$/i.test(
              key,
            ),
          ),
        ),
        HOME: home,
        USERPROFILE: home,
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true",
        SSH_CONNECTION: env.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
      },
      signal,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
    return stdout;
  } finally {
    await NodeFSP.rm(home, { recursive: true, force: true });
  }
}

export function makeAntigravityQuota<E>(
  executable: Effect.Effect<{ readonly executablePath: string }, E>,
  profile: string,
  env: NodeJS.ProcessEnv,
) {
  const probe = executable.pipe(
    Effect.flatMap(({ executablePath }) =>
      Effect.tryPromise({
        try: (signal) => readAntigravityQuota(executablePath, profile, env, signal),
        catch: () => "quota-command-failed" as const,
      }),
    ),
  );
  let quota: ServerProviderUsageLimits | undefined;
  let generation = 0;
  const clear = Effect.sync(() => {
    generation++;
    quota = undefined;
  });
  const attach = (snapshot: ServerProvider): ServerProvider =>
    quota && snapshot.enabled && snapshot.installed && snapshot.auth.status !== "unauthenticated"
      ? { ...snapshot, usageLimits: quota }
      : snapshot;

  const wrap = (snapshot: ManagedServerProvider): ManagedServerProvider => ({
    ...snapshot,
    getSnapshot: Effect.map(snapshot.getSnapshot, attach),
    refresh: Effect.map(snapshot.refresh, attach),
    streamChanges: Stream.map(snapshot.streamChanges, attach),
    refreshUsage: Effect.fn("refreshUsage")(function* (options) {
      if (snapshot.refreshUsage) yield* snapshot.refreshUsage(options);
      const current = yield* snapshot.getSnapshot;
      if (!current.enabled || !current.installed || current.auth.status === "unauthenticated")
        return;
      if (current.usageLimits?.windows?.length) {
        yield* clear;
        return;
      }
      const request = ++generation;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const next = yield* probe.pipe(
        Effect.flatMap((raw) =>
          Effect.try({
            try: () => parseAntigravityQuota(raw, checkedAt, current.models),
            catch: () => "invalid-quota-report" as const,
          }),
        ),
        Effect.orElseSucceed(() =>
          makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" }),
        ),
      );
      if (generation === request)
        quota = resolveUsageLimitsAfterProbe({ published: quota, probed: next });
    }),
  });
  return { clear, attach, wrap };
}
