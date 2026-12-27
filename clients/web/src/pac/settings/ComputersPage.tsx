import { Link, Navigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { type ReactNode, Suspense } from "react";

import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { PacComputerGate, PacPageFrame, PacPageMessage } from "../PacPageFrame";
import type { PacPageProps } from "../pages";
import { pacPagePath } from "../pages.logic";
import { isPacPhoneDevice } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import { SETTINGS_PANELS, SettingsPanel } from "./panels";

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

export default function ComputersPage({ subpath }: PacPageProps) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const section = subpath === "network" || subpath === "my-pac" ? subpath : "hardware";
  if (isPacPhoneDevice()) {
    return <Navigate to={pacPagePath("settings", section)} replace />;
  }
  const body = (
    <Suspense fallback={<PacPageMessage busy />}>
      <SettingsPanel panel={SETTINGS_PANELS[section]} embedded={section !== "my-pac"} />
    </Suspense>
  );
  return (
    <div data-pac-inset-page="" className="flex h-dvh min-w-0 flex-1 p-2 md:pl-1">
      <PacPageFrame
        nativeCaption="always"
        className="h-auto min-h-0 overflow-hidden rounded-3xl border border-border bg-card"
      >
        <div className="mx-auto flex min-h-0 w-full max-w-[1160px] flex-1 flex-col [&>[data-pac-settings-body]>div]:max-w-none lg:[&>[data-pac-settings-body]]:px-8">
          {section !== "hardware" && (
            <Link
              to={pacPagePath("computers")}
              className="mx-4 mt-4 inline-flex min-h-9 items-center gap-2 self-start rounded-lg px-2 text-sm text-muted-foreground hover:bg-sidebar-row-hover md:mx-8"
            >
              <ArrowLeftIcon className="size-4" />
              {gt`Back`}
            </Link>
          )}
          {section === "my-pac" ? (
            <ComputerScope key={computer?.environmentId ?? "none"}>{body}</ComputerScope>
          ) : (
            <ConnectionScope key={computer?.environmentId ?? "none"}>{body}</ConnectionScope>
          )}
        </div>
      </PacPageFrame>
    </div>
  );
}
