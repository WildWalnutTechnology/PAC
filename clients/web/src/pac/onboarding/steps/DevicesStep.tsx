import { T, useGT } from "gt-react";

import { AppleIcon, WindowsIcon } from "~/components/Icons";
import { QRCodeSvg } from "~/components/ui/qr-code";
import { isElectron } from "~/env";

import { PAC_DOWNLOAD_URL } from "../../website";
import { OnboardingFrame } from "../OnboardingFrame";
import { PacPillButton, usePacKeys } from "../PacBackdrop";
import type { OnboardingStepProps } from "./types";

// Platform names and architectures, the same in every language.
const PLATFORM_ROWS = [
  { id: "darwin", name: "macOS", arch: "Apple silicon / Intel", Icon: AppleIcon },
  { id: "win32", name: "Windows", arch: "x64 / ARM", Icon: WindowsIcon },
] as const;

export { PAC_DOWNLOAD_URL };

const openDownloadPage = () => {
  if (window.desktopBridge) void window.desktopBridge.openExternal(PAC_DOWNLOAD_URL);
  else window.open(PAC_DOWNLOAD_URL, "_blank", "noopener,noreferrer");
};

/**
 * 安装客户端, the last step: the desktop App from the website's download page, as a link and a QR code for
 * another device. The Linux widget and SSH-direct options need the device channel (02), which is
 * not built, so they are left out.
 */
export function DevicesStep(props: OnboardingStepProps) {
  const gt = useGT();
  const platform = window.desktopBridge?.getClientPlatform() ?? null;
  const next = () => void props.complete("done");
  const skip = () => void props.complete("skipped");
  usePacKeys([
    { key: "Enter", run: next, disabled: props.busy },
    { key: "s", run: skip, disabled: props.busy },
    { key: "d", run: openDownloadPage },
    { key: "ArrowLeft", run: () => props.back?.(), disabled: props.back === null },
  ]);
  return (
    <OnboardingFrame
      back={props.back}
      title={gt`Use Pac on your other computers too`}
      subtitle={gt`Sign in to the App with the same account and it connects to ${{ name: props.computerLabel }}.`}
      actions={
        <>
          <PacPillButton variant="outline" disabled={props.busy} onClick={skip}>
            <T>Skip</T>
          </PacPillButton>
          <PacPillButton variant="primary" disabled={props.busy} onClick={next}>
            {gt`Finish and enter Pac`}
          </PacPillButton>
        </>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5 border-t border-pac-fg/10 pt-5">
        <div className="min-w-0 flex-[1_1_15rem]">
          <ul className="space-y-3">
            {PLATFORM_ROWS.map(({ id, name, arch, Icon }) => (
              <li key={id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <Icon aria-hidden className="size-4 shrink-0 text-pac-muted" />
                <span className="text-sm font-medium text-pac-fg">{name}</span>
                <span className="text-xs text-pac-muted">{arch}</span>
                {isElectron && platform === id && (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-pac-muted">
                    <span aria-hidden className="size-1.5 rounded-full bg-pac-ok" />
                    {gt`Installed here`}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <a
            href={PAC_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (window.desktopBridge) {
                event.preventDefault();
                openDownloadPage();
              }
            }}
            className="mt-4 inline-flex min-h-8 items-center rounded-full border border-pac-fg/15 bg-pac-base/55 px-3 text-xs font-medium text-pac-fg backdrop-blur-sm hover:border-pac-fg/30 focus-visible:outline-pac-focus"
          >
            {gt`Download page ↗`}
          </a>
        </div>
        <figure className="flex items-center gap-3 sm:flex-col sm:gap-1.5">
          <div className="shrink-0 overflow-hidden rounded-lg">
            <QRCodeSvg
              value={PAC_DOWNLOAD_URL}
              size={111}
              marginSize={4}
              title={gt`Open the download page`}
            />
          </div>
          <figcaption className="text-xs text-pac-muted">
            <T>Scan to open the download page.</T>
          </figcaption>
        </figure>
      </div>
    </OnboardingFrame>
  );
}
