import { isCommunity } from "../community";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { signOutWebComputer } from "../web/browserSession";

import { GeneralSettingsPanel } from "~/components/settings/SettingsPanels";

import { usePacComputer } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { InlineError, PillButton, SettingsLine, ScopeTag, SettingsPageBody } from "./ui";

export default function GeneralPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const { computer } = usePacComputer();
  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings section" })`General`}
      tag={<ScopeTag scope="client" computer={computer} />}
    >
      <GeneralSettingsPanel devicePreferences />
      {isCommunity && <SettingsLine
        title={gt`Signed in`}
        description={window.location.host}
        control={
          <PillButton
            tone="ghost"
            disabled={pending}
            onClick={() => {
              setError(null);
              setPending(true);
              void signOutWebComputer()
                .catch(setError)
                .finally(() => setPending(false));
            }}
          >
            <T>Sign out</T>
          </PillButton>
        }
      />}
      <InlineError error={error} />
    </SettingsPageBody>
  );
}
