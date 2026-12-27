import { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts";
import type { ComponentProps } from "react";

import { ScheduledTasksSettings } from "~/components/settings/ScheduledTasksSettings";
import { SettingsSearchTarget, type SettingsSection } from "~/components/settings/settingsLayout";

import { usePacComputer } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { ScopeTag, SettingsPageBody } from "./ui";

function SchedulesSection({
  id,
  title,
  headerAction,
  children,
}: ComponentProps<typeof SettingsSection>) {
  const { computer } = usePacComputer();
  return (
    <SettingsPageBody
      title={title}
      tag={<ScopeTag scope="computer" computer={computer} />}
      actions={headerAction}
    >
      <SettingsSearchTarget id={id}>{children}</SettingsSearchTarget>
    </SettingsPageBody>
  );
}

/** 定时任务: manage recurring schedules running on this cloud computer. */
export default function ScheduledTasksPage({ rest }: PacSettingsPageProps) {
  const { computer } = usePacComputer();
  return (
    <ScheduledTasksSettings
      section={SchedulesSection}
      environmentId={computer ? EnvironmentId.make(computer.environmentId) : undefined}
      taskId={
        computer && /^[A-Za-z0-9_:-]{1,192}$/.test(rest) ? ScheduledTaskId.make(rest) : undefined
      }
    />
  );
}
