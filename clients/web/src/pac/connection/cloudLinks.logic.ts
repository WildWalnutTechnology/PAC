/**
 * 同账号云电脑互联, on the App side: which address a card offers for another cloud computer of the
 * account, and which authorization that address needs before the link is made.
 */
import type { PacComputer } from "@t3tools/pac-bridge";
import { pacCloudLinkTarget, pacCloudLinkUrl } from "@t3tools/pac-contracts";

export type AccountComputer = Pick<PacComputer, "id"> & {
  readonly target: Pick<PacComputer["target"], "alias">;
};

/** The account computer saved under each SSH alias, by environment. */
export function cloudComputerIds(
  saved: ReadonlyArray<{ readonly environmentId: string; readonly alias: string }>,
  computers: ReadonlyArray<AccountComputer>,
): ReadonlyMap<string, string> {
  const byAlias = new Map(computers.map((computer) => [computer.target.alias, computer.id]));
  return new Map(
    saved.flatMap(({ environmentId, alias }) => {
      const id = byAlias.get(alias);
      return id?.startsWith("server-") ? [[environmentId, id] as const] : [];
    }),
  );
}

/** Puts the account address first for every machine that, like the source, is a cloud computer of it. */
export function withCloudLinkAddresses<
  T extends { readonly environmentId: string; readonly urls: ReadonlyArray<string> },
>(
  machines: ReadonlyArray<T>,
  sourceId: string,
  computers: ReadonlyMap<string, string>,
): ReadonlyArray<T> {
  if (!computers.has(sourceId)) return machines;
  return machines.map((machine) => {
    const id = computers.get(machine.environmentId);
    if (id === undefined || machine.environmentId === sourceId) return machine;
    const url = pacCloudLinkUrl(id);
    return machine.urls.includes(url) ? machine : { ...machine, urls: [url, ...machine.urls] };
  });
}

/** What the user's click authorizes: the source and target computers `urls` name, or null. */
export function cloudLinkToAuthorize(
  urls: ReadonlyArray<string>,
  sourceId: string,
  computers: ReadonlyMap<string, string>,
) {
  const target = urls.map(pacCloudLinkTarget).find((id) => id !== undefined);
  if (target === undefined) return null;
  const targetEntry = [...computers].find(([, id]) => id.toLowerCase() === target);
  return {
    source: computers.get(sourceId) ?? null,
    target: targetEntry?.[1] ?? null,
    targetEnvironmentId: targetEntry?.[0] ?? null,
    /** Another address may still work when the account refuses this one. */
    onlyWay: urls.every((url) => pacCloudLinkTarget(url) !== undefined),
  };
}
