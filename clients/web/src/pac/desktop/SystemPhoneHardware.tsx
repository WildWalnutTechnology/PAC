import type { PacSystemDetails, PacSystemInfo } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, CopyIcon, RefreshCwIcon } from "lucide-react";
import { PacLoaderBlock } from "../cache/PacLoading";
import { PAC_APP_IDS } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";
import { formatClockSpeed, uptimeParts } from "./systemInfo.logic";
import "./systemPhoneHardware.css";

function HardwareGroup(props: {
  readonly title: string;
  readonly rows: ReadonlyArray<readonly [string, string | null | undefined]>;
}) {
  return (
    <section>
      <h3>{props.title}</h3>
      <dl>
        {props.rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value || "–"}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Pa3 32.01. These are the system window's live readings, with no second poll. */
export function SystemPhoneHardware(props: {
  readonly title: string;
  readonly info: PacSystemInfo | null;
  readonly details: PacSystemDetails | null;
  readonly failed: boolean;
  readonly loading: boolean;
  readonly copied: boolean;
  readonly copy: () => void;
  readonly refresh: () => void;
  readonly advanced: () => void;
}) {
  const gt = useGT();
  const { info, details } = props;
  const uptime = info ? uptimeParts(info.uptimeSeconds) : null;
  const elapsed = uptime
    ? uptime.days > 0
      ? gt`Up ${{ days: uptime.days }}d ${{ hours: uptime.hours }}h ${{ minutes: uptime.minutes }}m`
      : uptime.hours > 0
        ? gt`Up ${{ hours: uptime.hours }}h ${{ minutes: uptime.minutes }}m`
        : gt`Up ${{ minutes: uptime.minutes }}m`
    : null;
  const speed = formatClockSpeed(details?.hardware.cpuSpeedMHz)?.replace(/(\.\d)0 GHz$/, "$1 GHz");
  const platform = info?.os.platform === "linux" ? "Linux" : info?.os.platform;
  return (
    <div data-phone-system-scroll="hardware">
      <div data-phone-system-hardware="">
        <button
          type="button"
          aria-label={gt`Advanced options` + " · " + props.title}
          onClick={props.advanced}
        >
          <DesktopGlyph kind="computer" appId={PAC_APP_IDS.computer} size={74} />
          <div>
            <strong>{props.title}</strong>
            {elapsed && <p>{elapsed}</p>}
          </div>
          <ChevronRightIcon size={17} aria-hidden />
        </button>
        {props.failed && (
          <button type="button" onClick={props.refresh} data-system-retry="">
            <RefreshCwIcon size={19} aria-hidden />
            {gt`Could not refresh. Check your connection and try again.`}
          </button>
        )}
        {props.loading && !info ? (
          <PacLoaderBlock size="sm" />
        ) : (
          <>
            <HardwareGroup
              title={gt({ context: "system information section" })`System`}
              rows={[
                [gt`System version`, info?.os.name],
                [
                  gt`Kernel & architecture`,
                  info && `${platform} ${info.os.release} · ${info.os.arch}`,
                ],
                [
                  gt`Processor`,
                  info &&
                    [gt`${{ cores: info.cpu.cores }} cores`, speed].filter(Boolean).join(" · "),
                ],
                [gt`Virtualization`, details?.hardware.virtualization],
              ]}
            />
            <HardwareGroup
              title={gt`Environment`}
              rows={[
                [gt({ context: "system account name" })`User`, details?.user.username],
                [gt`Home directory`, details?.user.homeDir],
                [gt`Default shell`, details?.user.shell],
                [gt`Time zone`, details?.timezone],
              ]}
            />
          </>
        )}
        <button data-system-copy="" type="button" disabled={!info} onClick={props.copy}>
          {props.copied ? <CheckIcon size={19} aria-hidden /> : <CopyIcon size={19} aria-hidden />}
          {props.copied ? gt`Copied` : gt`Copy system summary`}
        </button>
      </div>
    </div>
  );
}
