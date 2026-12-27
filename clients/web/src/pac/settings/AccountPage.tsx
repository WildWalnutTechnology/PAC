import { T, useGT } from "gt-react";
import { useState } from "react";
import { signOutWebComputer } from "../web/browserSession";
import { InlineError, PillButton, SettingsLine, SettingsPageBody } from "./ui";

export default function AccountPage() {
  const gt = useGT();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  return (
    <SettingsPageBody title={gt`Account`}>
      <SettingsLine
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
      />
      <InlineError error={error} />
    </SettingsPageBody>
  );
}
