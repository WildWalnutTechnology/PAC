import type { ServerProvider, ServerSettings } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { RedactedSensitiveText } from "~/components/settings/RedactedSensitiveText";

import {
  agentAccess,
  isDefaultAccount,
  sharedSignIns,
  type AgentAccessKind,
} from "./agentAccounts.logic";
import { agentBrand } from "./agentTargets.logic";
import { MiniBadge } from "./ui";

interface AgentAccessProps {
  readonly provider: ServerProvider;
  readonly providers: readonly ServerProvider[];
  readonly instances: ServerSettings["providerInstances"] | undefined;
}

function accessLabel(kind: AgentAccessKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "subscription":
      return gt({ context: "how an Agent account is billed" })`Subscription`;
    case "console":
      return gt`Account · billed per API use`;
    case "key":
      return gt({ context: "how an Agent account is billed" })`API key`;
    case "api":
      return gt`Billed per API use`;
    case "cloud":
      return gt({ context: "how an Agent account is billed" })`Cloud platform`;
    case "endpoint":
      return gt`Custom address`;
    case "router":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
      return "PAC Router";
    case "account":
      return gt({ context: "how an Agent signs in" })`Account`;
  }
}

/** What the account bills to and whose it is: "Subscription  Claude Team · name@example.com". */
export function AgentAccessSummary({ provider, instances }: AgentAccessProps) {
  const gt = useGT();
  const access = agentAccess(provider, instances?.[provider.instanceId]);
  const email =
    provider.auth.status === "authenticated" && access?.kind !== "key"
      ? provider.auth.email?.trim()
      : undefined;
  if (!access) return null;
  return (
    <>
      <MiniBadge>{accessLabel(access.kind, gt)}</MiniBadge>
      {access.detail && (
        // Plan and platform names stay as the service writes them.
        <span>{access.detail === "Google account" ? gt`Google account` : access.detail}</span>
      )}
      {email && (
        <RedactedSensitiveText
          key={email}
          value={email}
          ariaLabel={gt`Toggle account email visibility`}
          revealTooltip={gt`Click to reveal email`}
          hideTooltip={gt`Click to hide email`}
          className="max-w-full truncate"
        />
      )}
    </>
  );
}

/** The account's name where its Agent is already named, as in a list under "Claude". */
export function accountName(provider: ServerProvider, gt: ReturnType<typeof useGT>): string {
  const label = provider.displayName?.trim();
  if (label && label !== agentBrand(provider)) return label;
  return isDefaultAccount(provider)
    ? gt({ context: "the account an Agent uses when none was added" })`Default account`
    : provider.instanceId;
}

/** The accounts that sign in and out together with this one, by name; null when it stands alone. */
export function sharedSignInNames(
  { provider, providers, instances }: AgentAccessProps,
  gt: ReturnType<typeof useGT>,
) {
  const others = sharedSignIns(
    provider,
    providers.filter((item) => item.enabled && item.status !== "disabled"),
    instances,
  );
  return others.map((item) => accountName(item, gt)).join(", ") || null;
}
