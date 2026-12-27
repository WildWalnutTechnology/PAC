import { MAINTENANCE, type PacVersions } from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  BookOpenIcon,
  CodeIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  InfoIcon,
  MessageCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { useSettingsSearchTargetId } from "~/components/settings/settingsLayout";
import {
  PhoneSettingsLogo,
  SettingsGroup,
  SettingsIdentity,
  SettingsLink,
  SettingsTile,
} from "./PhoneSettingsRows";
import { DesktopGlyph } from "../desktop/glyphs";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { ThemeLogo } from "../shell/ThemeLogo";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import { LabsSettingsPanel } from "~/components/settings/LabsSettingsPanel";
import { OpenSourceLicensesPanel } from "~/components/settings/OpenSourceLicenses";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { ensureLocalApi } from "~/localApi";

import { PAC_WEBSITE_URL } from "../website";
import { pacAppVersionLabel } from "../appVersion";
import { openOnboarding } from "../onboarding/onboardingStore";
import { pacPagePath } from "../pages.logic";
import { usePacComputer, usePacEnteredComputer, usePacResource } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { MinimapMusicSetting } from "./MinimapMusicSetting";
import { SidebarComputerCardsSetting } from "./SidebarComputerCardsSetting";
import {
  CollapsibleSettingsBlock,
  CopyPillButton,
  PillButton,
  SettingsBlock,
  SettingsLine,
  SettingsPageBody,
} from "./ui";

/** 关于与帮助: versions of the App, the computer's runtime and pac-node; help. */
export default function AboutPage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const [licensesState, setLicensesState] = useState<{
    readonly rest: string;
    readonly open: boolean;
  } | null>(null);
  const licensesOpen =
    licensesState && licensesState.rest === rest ? licensesState.open : rest === "licenses";
  const setLicensesOpen = (open: boolean) => setLicensesState({ rest, open });
  const { computer } = usePacComputer();
  const { computer: enteredComputer } = usePacEnteredComputer();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const target = useSettingsSearchTargetId();
  const version = pacAppVersionLabel(useDesktopUpdateState());
  const versions = usePacResource<PacVersions>(MAINTENANCE.versions);
  const openSite = (path: string) =>
    void ensureLocalApi().shell.openExternal(`${PAC_WEBSITE_URL}${path}`);
  const v = versions.data;
  const diagnosticText = [
    `PAC App: ${version}`,
    computer ? `Cloud computer: ${computer.label}` : null,
    v ? `ACO: ${v.runtime ?? v.t3} (engine ${v.t3}, protocol ${v.protocolVersion})` : null,
    v
      ? `Pac device service: ${v.pacNode ?? "not installed"} (device protocol ${v.deviceProtocol})`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const versionsBlock = (
    <SettingsBlock
      id="app-version"
      title={gt`Versions`}
      action={
        <CopyPillButton
          compact
          text={diagnosticText}
          label={gt`Copy diagnostics`}
          copiedLabel={gt`Copied`}
          ariaLabel={gt`Copy version diagnostics`}
        />
      }
    >
      {phone && <SettingsLine title={gt`PAC App`} control={version} />}
      <SettingsLine
        title={computer ? gt`ACO on ${{ computer: computer.label }}` : gt`ACO`}
        control={
          <code className="font-mono text-xs text-muted-foreground">
            {v?.runtime ?? v?.t3 ?? (versions.loading ? gt`Loading…` : gt`Unavailable`)}
          </code>
        }
      />
      <SettingsLine
        title={gt`Device service`}
        control={
          <code className="font-mono text-xs text-muted-foreground">
            {v
              ? (v.pacNode ?? gt`Not installed`)
              : versions.loading
                ? gt`Loading…`
                : gt`Unavailable`}
          </code>
        }
      />
      {v ? (
        <details className="text-pac-sm leading-5 text-muted-foreground">
          <summary className="cursor-pointer py-2 pointer-coarse:py-3">{gt`Technical details`}</summary>
          <div className="flex flex-wrap gap-x-5 gap-y-1 pb-3 wrap-anywhere">
            <span>{gt`T3 server ${{ t3: v.t3 }} · protocol ${{ protocol: v.protocolVersion }}`}</span>
            <span>{gt`Device protocol ${{ protocol: v.deviceProtocol }}`}</span>
          </div>
        </details>
      ) : null}
    </SettingsBlock>
  );
  const experiments = (
    <LabsSettingsPanel>
      <SidebarComputerCardsSetting />
      {window.desktopBridge?.pac &&
      typeof navigator.mediaDevices?.getDisplayMedia === "function" ? (
        <MinimapMusicSetting />
      ) : null}
    </LabsSettingsPanel>
  );
  const licenses = (
    <Dialog open={licensesOpen} onOpenChange={setLicensesOpen}>
      <DialogPopup className="max-h-[82dvh] max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Open source licences</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel data-pac-licenses="" className="overflow-y-auto">
          <OpenSourceLicensesPanel />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
  if (phone) {
    const go = (path: string) => void navigate({ to: pacPagePath("settings", path) });
    return (
      <SettingsPageBody title={gt({ context: "PAC settings section" })`About & help`}>
        {rest === "versions" || target === "app-version" ? (
          versionsBlock
        ) : rest === "labs" ? (
          <SettingsBlock id="labs" title={gt`Experimental features (Labs)`}>
            {experiments}
          </SettingsBlock>
        ) : (
          <>
            <SettingsIdentity
              picture={<PhoneSettingsLogo />}
              title={gt`PAC App`}
              subtitle={gt`Personal Agent Computer`}
            />
            <SettingsGroup>
              <SettingsLink
                label={gt`Software update`}
                icon={<DesktopGlyph appId="pac.settings" kind="app" size={30} />}
                onClick={() => go("updates")}
              />
              <SettingsLink
                label={gt`Versions`}
                icon={<SettingsTile icon={InfoIcon} tone="gray" />}
                onClick={() => go("about/versions")}
              />
              <SettingsLink
                label={gt`Guide`}
                icon={<SettingsTile icon={BookOpenIcon} tone="blue" />}
                onClick={() => openSite("/guide")}
              />
              <SettingsLink
                id="feedback"
                label={gt`Send feedback`}
                icon={<SettingsTile icon={MessageCircleIcon} tone="green" />}
                onClick={() => openSite("/feedback")}
              />
              <SettingsLink
                id="open-source-licenses"
                label={gt`Open source licences`}
                icon={<SettingsTile icon={CodeIcon} tone="graphite" />}
                onClick={() => setLicensesOpen(true)}
              />
            </SettingsGroup>
            <SettingsGroup>
              <SettingsLink
                label={gt`Experimental features (Labs)`}
                icon={<SettingsTile icon={FlaskConicalIcon} tone="violet" />}
                onClick={() => go("about/labs")}
              />
            </SettingsGroup>
            <div data-phone-settings-copy="">
              <CopyPillButton
                compact
                text={diagnosticText}
                label={gt`Copy diagnostics`}
                copiedLabel={gt`Copied`}
                ariaLabel={gt`Copy version diagnostics`}
              />
            </div>
            {licenses}
          </>
        )}
      </SettingsPageBody>
    );
  }

  return (
    <SettingsPageBody title={gt({ context: "PAC settings section" })`About & help`}>
      <div className="flex flex-wrap items-center gap-4 rounded-pac-card border border-foreground/10 bg-card px-5 py-4">
        <ThemeLogo className="h-5 w-14 shrink-0 text-foreground" />
        <div className="flex min-w-32 flex-1 flex-col gap-1">
          <span className="text-lg font-semibold text-foreground">{"PAC"}</span>
          <span className="text-xs text-muted-foreground">
            {gt`Personal Agent Computer · version ${{ version }}`}
          </span>
        </div>
        <PillButton onClick={() => void navigate({ to: pacPagePath("settings", "updates") })}>
          <T>Software update</T>
        </PillButton>
      </div>

      {versionsBlock}

      <SettingsBlock title={gt`Help`}>
        <SettingsLine
          title={gt`Guide`}
          control={
            <PillButton tone="ghost" onClick={() => openSite("/guide")}>
              <ExternalLinkIcon />
              <T>Open</T>
            </PillButton>
          }
        />
        {enteredComputer && !touch ? (
          <SettingsLine
            title={gt`Setup guide`}
            description={gt`Walk through setting up this cloud computer again.`}
            control={
              <PillButton
                tone="ghost"
                aria-label={gt`Setup guide`}
                onClick={() => openOnboarding(enteredComputer.environmentId, "welcome")}
              >
                <T>Open</T>
              </PillButton>
            }
          />
        ) : null}
        <SettingsLine
          id="feedback"
          title={gt`Send feedback`}
          control={
            <PillButton onClick={() => openSite("/feedback")}>
              <T>Feedback</T>
            </PillButton>
          }
        />
        <SettingsLine
          id="open-source-licenses"
          title={gt`Open source licences`}
          control={
            <PillButton tone="ghost" onClick={() => setLicensesOpen(true)}>
              <T>View</T>
            </PillButton>
          }
        />
      </SettingsBlock>

      <CollapsibleSettingsBlock
        id="labs"
        title={gt`Experimental features (Labs)`}
        description={gt`Early features that may change or move before general release.`}
        forceOpen={rest === "labs"}
      >
        {experiments}
      </CollapsibleSettingsBlock>

      <Dialog open={licensesOpen} onOpenChange={setLicensesOpen}>
        <DialogPopup data-pac-task-dialog="" className="max-h-[82dvh] max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              <T>Open source licences</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel className="overflow-y-auto">
            <OpenSourceLicensesPanel />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </SettingsPageBody>
  );
}
