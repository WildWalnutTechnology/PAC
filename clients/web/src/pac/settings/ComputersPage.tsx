import type { ReactNode } from "react";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { PacComputerGate } from "../PacPageFrame";
import { usePacComputer } from "../usePacApi";

/**
 * Upstream's settings panels read their target from a settings scope; a per-computer PAC page
 * scopes them to the computer chosen in the picker.
 */
export function ComputerScope(props: { readonly children: ReactNode }) {
  const { computer } = usePacComputer();
  return (
    <PacComputerGate>
      {() => (
        <SettingsScopeProvider
          search={{ machine: computer?.environmentId }}
          singleEnvironment
          embedded
          hideScopeSentence
          onChange={() => undefined}
        >
          {props.children}
        </SettingsScopeProvider>
      )}
    </PacComputerGate>
  );
}

/** Connection settings also apply when the cloud computer is unreachable. */
export function ConnectionScope(props: { readonly children: ReactNode }) {
  const { computer } = usePacComputer();
  return (
    <SettingsScopeProvider
      search={computer ? { machine: computer.environmentId } : {}}
      singleEnvironment={computer !== null}
      deviceOnly={computer === null}
      embedded
      hideScopeSentence
      onChange={() => undefined}
    >
      {props.children}
    </SettingsScopeProvider>
  );
}
