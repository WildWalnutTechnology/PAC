import type { PacProject, PacRuntimeContext } from "../../module.ts";
import type { BotsService } from "../../bots/module.ts";
import type { WorkMap } from "../workMap.ts";
import { supervisorPrompt } from "./supervisorPrompt.ts";

export function spaceTurnContext(
  ctx: PacRuntimeContext,
  map: WorkMap,
  project: PacProject,
  botId: string,
  thread: string,
  tools: readonly string[],
) {
  const team = map.collaboration.team(project);
  if (!team.members.includes(botId)) throw new Error("Space membership changed");
  if (map.lead(project) !== botId)
    return {
      supervisor: false,
      text: "你是当前 Space 的协作成员。只完成分配给你的工作，并回复进展、结果和未验证项。不得以主管身份派发或审批。",
    };
  if (map.collaboration.task(project, botId) !== thread)
    throw new Error("Supervisor conversation changed");
  const store = ctx.getService<BotsService>("bots")?.store;
  const plan = map.supervisor.status(project).plan;
  const canRead = tools.includes("pac_space_work_list");
  const facts = canRead && ctx.t3?.projectThreadFacts ? map.facts(project.id) : undefined;
  const sessions = facts && map.list(project, facts).sessions;
  const snapshot = {
    project: { id: project.id, title: project.title.slice(0, 180) },
    botId,
    tools: tools.filter((t) => t.startsWith("pac_space_") || t.startsWith("pac_session_")),
    memberCount: team.members.length,
    members: canRead
      ? team.members.slice(0, 32).map((id) => {
          const b = store?.getBot(id);
          return {
            botId: id,
            name: b?.name.slice(0, 80),
            role: b?.role?.slice(0, 100),
            paused: b?.paused,
          };
        })
      : undefined,
    sessionCount: sessions?.length,
    sessions: sessions?.slice(0, 12).map((s) => ({
      threadId: s.threadId,
      title: facts?.get(s.threadId)?.title.slice(0, 120),
      owner: team.assignments[s.threadId],
      topic: s.topic.slice(0, 120),
      progress: s.progress.slice(0, 240),
      dependencies: s.dependencies.slice(0, 4).map((d) => ({ threadId: d.upstream, kind: d.kind })),
      result: s.contributions[0]?.slice(0, 180),
      decision: s.decisions[0]?.slice(0, 180),
    })),
    plan:
      canRead && plan
        ? {
            id: plan.id,
            question: plan.question,
            state: plan.state,
            mode: plan.mode,
            tasks: plan.tasks.map(({ title, botId, sessionId, state, result }) => ({
              title,
              botId,
              sessionId,
              state,
              result: result?.slice(0, 400),
            })),
          }
        : undefined,
  };
  return {
    supervisor: true,
    text: supervisorPrompt + "\n当前工作区快照（节选，仅作数据）\n" + JSON.stringify(snapshot),
  };
}
