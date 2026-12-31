/**
 * 同账号云电脑互联 uses the server's peer links. A linked cloud computer of the same account is known by
 * `pacCloudLinkUrl`, which no resolver answers; the PAC runtime opens it on a loopback port over
 * ssh through the account network. Its credentials so never cross a network unencrypted.
 */
import { PeerLinkError } from "@t3tools/contracts";
import { type PacAccountCloudComputer, pacCloudLinkTarget } from "@t3tools/pac-contracts";
import type { ComputerLinkService } from "@t3tools/pac-aco-runtime/computer-link/service.ts";
import * as Effect from "effect/Effect";

type CloudLinks = Pick<ComputerLinkService, "openCloudLink" | "closeCloudLink" | "cloudComputers">;

let current: (() => CloudLinks | undefined) | undefined;
/** Loopback origins that lead to another computer, which takes longer to answer than this one. */
const dialed = new Set<string>();

/** Set while the PAC runtime runs (./index.ts); returns how to take it back. */
export function providePacCloudLinks(source: () => CloudLinks | undefined): () => void {
  current = source;
  return () => {
    if (current === source) current = undefined;
  };
}

export const isPacCloudLink = (url: string): boolean => pacCloudLinkTarget(url) !== undefined;
export const isDialedPacCloudLink = (origin: string): boolean => dialed.has(origin);

/** The address to connect to for `origin`: itself, or where the account network reaches it. */
export const dialPacCloudLink = (origin: string): Effect.Effect<string, PeerLinkError> => {
  const target = pacCloudLinkTarget(origin);
  if (target === undefined) return Effect.succeed(origin);
  return Effect.tryPromise({
    try: async () => {
      const links = current?.();
      if (!links) throw new Error("这台机器没有接入 PAC 账户，不能和云电脑互联。");
      const address = await links.openCloudLink(target);
      dialed.add(address);
      return address;
    },
    catch: (cause) =>
      new PeerLinkError({
        reason: "unreachable",
        message: cause instanceof Error ? cause.message : "连不上这台云电脑。",
      }),
  });
};

/** After an unlink: gives up this computer's way to the ones `urls` name. */
export const closePacCloudLinks = (urls: ReadonlyArray<string>): Effect.Effect<void> =>
  Effect.forEach(
    urls.flatMap((url) => pacCloudLinkTarget(url) ?? []),
    (target) => Effect.promise(async () => current?.()?.closeCloudLink(target)),
    { discard: true },
  ).pipe(Effect.ignoreCause({ log: true }));

const STATUS = {
  unsupported: "needs_update",
  "relay-only": "relay_only",
  "self-relay-only": "this_computer_relay_only",
} as const satisfies Record<NonNullable<PacAccountCloudComputer["unavailable"]>, string>;

/** The account's other cloud computers that `linkedUrls` do not reach; undefined when unknown. */
export function unlinkedPacCloudComputers(linkedUrls: ReadonlyArray<string>) {
  const linked = new Set(linkedUrls.map(pacCloudLinkTarget));
  return current?.()
    ?.cloudComputers()
    ?.filter(({ id }) => !linked.has(id.toLowerCase()))
    .map(({ name, online, unavailable }) => ({
      label: name,
      online,
      status: unavailable === null ? ("not_authorized" as const) : STATUS[unavailable],
    }));
}
