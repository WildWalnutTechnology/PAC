import { useGT } from "gt-react";

import { PerformanceView } from "../activity/ActivityWindow";
import { useDesktopCache } from "../desktop/desktopStore";
import { usePacApi, usePacComputer } from "../usePacApi";
import { ScopeTag, SettingsPageBody } from "./ui";

export default function PerformancePage() {
  const gt = useGT();
  const { computer } = usePacComputer();
  const api = usePacApi();
  const environmentId = computer?.environmentId ?? null;
  const { apps } = useDesktopCache(environmentId);
  return (
    <SettingsPageBody
      title={gt({ context: "current computer resource usage" })`Performance`}
      tag={<ScopeTag scope="computer" computer={computer} />}
    >
      <PerformanceView
        api={computer?.status === "online" ? api : null}
        environmentId={environmentId}
        apps={apps}
        visible
      />
    </SettingsPageBody>
  );
}
