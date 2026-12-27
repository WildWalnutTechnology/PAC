import {
  COMPUTER,
  DESKTOP,
  EGRESS,
  SYSTEM,
  type ComputerStatus,
  type DesktopEgress,
  type PacEgressAddresses,
  type PacSystemDetails,
} from "@t3tools/pac-contracts";
import { T, useGT, useLocale } from "gt-react";
import { GlobeIcon, NetworkIcon, RefreshCwIcon } from "lucide-react";
import { Activity, useState } from "react";

import type { PacApi } from "../api";
import { invalidatePacRead, PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { PacLoaderBlock } from "../cache/PacLoading";
import type { ConnectionReadout } from "../desktop/desktop.logic";
import { useApiGet } from "../desktop/useApiGet";
import { egressPlace } from "../desktop/widgets.logic";
import { pageModule, PageSlot } from "../pageModule";
import { isPacPhoneDevice } from "../shell/pacPhone";
import {
  PhoneNetwork,
  PhoneInterfaces,
  PhonePublicAddress,
  usePhoneNetworkRefresh,
} from "./PhoneNetwork";
import { usePacComputer } from "../usePacApi";
import type { EgressPageProps } from "./EgressPage";
import { NetworkConnectionBlock, NetworkValue, TodayLoginsBlock } from "./NetworkConnectionBlock";
import {
  InlineError,
  MiniBadge,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsNote,
  SettingsPageBody,
  SettingsPageChrome,
  SettingsTabs,
} from "./ui";

const egressPanel = pageModule<EgressPageProps>(() => import("./EgressPage"));
const freshAddress = { refresh: "1" };

function invalidateEgress(api: PacApi | null) {
  invalidatePacRead(api, DESKTOP.egress);
  invalidatePacRead(api, DESKTOP.egress, freshAddress);
}

type Tab = "overview" | "egress" | "logins";

export default function NetworkPage(props: {
  readonly api: PacApi | null;
  readonly readout: ConnectionReadout;
  readonly visible?: boolean;
  readonly standalone?: boolean;
  readonly onOpenInterfaces?: () => void;
  readonly tab?: Tab;
  readonly onChange?: (tab: Tab) => void;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const [localTab, setLocalTab] = useState<Tab>("overview");
  const tab = props.tab ?? localTab;
  const title = gt`Network management`;
  const sharedEgress = gt({
    context: "PAC settings section: computer-wide outbound tunnel (virtual network card)",
  })`Shared egress`;
  // ACO caches its public IP for ten minutes. Verification can finish after a switch to Overview.
  const [egressRevision, setEgressRevision] = useState(0);
  // The editor can hold credentials. Load it only on request, then keep unsaved edits in this window.
  const [opened, setOpened] = useState(tab === "egress");
  if (tab === "egress" && !opened) setOpened(true);
  const phone = isPacPhoneDevice();
  const tabs = (
    <SettingsTabs<Tab>
      label={title}
      value={tab}
      tabs={[
        { id: "overview", label: gt`Overview` },
        {
          id: "egress",
          label: sharedEgress,
          preload: egressPanel.preload,
        },
        { id: "logins", label: gt`Signed in today` },
      ]}
      onChange={props.onChange ?? setLocalTab}
    />
  );
  const contents = (
    <>
      {tab === "overview" && props.visible !== false ? (
        <>
          {phone && props.onOpenInterfaces ? (
            <NetworkConnectionBlock
              api={props.api}
              readout={props.readout}
              overview={{ label: computer?.label, openInterfaces: props.onOpenInterfaces }}
            />
          ) : phone ? (
            <PublicEgress
              key={egressRevision}
              api={props.api}
              recheck={egressRevision > 0}
              sharedEgress={sharedEgress}
              onEgress={() => (props.onChange ?? setLocalTab)("egress")}
            />
          ) : (
            <div className="grid min-w-0 items-start gap-6 @min-[44rem]:grid-cols-2">
              <NetworkConnectionBlock api={props.api} readout={props.readout} />
              <PublicEgress
                key={egressRevision}
                api={props.api}
                recheck={egressRevision > 0}
                sharedEgress={sharedEgress}
              />
            </div>
          )}
          {props.api && !phone && <NetworkInterfaces api={props.api} />}
          {phone && !props.onOpenInterfaces && (
            <details data-network-connection="">
              <summary>{gt`Connection details`}</summary>
              <NetworkConnectionBlock api={props.api} readout={props.readout} />
            </details>
          )}
        </>
      ) : null}
      {opened && props.api ? (
        <Activity mode={tab === "egress" && props.visible !== false ? "visible" : "hidden"}>
          <PageSlot
            page={egressPanel}
            props={{
              api: props.api,
              isLocal: computer?.isLocal ?? false,
              clientTone: props.readout.tone,
              onEgressChanged: () => {
                invalidateEgress(props.api);
                invalidatePacRead(props.api, COMPUTER.status);
                invalidatePacRead(props.api, EGRESS.addresses);
                setEgressRevision((value) => value + 1);
              },
            }}
            fallback={<PacLoaderBlock size="sm" />}
          />
        </Activity>
      ) : null}
      {tab === "logins" && props.api && props.visible !== false ? (
        <TodayLoginsBlock api={props.api} />
      ) : null}
      {!props.api ? (
        <SettingsNote boxed>
          {tab === "egress" ? (
            <T>Connect to this computer to view or change its network egress.</T>
          ) : (
            gt`This window updates when you reconnect.`
          )}
        </SettingsNote>
      ) : null}
    </>
  );
  if (phone) {
    return (
      <PhoneNetwork
        title={title}
        label={computer?.label}
        connected={!!props.api}
        standalone={!!props.standalone}
        tab={tab}
        tabs={tabs}
      >
        {contents}
      </PhoneNetwork>
    );
  }
  return (
    <SettingsPageChrome title={title} tabs={tabs}>
      <SettingsPageBody
        title={title}
        tag={computer && <ScopeTag scope="computer" computer={computer} />}
      >
        {contents}
      </SettingsPageBody>
    </SettingsPageChrome>
  );
}

function PublicEgress({
  api,
  recheck,
  sharedEgress,
  onEgress,
}: {
  readonly api: PacApi | null;
  readonly recheck: boolean;
  readonly sharedEgress: string;
  readonly onEgress?: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [refresh, setRefresh] = useState(recheck);
  const recent = { reuseMs: PAC_NAVIGATION_REUSE_MS };
  const egress = useApiGet<DesktopEgress>(api, DESKTOP.egress, refresh ? freshAddress : undefined, {
    ...recent,
    reportRefreshErrors: true,
  });
  const computer = useApiGet<ComputerStatus>(api, COMPUTER.status, undefined, recent);
  const addresses = useApiGet<PacEgressAddresses>(api, EGRESS.addresses, undefined, recent);
  const data = egress.data;
  const loading = api !== null && ((!data && !egress.error) || egress.refreshing);
  const browser = computer.data?.egress;
  const ips = addresses.data?.addresses;
  const tunnel = addresses.data?.egressTunnel;
  const interfaces = useApiGet<PacSystemDetails>(
    onEgress ? api : null,
    SYSTEM.details,
    undefined,
    recent,
  );
  const checkAgain = () => {
    if (!api || loading) return;
    invalidateEgress(api);
    if (refresh) egress.reload();
    else setRefresh(true);
    computer.reload();
    addresses.reload();
    if (onEgress) interfaces.reload();
  };
  usePhoneNetworkRefresh(checkAgain);
  if (onEgress) {
    if (!api) return null;
    return (
      <>
        {egress.error ? (
          <InlineError error={egress.error} />
        ) : !data ? (
          <PacLoaderBlock size="sm" />
        ) : !data.ok ? (
          <SettingsNote>{gt`Could not find this computer's public address: ${{ error: data.error }}`}</SettingsNote>
        ) : (
          <PhonePublicAddress
            data={data}
            shared={sharedEgress}
            tunnel={tunnel}
            onEgress={onEgress}
            browser={
              !browser
                ? gt`Unknown`
                : browser.enabled
                  ? gt`Through ${{ proxy: browser.label ?? gt`a proxy` }}`
                  : gt`Direct connection`
            }
            more={
              ips &&
              (ips.length > 1 || ips[0]?.ip !== data.ip) &&
              ips.length > 0 && (
                <div>
                  <span>{gt`Public IPv4 addresses`}</span>
                  <span>
                    {ips
                      .map(({ ip, primary }) => (primary ? gt`${{ ip }} (default)` : ip))
                      .join(" · ")}
                  </span>
                </div>
              )
            }
          />
        )}
        {!!interfaces.data?.networkInterfaces?.length && (
          <PhoneInterfaces items={interfaces.data.networkInterfaces} />
        )}
        <InlineError error={interfaces.error} />
        <button type="button" data-network-recheck="" disabled={loading} onClick={checkAgain}>
          <RefreshCwIcon
            size={19}
            aria-hidden
            className={loading ? "motion-safe:animate-spin" : undefined}
          />
          {gt`Check again`}
        </button>
      </>
    );
  }
  return (
    <SettingsBlock
      title={
        <>
          <GlobeIcon className="size-4.5" />
          {gt({
            context: "desktop app: where this computer reaches the internet from",
          })`Public egress`}
        </>
      }
      action={
        <PillButton tone="ghost" disabled={!api || loading} onClick={checkAgain}>
          <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
          <T>Check again</T>
        </PillButton>
      }
    >
      {!api ? (
        <SettingsNote>{gt`Offline`}</SettingsNote>
      ) : (
        <>
          {egress.error ? (
            <InlineError error={egress.error} />
          ) : !data ? (
            <PacLoaderBlock size="sm" />
          ) : !data.ok ? (
            <SettingsNote>{gt`Could not find this computer's public address: ${{ error: data.error }}`}</SettingsNote>
          ) : (
            <dl>
              <NetworkValue label={gt`Public IP`} copy={data.ip}>
                {data.ip}
              </NetworkValue>
              <NetworkValue label={gt`Location`}>
                {egressPlace(data, locale) ?? gt`Unknown`}
              </NetworkValue>
              {/* Omit the network operator, which would name the hosting vendor. */}
              {data.timezone ? (
                <NetworkValue label={gt`Time zone`}>{data.timezone}</NetworkValue>
              ) : null}
              <NetworkValue label={gt`Checked`}>
                {gt`${{ time: new Date(data.checkedAt).toLocaleTimeString(locale) }} by ${{ service: data.source }}`}
              </NetworkValue>
            </dl>
          )}
          <dl>
            {typeof tunnel === "boolean" ? (
              <NetworkValue label={sharedEgress}>
                {tunnel
                  ? gt({ context: "egress tunnel state" })`On`
                  : gt({ context: "egress tunnel state" })`Off`}
              </NetworkValue>
            ) : null}
            <NetworkValue label={gt`Agent computer browser`}>
              {!browser
                ? gt`Unknown`
                : browser.enabled
                  ? gt`Through ${{ proxy: browser.label ?? gt`a proxy` }}`
                  : gt`Straight from this computer`}
            </NetworkValue>
            {ips && ips.length > 0 && (ips.length > 1 || !data?.ok || ips[0]?.ip !== data.ip) ? (
              <NetworkValue label={gt`Public IPv4 addresses`}>
                {ips.map(({ ip, primary }) => (
                  <div key={ip} className="font-mono">
                    {primary ? gt`${{ ip }} (default)` : ip}
                  </div>
                ))}
              </NetworkValue>
            ) : null}
          </dl>
        </>
      )}
    </SettingsBlock>
  );
}

function NetworkInterfaces({ api }: { readonly api: PacApi }) {
  const gt = useGT();
  const details = useApiGet<PacSystemDetails>(api, SYSTEM.details, undefined, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const interfaces = details.data?.networkInterfaces;
  if (!interfaces?.length) return null;
  return (
    <SettingsBlock
      title={
        <>
          <NetworkIcon className="size-4.5" />
          {gt`Network interfaces`}
        </>
      }
    >
      <dl>
        {interfaces.map((iface) => (
          <NetworkValue
            key={`${iface.name}:${iface.family}:${iface.address}`}
            label={
              <>
                {iface.name} <MiniBadge>{iface.family}</MiniBadge>
              </>
            }
            copy={iface.address}
          >
            {iface.cidr ?? iface.address}
          </NetworkValue>
        ))}
      </dl>
    </SettingsBlock>
  );
}
