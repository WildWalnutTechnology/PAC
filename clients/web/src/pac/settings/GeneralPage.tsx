import { useGT } from "gt-react";

import { GeneralSettingsPanel } from "~/components/settings/SettingsPanels";

import { usePacComputer } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { ScopeTag, SettingsPageBody } from "./ui";

export default function GeneralPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const { computer } = usePacComputer();
  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings section" })`General`}
      tag={<ScopeTag scope="client" computer={computer} />}
    >
      <GeneralSettingsPanel devicePreferences />
    </SettingsPageBody>
  );
}
