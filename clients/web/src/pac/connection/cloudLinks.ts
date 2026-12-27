import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import { type EnvironmentId, PeerLinkError } from "@t3tools/contracts";
import { COMPUTER_LINK, pacCloudLinkTarget } from "@t3tools/pac-contracts";
import * as Option from "effect/Option";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";

import { pacBridge, readPacSnapshot } from "../account/pacAccountState";
import { m } from "../messages";
import { pacApiFor } from "../usePacApi";
import { cloudComputerIds, cloudLinkToAuthorize, withCloudLinkAddresses } from "./cloudLinks.logic";
import { mainProcessErrorText } from "./computerSync.logic";

function accountComputers(): ReadonlyMap<string, string> {
  const all: ReadonlyMap<
    EnvironmentId,
    Pick<EnvironmentPresentation, "entry">
  > = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const saved = [...all].flatMap(([environmentId, { entry }]) => {
    const profile = Option.getOrNull(entry.profile);
    return profile?._tag === "SshConnectionProfile"
      ? [{ environmentId, alias: profile.target.alias }]
      : [];
  });
  return cloudComputerIds(saved, readPacSnapshot()?.computers ?? []);
}

/** An older App cannot authorize, so it keeps asking for an address as before. */
const canAuthorize = () => pacBridge()?.setComputerLink !== undefined;

/** Machines as a link picker shows them, with the account address of the user's cloud computers. */
export function offerCloudLinks<
  T extends { readonly environmentId: EnvironmentId; readonly urls: ReadonlyArray<string> },
>(sourceId: EnvironmentId, machines: ReadonlyArray<T>): ReadonlyArray<T> {
  return canAuthorize() ? withCloudLinkAddresses(machines, sourceId, accountComputers()) : machines;
}

/** Addresses worth showing: the account one means nothing to a person. */
export const readableLinkUrls = (urls: ReadonlyArray<string>) =>
  urls.filter((url) => pacCloudLinkTarget(url) === undefined);

/** Has a computer hear of the change now instead of at its next minute. */
const refresh = (environmentId: EnvironmentId | null) =>
  environmentId === null
    ? undefined
    : pacApiFor(environmentId)
        ?.get(COMPUTER_LINK.state, {
          query: { refresh: 1 },
          signal: AbortSignal.timeout(15_000),
        })
        .catch(() => undefined);

const NOT_AUTHORIZED = msg("Check your internet connection and PAC account.");

const refused = (message: string) => new PeerLinkError({ reason: "unreachable", message });

/**
 * Called with the user's click, right before `sourceId` links to `urls`: lets it reach the cloud
 * computer they name. Resolves to why it cannot, or null when there is nothing in the way.
 */
export async function authorizeCloudLink(
  sourceId: EnvironmentId,
  urls: ReadonlyArray<string>,
): Promise<PeerLinkError | null> {
  const wanted = cloudLinkToAuthorize(urls, sourceId, accountComputers());
  if (wanted === null) return null;
  const setComputerLink = pacBridge()?.setComputerLink;
  if (setComputerLink === undefined || wanted.source === null || wanted.target === null) {
    return wanted.onlyWay ? refused(m(NOT_AUTHORIZED)) : null;
  }
  try {
    await setComputerLink(wanted.source, wanted.target, true);
  } catch (cause) {
    if (!wanted.onlyWay) return null;
    return refused(mainProcessErrorText(cause) ?? m(NOT_AUTHORIZED));
  }
  // The target first: it has to know the source's key before the source connects.
  await refresh(wanted.targetEnvironmentId as EnvironmentId | null);
  await refresh(sourceId);
  return null;
}

/**
 * Takes the authorization back with the owner's own session, after a link is forgotten. The
 * source gives it up by itself too; this also holds for one that does not cooperate.
 */
export async function revokeCloudLink(
  sourceId: EnvironmentId,
  urls: ReadonlyArray<string>,
): Promise<void> {
  const wanted = cloudLinkToAuthorize(urls, sourceId, accountComputers());
  if (!wanted?.source || !wanted.target) return;
  await pacBridge()?.setComputerLink?.(wanted.source, wanted.target, false);
  await Promise.all([refresh(sourceId), refresh(wanted.targetEnvironmentId as EnvironmentId)]);
}
