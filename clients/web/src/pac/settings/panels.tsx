import { PacPageMessage } from "../PacPageFrame";
import { pageModule, PageSlot } from "../pageModule";
import type { PacSettingsPageProps } from "./index";
import type { PacSettingsSectionId } from "./nav.logic";

export const panelModule = pageModule<PacSettingsPageProps>;

export const SETTINGS_PANELS = {
  general: panelModule(() => import("./GeneralPage")),
  updates: panelModule(() => import("./SoftwareUpdatesPage")),
  appearance: panelModule(() => import("./AppearancePage")),
  notch: panelModule(() => import("../notch/NotchSetting")),
  workspace: panelModule(() => import("./WorkspacePage")),
  notifications: panelModule(() => import("./NotificationsPage")),
  device: panelModule(() => import("./ThisDevicePage")),
  account: panelModule(() => import("./AccountPage")),
  about: panelModule(() => import("./AboutPage")),
  "my-pac": panelModule(() => import("./MyPacPage")),
  performance: panelModule(() => import("./PerformancePage")),
  hardware: panelModule(() => import("./HardwarePage")),
  network: panelModule(() => import("./DevicesNetworkPage")),
  proxy: panelModule(() => import("./ProxyPage")),
  agents: panelModule(() => import("./AgentsPage")),
  "media-generation": panelModule(() => import("./MediaGenerationPage")),
  code: panelModule(() => import("./CodePage")),
  "scheduled-tasks": panelModule(() => import("./ScheduledTasksPage")),
  secrets: panelModule(() => import("./SecretsPage")),
  privacy: panelModule(() => import("./PrivacyPage")),
} satisfies Record<PacSettingsSectionId, ReturnType<typeof panelModule>>;

/** Pages AIOS draws; they have no entry in settings. */
export const MEMORY_VIEWS = {
  connectors: panelModule(() => import("./ConnectorsPage")),
  skills: panelModule(() => import("./SkillsPage")),
  "cli-tools": panelModule(() => import("./CliToolsPage")),
};

export function SettingsPanel({
  panel,
  rest = "",
  ...props
}: Partial<PacSettingsPageProps> & {
  readonly panel: ReturnType<typeof panelModule>;
}) {
  return (
    <PageSlot
      page={panel}
      props={{ rest, ...props }}
      fallback={
        <div className="flex flex-1" data-pac-preload-motion="">
          <PacPageMessage busy />
        </div>
      }
    />
  );
}
