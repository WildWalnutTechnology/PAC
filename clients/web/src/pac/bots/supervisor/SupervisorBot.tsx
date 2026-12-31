import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";
import { PacPageFrame, PacPageMessage } from "../../PacPageFrame";
import type { PacApi } from "../../api";
import { usePacApi } from "../../usePacApi";
import { OpenMausHome } from "../OpenMausHome";
import { SupervisorPlanPanel } from "./SupervisorPlanPanel";
import { SupervisorHeader, type SupervisorSidebarProps } from "../../space/SupervisorButton";
import { useSupervisorConversation, useSupervisor } from "./useSupervisor";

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
  const { opened, lead, supported, sandboxError, retry } = useSupervisorConversation(
    api,
    projectId,
    botId,
    state,
  );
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
        action={error && <Button onClick={retry}>{gt`Retry`}</Button>}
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
