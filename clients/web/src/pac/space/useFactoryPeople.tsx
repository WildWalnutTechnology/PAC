import { avatarColorOf, BotAvatar, buddyStateOf, homeAvatarSpec } from "@pac/mascot";
import { useRouter } from "@tanstack/react-router";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ModelSelection,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import type { Bot } from "@t3tools/pac-contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type { ReactNode } from "react";
import { ProviderInstanceIcon, providerLogoColor } from "~/components/chat/ProviderInstanceIcon";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  shouldShowInstanceBadge,
} from "~/providerInstances";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { projectBotState, useProjectBotList } from "../bots/ProjectBotRows";
import { agentLabel } from "../settings/agentTargets.logic";
import { selectPacComputer, usePacApiFor } from "../usePacApi";
import { useSpaceProjects } from "./projectSpace";

export type FactoryPerson = {
  id: string;
  name: string;
  icon: ReactNode;
  face: (phase?: string, size?: number) => ReactNode;
  color?: string | undefined;
  status: string;
  kind: "cli" | "bot";
  ready: boolean;
  modelSelection?: ModelSelection;
};

function botRef(bot: Bot | undefined, session: string) {
  const homeId = bot?.homeLook?.id;
  if (!homeId || !session.startsWith("bot:" + homeId + "/")) return;
  const threadId = session.slice(homeId.length + 5);
  if (!threadId || threadId.includes("/")) return;
  return { homeId, threadId };
}

export function useFactoryPeople(environmentId: EnvironmentId, projectId: string | null) {
  const router = useRouter();
  const api = usePacApiFor(environmentId);
  const projects = useSpaceProjects().filter((p) => p.environmentId === environmentId);
  const project = projects.find((p) => p.id === projectId);
  const settings = useServerConfigs().get(environmentId)?.settings ?? DEFAULT_SERVER_SETTINGS;
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const entries = providerInstanceEntriesFor(providers, settings, project?.id ?? null).filter(
    (e) => e.installed && !textGeneratorForSelection(settings, e.instanceId),
  );
  const preferred = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  const bots = useProjectBotList(environmentId, true).data?.bots ?? [];
  const lookup = (owner: string) => bots.find((bot) => "bot:" + bot.botId === owner);

  const people: readonly FactoryPerson[] = [
    ...entries.map((e): FactoryPerson => {
      const name = agentLabel(e.snapshot, providers);
      const model = getDefaultProviderInstanceModel(providers, e.instanceId);
      const requested =
        preferred?.instanceId === e.instanceId
          ? preferred
          : model
            ? { instanceId: e.instanceId, model }
            : undefined;
      const actual =
        requested &&
        (e.models.find((m) => m.slug === requested.model) ??
          e.models.find((m) => m.aliases?.includes(requested.model)));
      const selection = actual && requested ? { ...requested, model: actual.slug } : undefined;
      const signedOut = e.snapshot.auth.status === "unauthenticated";
      const ready =
        !!selection &&
        e.status === "ready" &&
        e.installed &&
        !signedOut &&
        isProviderInstancePickerReady(e) &&
        (!projectId || !!project);
      const status =
        !e.enabled || e.status === "disabled"
          ? "已停用"
          : signedOut
            ? "未登录"
            : !selection
              ? "无可用模型"
              : !ready
                ? "不可用"
                : e.snapshot.auth.status === "authenticated"
                  ? "已登录"
                  : "已就绪";
      const logo = (face: boolean) => (
        <ProviderInstanceIcon
          driverKind={e.driverKind}
          displayName={e.displayName}
          accentColor={e.accentColor}
          acpRegistryAgentId={e.acpRegistryAgentId}
          acpRegistryIconUrl={e.acpRegistryIconUrl}
          showBadge={shouldShowInstanceBadge(e, entries)}
          size={face ? "default" : "compact"}
          iconClassName={face ? "size-6" : "size-4.5"}
        />
      );
      return {
        id: e.instanceId,
        kind: "cli",
        name,
        ready,
        status,
        ...(selection && { modelSelection: selection }),
        icon: logo(false),
        face: () => logo(true),
        // Codex works in the app's own blue. Other black and white logos stay neutral.
        color:
          e.accentColor ??
          providerLogoColor(e.driverKind) ??
          (e.driverKind === "codex" ? undefined : "var(--color-pac-chart-neutral)"),
      };
    }),
    ...bots.map((bot): FactoryPerson => ({
      id: "bot:" + bot.botId,
      name: bot.name,
      kind: "bot",
      ready: !!api && !!bot.homeLook?.id && !bot.paused && (!projectId || !!project),
      status: bot.paused
        ? "已暂停"
        : !api || !bot.homeLook?.id
          ? "不可用"
          : bot.activity?.status === "running"
            ? "执行中"
            : bot.activity?.status === "waiting"
              ? "等待确认"
              : "可用",
      icon: <BotAvatar bot={bot} size={18} state={projectBotState(bot)} motion={false} />,
      // Only the Bot at work moves. Its other cards keep a still portrait.
      face: (phase, size = 34) => (
        <BotAvatar
          bot={bot}
          size={size}
          state={buddyStateOf(phase)}
          motion={phase === "starting" || phase === "running"}
          interactive={false}
        />
      ),
      color: avatarColorOf(bot.avatar || (bot.homeLook && homeAvatarSpec(bot.homeLook))),
    })),
  ];

  function openBot(owner: string, session: string) {
    const ref = botRef(lookup(owner), session);
    if (!ref) return;
    selectPacComputer(environmentId);
    void router.navigate({
      to: "/pac/$",
      params: {
        _splat:
          "bots/active/" + encodeURIComponent(ref.homeId) + "/" + encodeURIComponent(ref.threadId),
      },
    });
  }

  return { people, openBot };
}
