import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useConnectionReadout } from "../desktop/ConnectionReadout";
import { pacPagePath } from "../pages.logic";
import { usePacApi, usePacComputer } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import NetworkPage from "./NetworkPage";
import { SettingsNote, SettingsPageBody } from "./ui";

/** Settings keeps shareable tab URLs. The computer board stays on its own back stack. */
export default function NetworkSettingsPage({ rest, embedded }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const api = usePacApi();
  const readout = useConnectionReadout(computer, true);
  if (!computer) {
    return (
      <SettingsPageBody title={gt`Network management`}>
        <SettingsNote boxed>
          {rest === "egress"
            ? gt`Choose a cloud computer to set up its egress.`
            : gt`Choose a cloud computer to see its network connection.`}
        </SettingsNote>
      </SettingsPageBody>
    );
  }
  return (
    <NetworkPage
      key={computer.environmentId}
      api={computer.status === "online" ? api : null}
      readout={readout}
      {...(!embedded &&
        rest !== "interfaces" && {
          onOpenInterfaces: () =>
            void navigate({ to: pacPagePath("settings", "network/interfaces") }),
        })}
      {...(!embedded && {
        tab: rest === "egress" || rest === "logins" ? rest : "overview",
        onChange: (tab) =>
          void navigate({
            to: pacPagePath("settings", tab === "overview" ? "network" : `network/${tab}`),
            replace: true,
          }),
      })}
    />
  );
}
