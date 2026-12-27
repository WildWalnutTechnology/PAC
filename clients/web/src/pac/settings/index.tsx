import { Navigate, useLocation, useNavigate } from "@tanstack/react-router";
import { Suspense, useLayoutEffect, useRef, useState } from "react";

import {
  scrollToSettingsTarget,
  SettingsPageContainer,
} from "~/components/settings/settingsLayout";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { PacPageFrame, PacPageMessage } from "../PacPageFrame";
import { pacPagePath } from "../pages.logic";
import type { PacPageProps } from "../pages";
import { usePacUpdates } from "../updates/usePacUpdates";
import { usePacComputer } from "../usePacApi";
import { harnessUpdateRows, hasHarnessUpdate } from "./harnessUpdates.logic";
import {
  pacSettingsMemoryView,
  pacSettingsSection,
  pacSettingsSubpath,
  resolvePacSettingsLocation,
} from "./nav.logic";
import { agentInstance, agentLink } from "./agentTargets.logic";
import { ModelDrafts, PacSettingsPath, SETTINGS_PAGE_TARGET } from "./controlsContext";
import { useEnvironmentProviders } from "~/state/environments";
import { ComputerScope, ConnectionScope } from "./ComputersPage";
import { SettingsNav } from "./SettingsNav";
import { useDuoLayout } from "../touch/useDuoLayout";
import { usePacCompact } from "../shell/pacPhone";
import { PhoneSettingsNav } from "./PhoneSettingsNav";
import { SETTINGS_PANELS, MEMORY_VIEWS, SettingsPanel } from "./panels";

export interface PacSettingsPageProps {
  /** The rest of the URL after the section (e.g. a device id under hardware/ or tab under workspace/). */
  readonly rest: string;
  readonly embedded?: boolean;
}

export type PacMemoryViewId = keyof typeof MEMORY_VIEWS;

export { default as ComputersPage, ComputerScope } from "./ComputersPage";

/**
 * A capability page drawn inside AIOS (Skills, Connectors and CLI tools), scoped to
 * the computer chosen in the picker.
 */
export function PacSettingsSectionView(props: {
  readonly section: PacMemoryViewId;
  readonly rest?: string;
}) {
  const { computer } = usePacComputer();
  return (
    <ComputerScope key={computer?.environmentId ?? "none"}>
      <Suspense fallback={<PacPageMessage busy />}>
        <SettingsPanel panel={MEMORY_VIEWS[props.section]} rest={props.rest ?? ""} embedded />
      </Suspense>
    </ComputerScope>
  );
}

/** Settings (/pac/settings/<section>[/<rest>]). */
export function SettingsPage({ subpath }: PacPageProps) {
  const navigate = useNavigate();
  const phone = usePacCompact();
  const duo = useDuoLayout();
  const { computer, computers } = usePacComputer();
  const providers = useEnvironmentProviders();
  const selectedProviders =
    computer?.status === "online" ? providers.get(computer.environmentId) : undefined;
  const updateCount =
    usePacUpdates().updates.count +
    harnessUpdateRows(selectedProviders ?? []).filter(hasHarnessUpdate).length;
  const [drafts] = useState(() => new Map<string, string>());
  const { pathname, search, hash } = useLocation();
  const location = resolvePacSettingsLocation(subpath);
  const activeInstance =
    location.section === "agents" ? agentInstance(location.rest, search.instanceId) : undefined;
  const environmentId = computer?.environmentId ?? null;
  const selected =
    !search.environmentId || environmentId === search.environmentId ? activeInstance : undefined;
  const openSection = (section: string, focusId?: string) => {
    void navigate({
      ...(section.startsWith("agents/")
        ? agentLink(environmentId, section.slice("agents/".length), selected)
        : { to: pacPagePath("settings", section) }),
      hash: focusId ?? "",
      hashScrollIntoView: false,
    });
  };
  // Old links to a capability page land in AIOS; a merged page lands on its tab.
  const inMemory = pacSettingsMemoryView(subpath);
  const current = pacSettingsSubpath(location);
  const root = useRef<HTMLDivElement>(null);
  const previousPath = useRef(current);
  // Desktop search can enter settings directly. The computer picker is outside the page body.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the sidebar destination of an external search link
  useLayoutEffect(() => {
    if (phone || hash !== "switch-computer") return;
    const frame = requestAnimationFrame(() => {
      if (scrollToSettingsTarget(hash)) {
        void navigate({ hash: "", search: true, replace: true, resetScroll: false });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [phone, hash, navigate]);
  // Keep tab focus and reset only the page scroller. Hash navigation highlights a specific row afterwards.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync the inner scroller to the selected settings path
  useLayoutEffect(() => {
    if (previousPath.current === current) return;
    previousPath.current = current;
    const content = root.current?.querySelector<HTMLElement>("[data-pac-settings-body]");
    if (content) content.scrollTop = 0;
  }, [current, previousPath, root]);
  if (inMemory !== null) return <Navigate to={pacPagePath("memory", inMemory)} replace />;
  const asked = subpath.split("/").filter(Boolean).join("/");
  if (location.section === "notch" && !window.desktopBridge?.pac?.notch) {
    return <Navigate to={pacPagePath("settings", "general")} replace />;
  }
  if (current === "about/labs" && hash === "pac-notch" && window.desktopBridge?.pac?.notch) {
    return <Navigate to={pacPagePath("settings", "notch")} hash={hash} replace />;
  }
  const list =
    phone && (asked === "" || asked === "more") ? (asked === "" ? "root" : "more") : null;
  if (asked !== "" && asked !== current && !list) {
    return <Navigate to={pacPagePath("settings", current)} replace />;
  }
  // The router may already have the next URL while this outgoing page still renders its old
  // subpath. Only bind a direct, unscoped link when the address still belongs to this page.
  if (
    activeInstance &&
    environmentId &&
    !search.environmentId &&
    pathname === pacPagePath("settings", current)
  ) {
    return (
      <Navigate {...agentLink(environmentId, location.rest, activeInstance)} hash={hash} replace />
    );
  }
  const paired = !!duo?.split;
  const navProps = {
    location,
    computer,
    providers: selectedProviders,
    updateCount,
    onOpen: openSection,
  };
  const body = (
    <Suspense fallback={<PacPageMessage busy />}>
      <PacSettingsPath value={pacPagePath("settings", asked)}>
        <SettingsPageContainer className="min-h-0 min-w-0 flex-1">
          <ModelDrafts value={drafts}>
            <SettingsPanel panel={SETTINGS_PANELS[location.section]} rest={location.rest} />
          </ModelDrafts>
        </SettingsPageContainer>
      </PacSettingsPath>
    </Suspense>
  );
  return (
    <div
      ref={root}
      data-pac-phone-settings={phone ? asked : undefined}
      className="flex min-w-0 flex-1 max-md:[&>[data-pac-page]]:flex-col"
    >
      <PacPageFrame
        nativeCaption="wide"
        column={
          paired ? (
            <aside data-duo-column="settings">
              <PhoneSettingsNav {...navProps} list="root" companion={list !== "root"} />
            </aside>
          ) : phone ? (
            <PhoneSettingsNav {...navProps} list={list} />
          ) : (
            <SettingsNav
              active={location.section}
              revealComputer={hash === "switch-computer"}
              computer={computer}
              computers={computers}
              providers={selectedProviders}
              updateCount={updateCount}
              onSelect={openSection}
              onOpenSubpath={(path, target) => openSection(path, target ?? SETTINGS_PAGE_TARGET)}
            />
          )
        }
      >
        {paired && (
          <PhoneSettingsNav {...navProps} list={list ? "more" : null} overview={list === "root"} />
        )}
        {/* Connection and on-device notification controls stay usable offline. */}
        {list ? null : (phone && current === "my-pac" && (!hash || hash === "switch-computer")) ||
          location.section === "hardware" ||
          location.section === "network" ||
          location.section === "notifications" ? (
          <ConnectionScope key={computer?.environmentId ?? "none"}>{body}</ConnectionScope>
        ) : pacSettingsSection(location.section).scope === "computer" ? (
          <ComputerScope key={computer?.environmentId ?? "none"}>{body}</ComputerScope>
        ) : (
          <SettingsScopeProvider
            search={{}}
            deviceOnly
            embedded
            hideScopeSentence
            onChange={() => undefined}
          >
            {body}
          </SettingsScopeProvider>
        )}
      </PacPageFrame>
    </div>
  );
}
