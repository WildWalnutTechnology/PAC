


import { RunningWork } from "../workspace/RunningWork";
import type { PacPageProps } from "../pages";
import { WORK_TASKS_SUBPATH } from "../pages.logic";
import { usePacComputer } from "../usePacApi";
import { SupervisorBot } from "./supervisor/SupervisorBot";
import { OpenMausHome } from "./OpenMausHome";

/**
 * The Bots page (/pac/bots/<botId>). Bots and their conversations belong to the OpenMausBot
 * instance on the computer; PAC keeps the 对话 / BOTS switch and shows that app.
 */
export function BotsPage({ subpath }: PacPageProps) {
  const { computer } = usePacComputer();


  if (subpath === WORK_TASKS_SUBPATH) {

    return (<RunningWork />);
  }
  const [first = "", bot, thread, projectId] = subpath.split("/");
  if (
    first.startsWith("bot_") &&
    bot === "workspace" &&
    projectId &&
    thread === computer?.environmentId
  )
    return <SupervisorBot key={subpath} botId={first} projectId={projectId} />;
  const conversation = first === "active" && bot ? { bot, thread } : undefined;
  return (
    <OpenMausHome
      key={computer?.environmentId}
      conversation={conversation}
      botId={first.startsWith("bot_") ? first : undefined}
    />
  );
}
