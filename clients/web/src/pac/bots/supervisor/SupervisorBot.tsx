import type { SupervisorConversation } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { PacPageFrame, PacPageMessage } from "../../PacPageFrame";
import type { PacApi } from "../../api";
import { usePacApi } from "../../usePacApi";
import { OpenMausHome } from "../OpenMausHome";
import { SupervisorPlanPanel } from "./SupervisorPlanPanel";
import { SupervisorHeader, type SupervisorSidebarProps } from "../../space/SupervisorButton";
import {
  clearCachedSupervisorConversation,
  openSupervisorConversation,
  readCachedSupervisorConversation,
  useSupervisor,
} from "./useSupervisor";

export function SupervisorBot({ botId, projectId }: { botId: string; projectId: string }) {
  const api = usePacApi();
  const state = useSupervisor(api, projectId, botId);
  return <SupervisorConversationView api={api} botId={botId} projectId={projectId} state={state} />;
}

export function SupervisorConversationView({
  botId,
  projectId,
  api,
  state,
  sidebar,
}: {
  botId: string;
  projectId: string;
  api: PacApi | null;
  state: ReturnType<typeof useSupervisor>;
  sidebar?: SupervisorSidebarProps;
}) {
  const gt = useGT();
  const lead = state.data?.leadId === botId;
  const supported = state.data?.workspaceConversation === true;
  const sandboxError = lead && state.data?.sandboxError;
  const thread = state.data?.thread;
  const cacheKey = JSON.stringify([projectId, botId, thread]);
  const cached = readCachedSupervisorConversation(api, projectId, botId);

  const [resolved, setResolved] = useState<{
    readonly api: PacApi | null;
    readonly key: string;
    readonly value: SupervisorConversation | null;
  }>();
  const candidate =
    cached ??
    (resolved && resolved.api === api && resolved.key === cacheKey ? resolved.value : undefined);

  const opened = candidate && thread && candidate.thread !== thread ? undefined : candidate;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Join the in-flight or cached open-supervisor read before placing the shared Bot frame.
  useEffect(() => {
    if (!api || !lead || !supported || sandboxError || opened !== undefined) return;
    let active = true;
    void openSupervisorConversation(api, projectId, botId).then((value) => {
      if (active) setResolved({ api, key: cacheKey, value });
    });
    return () => {
      active = false;
    };
  }, [api, lead, projectId, botId, cacheKey, opened, supported, sandboxError]);
  if (!opened || !lead || !supported || sandboxError) {
    const error =
      !!sandboxError || opened === null || state.failed || (!!state.data && (!lead || !supported));
    const loading = (
      <PacPageMessage
        busy={!error}
        title={
          sandboxError
            ? gt`The Bot sandbox could not start.`
            : state.data && !supported
              ? gt`Update ACO on this computer to use Bots.`
              : error
                ? gt`Could not open supervisor conversation`
                : gt`Supervisor bot`
        }
        detail={
          sandboxError === "userns"
            ? gt`Ask the cloud computer administrator to check bubblewrap and AppArmor permissions, then retry.`
            : sandboxError
              ? gt`Ask the cloud computer administrator to check bubblewrap, then retry.`
              : undefined
        }
        action={
          error && (
            <Button
              onClick={() => {
                clearCachedSupervisorConversation(api, projectId, botId);
                setResolved(undefined);
                state.retry();
              }}
            >{gt`Retry`}</Button>
          )
        }
      />
    );
    return sidebar ? (
      <>
        <SupervisorHeader sidebar={sidebar} />
        {loading}
      </>
    ) : (
      <PacPageFrame>{loading}</PacPageFrame>
    );
  }
  return (
    <OpenMausHome
      botId={botId}
      sidebar={sidebar}
      conversation={opened}
      supervisor={
        <SupervisorPlanPanel
          plan={state.plan}
          calls={state.data?.calls}
          needsUpdate={state.data?.turnContext !== true}
          retry={state.retry}
          busy={state.busy}
          failed={state.failed}
          decide={state.decide}
        />
      }
    />
  );
}
