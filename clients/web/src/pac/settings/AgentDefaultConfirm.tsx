import { trackScopedSubmission } from "../submissionAnalytics";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import * as Equal from "effect/Equal";
import { InfoIcon, WalletIcon } from "lucide-react";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { getClientSettings, mergeEnvironmentSettings } from "~/hooks/useSettings";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { captureThreadWorkspace } from "../workspace/threadUndo";
import { addWorkspaceToast } from "../workspace/workspaceToast";
import { pacModelPriceFor, usePacModelPrices } from "../modelPricing";
import {
  agentDefaults,
  type AgentDefaultChange,
  type AgentDefaultInfo,
  type AgentDefaultPlan,
} from "./agentDefault.logic";
import { PillButton } from "./ui";

export function billable(info: AgentDefaultInfo | null) {
  const kind = info?.billing?.kind;
  return kind === "api" || kind === "pac" || kind === "gateway" || kind === "per-model";
}

function charges(info: AgentDefaultInfo, gt: ReturnType<typeof useGT>) {
  switch (info.billing?.kind) {
    case "subscription":
      return gt`Requests use this account’s subscription allowance.`;
    case "pac":
      return gt`Charges use your shared PAC credit. Other computers share this balance.`;
    case "api":
      return gt`API requests may incur additional charges.`;
    case "gateway":
      return gt`Requests go to this gateway. Check pricing and data handling with its administrator.`;
    case "per-model":
      return gt`Charges depend on the provider for this model. Check its rates before sending a message.`;
    default:
      return gt`Check the plan and billing with your provider before sending a message.`;
  }
}

export function AgentChargeNote({ info, backup }: { info: AgentDefaultInfo; backup: boolean }) {
  const gt = useGT();
  const Icon = billable(info) ? WalletIcon : InfoIcon;
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-foreground/4 px-3.5 py-3 text-pac-sm leading-5 text-muted-foreground">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {backup ? gt`When the fallback is used, this billing method applies.` : null}{" "}
        {charges(info, gt)}
      </span>
    </div>
  );
}

export function defaultDescription(info: AgentDefaultInfo | null) {
  return (
    info &&
    [info.name, info.identity, info.billing?.label, info.billing?.endpoint]
      .filter(Boolean)
      .join(" · ")
  );
}

export function AgentDefaultConfirm({
  environmentId,
  computer,
  change,
  plan,
  onClose,
}: {
  environmentId: EnvironmentId;
  computer: string;
  change: AgentDefaultChange;
  plan: AgentDefaultPlan;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const { target, automatic, primary, fallback, clearDuplicate } = plan;
  const backup = plan.key === "fallbackModelSelection";
  const remove = backup && !target;
  const paid = billable(target);
  const prices = usePacModelPrices(target?.billing?.kind === "pac");
  const price = target ? pacModelPriceFor(prices, target.value.model) : undefined;
  const unavailable = price && !price.usdPerMillion ? gt`This model is paused.` : plan.problem;
  const title = remove
    ? gt`Remove the fallback model?`
    : automatic
      ? gt`Restore automatic selection?`
      : backup
        ? gt`Set the fallback model?`
        : gt`Set the default model for new chats?`;
  const submit = remove
    ? gt`Remove fallback model`
    : automatic
      ? paid
        ? gt`Confirm billing and restore automatic selection`
        : gt`Restore automatic selection`
      : backup
        ? paid
          ? gt`Confirm billing and set fallback`
          : gt`Set as fallback`
        : paid
          ? gt`Confirm billing and set default`
          : gt`Set as default`;
  const scope = remove
    ? gt`When the default reaches its limit, new chats will no longer switch to this fallback.`
    : backup
      ? gt`A new chat can use this fallback only if you did not choose a model, the default has reached its limit and the project permits this connection.`
      : automatic
        ? gt`New chats on this computer will use automatic selection. The actual model can change with the available connections and project settings.`
        : gt`Applies to new chats on this computer that follow the default. Project settings and explicit choices take priority.`;
  const impact = automatic
    ? gt`Automations without a project default may need an explicit model. Existing chats keep their selected model.`
    : gt`This can also affect new chats started by automations. Existing chats keep their selected model.`;
  const before = backup ? fallback : primary;
  const rows = [
    [gt`Computer`, computer],
    [
      backup
        ? gt`Current fallback`
        : plan.wasAutomatic
          ? gt`Current automatic choice`
          : gt`Current default`,
      defaultDescription(before) ?? gt`Not set`,
    ],
    [automatic ? gt`Expected automatic choice` : gt`Change to`, target?.name],
    [
      gt`Connection method`,
      target?.billing?.kind === "per-model" ? gt`Varies by model` : target?.billing?.label,
    ],
    [
      gt`Account or source`,
      [target?.identity, target?.billing?.service ?? target?.billing?.detail]
        .filter(Boolean)
        .join(" · "),
    ],
  ];
  const confirm = async (requestedAt: number) => {
    if (pending.current || unavailable) return;
    const inWorkspace = captureThreadWorkspace();
    const live = readEnvironment(environmentId);
    const providers = readEnvironmentProviders(environmentId);
    const config = live?.serverConfig;
    const changed = gt`The connection, model or permissions changed. Close this dialog and check the settings again.`;
    if (
      !inWorkspace({ environmentId }) ||
      !config ||
      !providers ||
      live.connection.phase !== "connected" ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
    ) {
      setError(changed);
      return;
    }
    const actual = agentDefaults(
      mergeEnvironmentSettings(config.settings, getClientSettings()),
      providers,
      config.managedPolicy,
      requestedAt,
      m,
    ).plan(change);
    // A server refresh can replace a login or change the automatic choice under an open dialog.
    if (actual.problem || !Equal.equals(plan, actual)) {
      setError(actual.problem ?? changed);
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    await savePlan(inWorkspace).finally(() => {
      pending.current = false;
      setBusy(false);
    });
  };

  const savePlan = async (inWorkspace: ReturnType<typeof captureThreadWorkspace>) => {
    const failed = gt`Could not confirm that the changes were saved. Check the connection and try again.`;
    try {
      const confirmed = await trackScopedSubmission(
        environmentId,
        "agent_default_set",
        async () => {
          const result = await save({ environmentId, input: { patch: plan.patch } });
          return (
            result._tag === "Success" &&
            Equal.equals(result.value[plan.key], change.value) &&
            (!clearDuplicate || result.value.fallbackModelSelection === null)
          );
        },
        Boolean,
      );
      if (!inWorkspace({ environmentId })) return;
      if (!confirmed) {
        setError(failed);
        return;
      }
      onClose();
      addWorkspaceToast({
        type: "success",
        title: remove
          ? gt`Fallback model removed`
          : automatic
            ? gt`Automatic selection restored`
            : backup
              ? gt`Fallback model saved`
              : gt`Default model saved`,
      });
    } catch {
      setError(failed);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup data-pac-task-dialog="" className="max-w-[460px]" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2.5 rounded-xl bg-foreground/4 p-4 text-pac-sm leading-5 wrap-anywhere">
            {rows.map(
              ([key, value]) =>
                value && (
                  <div key={key} className="contents">
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd dir="auto" className="text-end font-medium">
                      {value}
                    </dd>
                  </div>
                ),
            )}
          </dl>
          <p className="text-pac-sm leading-5 text-muted-foreground">
            {scope} {impact}
          </p>
          {target && <AgentChargeNote info={target} backup={false} />}
          {target?.custom && (
            <p className="text-pac-sm text-pac-warn-text">{gt`The provider has not verified this custom model. Check the model ID before using it.`}</p>
          )}
          {!backup && fallback && (
            <p className="text-pac-sm leading-5 wrap-anywhere">
              {clearDuplicate
                ? gt`The fallback matches the new default and will be removed in the same change.`
                : gt`Keep the current fallback, ${{ model: defaultDescription(fallback) }}.`}{" "}
              {!clearDuplicate &&
                billable(fallback) &&
                gt`Automatic use may incur additional charges.`}
            </p>
          )}
          {backup &&
            target &&
            primary &&
            (target.value.instanceId === primary.value.instanceId ||
              (target.usesLogin &&
                primary.usesLogin &&
                (target.auth?.credentialScope?.includes(primary.value.instanceId) ||
                  primary.auth?.credentialScope?.includes(target.value.instanceId))) ||
              (target.auth?.profileId &&
                target.driver === primary.driver &&
                target.auth.profileId === primary.auth?.profileId)) && (
              <p className="text-pac-sm text-muted-foreground">{gt`These models may share an allowance. If both reach their limit, the fallback cannot run.`}</p>
            )}
          {unavailable || error ? (
            <p role="alert" className="text-pac-sm text-destructive">
              {unavailable || error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <PillButton tone="ghost" disabled={busy} onClick={onClose}>{gt`Cancel`}</PillButton>
          <PillButton
            tone="primary"
            disabled={busy || !!unavailable}
            onClick={() => void confirm(Date.now())}
          >
            {busy ? gt`Saving…` : submit}
          </PillButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
