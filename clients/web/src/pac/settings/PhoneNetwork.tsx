import type { DesktopEgress, PacLoginAddress, PacNetworkInterface } from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  GlobeIcon,
  NetworkIcon,
  RefreshCwIcon,
  Repeat2Icon,
  ShieldAlertIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useImperativeHandle,
  useRef,
} from "react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { egressPlace } from "../desktop/widgets.logic";
import { usePhoneWindowNavigation } from "../touch/PhoneWindowNavigation";
import "./phoneNetwork.css";

const Refresh = createContext<RefObject<(() => void) | null> | null>(null);

export function usePhoneNetworkRefresh(refresh: () => void) {
  const controller = use(Refresh);
  useImperativeHandle(controller, () => refresh, [refresh]);
}

function Header(props: {
  readonly title: string;
  readonly label: string | undefined;
  readonly refresh: () => void;
  readonly connected: boolean;
}) {
  const gt = useGT();
  const { back } = usePhoneWindowNavigation();
  return (
    <header data-network-header="">
      <button type="button" data-pac-phone-circle="" onClick={back} aria-label={gt`Back`}>
        <ChevronLeftIcon size={22} aria-hidden />
      </button>
      <div className="min-w-0 text-center">
        <h1>{props.title}</h1>
        <p className="truncate">{props.label}</p>
      </div>
      <button
        type="button"
        data-pac-phone-circle=""
        disabled={!props.connected}
        onClick={props.refresh}
        aria-label={gt`Refresh`}
      >
        <RefreshCwIcon size={21} aria-hidden />
      </button>
    </header>
  );
}

export function PhoneNetwork(props: {
  readonly standalone: boolean;
  readonly connected: boolean;
  readonly title: string;
  readonly label: string | undefined;
  readonly tab: string;
  readonly tabs: ReactNode;
  readonly children: ReactNode;
}) {
  const controller = useRef<(() => void) | null>(null);
  return (
    <div data-phone-network={props.tab} data-standalone={props.standalone}>
      <div data-network-stack="">
        {props.standalone && (
          <Header
            title={props.title}
            label={props.label}
            connected={props.connected}
            refresh={() => controller.current?.()}
          />
        )}
        {props.tabs}
        <Refresh value={controller}>{props.children}</Refresh>
      </div>
    </div>
  );
}

function CopyAddress(props: { readonly ip: string; readonly children: ReactNode }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <button
      type="button"
      data-copied={isCopied || undefined}
      aria-label={isCopied ? gt`Copied` : gt`Copy IP for ${{ device: props.ip }}`}
      onClick={() => copyToClipboard(props.ip)}
    >
      {props.children}
      {isCopied && <CheckIcon size={22} aria-hidden />}
    </button>
  );
}

export function PhonePublicAddress(props: {
  readonly data: DesktopEgress & { readonly ok: true };
  readonly shared: string;
  readonly tunnel: boolean | undefined;
  readonly browser: string;
  readonly onEgress: () => void;
  readonly more: ReactNode;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { data } = props;
  return (
    <>
      <div data-network-public="">
        <GlobeIcon size={91} strokeWidth={1} aria-hidden />
        <span>{gt`Public IP`}</span>
        <strong>{data.ip}</strong>
        <div className="mt-auto flex items-center justify-between gap-3">
          <span>
            {[egressPlace(data, locale), data.timezone].filter(Boolean).join(" · ") || data.source}
          </span>
          <CopyAddress ip={data.ip}>
            <CopyIcon size={22} aria-hidden />
          </CopyAddress>
        </div>
      </div>
      <div data-network-rows="">
        <div>
          <span>{gt`Last checked`}</span>
          <span>{new Date(data.checkedAt).toLocaleTimeString(locale, { hour12: false })}</span>
        </div>
        <button type="button" onClick={props.onEgress}>
          <span>{props.shared}</span>
          <span>
            {props.tunnel == null
              ? gt`Unknown`
              : props.tunnel
                ? gt({ context: "egress tunnel state" })`On`
                : gt({ context: "egress tunnel state" })`Off`}
            <ChevronRightIcon size={17} aria-hidden />
          </span>
        </button>
        <div>
          <span>{gt`Agent computer browser`}</span>
          <span>{props.browser}</span>
        </div>
        {props.more}
      </div>
    </>
  );
}

export function PhoneInterfaces({ items }: { readonly items: readonly PacNetworkInterface[] }) {
  const gt = useGT();
  return (
    <>
      <h2 data-network-label="">{gt`Network interfaces`}</h2>
      <div data-network-rows="interfaces">
        {items.map((item) => {
          const Icon = item.internal ? Repeat2Icon : NetworkIcon;
          return (
            <CopyAddress key={item.name + item.family + item.address} ip={item.address}>
              <Icon size={22} strokeWidth={1.75} aria-hidden />
              <span className="grid min-w-0 gap-0.5 text-start">
                <span>{item.name}</span>
                <small>{item.cidr ?? item.address}</small>
              </span>
              <span>{item.family}</span>
            </CopyAddress>
          );
        })}
      </div>
    </>
  );
}

export function PhoneLoginLine(props: {
  readonly entry: PacLoginAddress;
  readonly source: string;
  readonly time: string;
  readonly who: string;
  readonly count: string;
  readonly failed: boolean;
}) {
  const gt = useGT();
  const { entry, failed } = props;
  const fromPublicNetwork = entry.source === "public" || entry.source === "gateway";
  const Icon = failed ? ShieldAlertIcon : fromPublicNetwork ? GlobeIcon : NetworkIcon;
  return (
    <div data-network-login={failed ? "failed" : fromPublicNetwork ? "public" : "private"}>
      <span>
        <Icon aria-hidden size={24} strokeWidth={1.75} />
      </span>
      <div className="grid min-w-0 flex-1 gap-2">
        <strong>{entry.ip}</strong>
        <small>
          {[props.source, entry.region ?? (fromPublicNetwork && gt`Region unknown`), props.time]
            .filter(Boolean)
            .join(" · ")}
        </small>
        {props.who && <small>{props.who}</small>}
      </div>
      <span>{props.count}</span>
    </div>
  );
}
