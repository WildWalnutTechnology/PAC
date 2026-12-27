import type { McpServerInfo, McpServerPreset, McpServerPreview } from "@t3tools/pac-contracts";
import { part, plural, useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  EllipsisIcon,
  GlobeIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  StoreIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { useDiscoverExtensions } from "../memory/useMemoryNav";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneDictation } from "../touch/PhoneDictation";
import { usePacComputer } from "../usePacApi";
import { ConnectorIcon } from "./ConnectorCatalog";
import type { ConnectorToolFilter } from "./ConnectorsPage";
import { serverIconId } from "./connectorStatus.logic";
import { matchesQuery, type ConnectorRow } from "./data.logic";
import { InlineError } from "./ui";
import "./phoneConnectors.css";

function Search(props: { value: string; change: (query: string) => void; label: string }) {
  return (
    <div data-connector-search="">
      <SearchIcon size={21} />
      <input
        type="search"
        aria-label={props.label}
        placeholder={props.label}
        value={props.value}
        onChange={(event) => props.change(event.currentTarget.value)}
      />
      <PhoneDictation value={props.value} onText={props.change} />
    </div>
  );
}

type Filter = "all" | "connected" | "work" | "dev";

export function PhoneConnectorList(props: {
  rows: readonly ConnectorRow[];
  presets: readonly McpServerPreset[];
  labels: Record<ConnectorRow["state"], string>;
  loading: boolean;
  error: unknown;
  retry: () => void;
  query: string;
  search: (value: string) => void;
  manage: (name: string) => void;
  add: (preset?: McpServerPreset) => void;
  signIn: (row: ConnectorRow) => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const market = useDiscoverExtensions();
  const [filter, select] = useState<Filter>("all");
  const [extra, setExtra] = useState(false);
  const categories = new Map(props.presets.map((preset) => [preset.id, preset.category]));
  const connected = props.rows.filter((row) => row.state === "connected");
  const configured = new Set(props.rows.map((row) => row.presetId));
  const rows = (filter === "connected" ? connected : props.rows).filter(
    (row) =>
      (filter === "all" ||
        filter === "connected" ||
        (row.presetId && categories.get(row.presetId) === filter)) &&
      matchesQuery(props.query, row.name, row.title, row.description),
  );
  const available =
    !props.loading &&
    !props.error &&
    filter !== "connected" &&
    (props.query.trim() || filter !== "all" || props.rows.length === 0)
      ? props.presets.filter(
          (preset) =>
            !configured.has(preset.id) &&
            (filter === "all" || filter === preset.category) &&
            matchesQuery(props.query, preset.id, preset.title, preset.description),
        )
      : [];
  const categoriesShown = [
    ["all", gt`All`],
    ["connected", `${gt`Connected`} ${connected.length}`],
    ["work", gt`Office & collaboration`],
    ["dev", gt`Development`],
  ] as const;

  return (
    <div data-phone-connectors="list">
      <div data-connector-actions="">
        <button type="button" onClick={() => market("mcp")}>
          <StoreIcon size={18} />
          {gt`Market`}
        </button>
        <button type="button" data-strong="" onClick={() => props.add()}>
          <PlusIcon size={18} />
          {gt`Add custom MCP`}
        </button>
      </div>
      <Search value={props.query} change={props.search} label={gt`Search connectors`} />
      <div data-connector-chips="">
        {categoriesShown.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={key === filter} onClick={() => select(key)}>
            {label}
          </button>
        ))}
      </div>
      <div data-connector-heading="">
        <h2>{filter === "connected" ? gt`Connected` : gt`Configured`}</h2>
        <span>{gt`${plural({ count: rows.length }, { one: part`${{ count: rows.length }} service`, other: part`${{ count: rows.length }} services` })}`}</span>
      </div>
      {props.loading && <Spinner />}
      {props.error != null && (
        <>
          <InlineError error={props.error} />
          <button type="button" data-connector-pill="" onClick={props.retry}>{gt`Retry`}</button>
        </>
      )}
      {!props.loading && !props.error && rows.length === 0 && (
        <p data-connector-caption="">
          {props.query.trim()
            ? gt`No connected services match your search`
            : gt`Nothing connected yet`}
        </p>
      )}
      {rows.map((row) => (
        <div data-connector-service="" key={row.name}>
          <button type="button" onClick={() => props.manage(row.name)}>
            <ConnectorIcon id={serverIconId(row.name, row.presetId)} title={row.title} size="lg" />
            <span>
              <strong>{row.title}</strong>
              <small data-connector-tone={row.tone}>
                {props.labels[row.state]} ·{" "}
                {gt`${plural({ count: row.toolCount }, { one: part`${{ count: row.toolCount }} tool`, other: part`${{ count: row.toolCount }} tools` })}`}
              </small>
            </span>
          </button>
          {row.state === "signin" ? (
            <button
              type="button"
              data-connector-pill=""
              data-strong=""
              onClick={() => props.signIn(row)}
            >{gt`Sign in`}</button>
          ) : (
            <button
              type="button"
              data-connector-pill=""
              onClick={() => props.manage(row.name)}
            >{gt`Manage`}</button>
          )}
        </div>
      ))}
      {props.rows.length > 0 && (
        <p data-connector-caption="">{gt`Only healthy services with enabled tools count as connected.`}</p>
      )}
      {available.length > 0 && (
        <>
          <div data-connector-heading="">
            <h2>{gt`Available connectors`}</h2>
          </div>
          {available.map((preset) => (
            <div data-connector-service="" key={preset.id}>
              <button type="button" onClick={() => props.add(preset)}>
                <ConnectorIcon id={preset.id} title={preset.title} size="lg" />
                <span>
                  <strong>{preset.title}</strong>
                  <small>{preset.description}</small>
                </span>
                <ChevronRightIcon size={17} />
              </button>
            </div>
          ))}
        </>
      )}
      <button
        type="button"
        data-connector-extra=""
        aria-expanded={extra}
        onClick={() => setExtra(!extra)}
      >
        {gt`Other tools on this computer`}
        <ChevronRightIcon size={18} />
      </button>
      {extra && props.children}
    </div>
  );
}

export function PhoneConnectorDialog(props: {
  title: string;
  subtitle?: string;
  close: () => void;
  busy: boolean;
  manage?: () => void;
  detail?: boolean;
  market?: boolean;
  children: ReactNode;
  footer: ReactNode;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const close = () => {
    if (!props.busy) props.close();
  };
  usePhonePageBack(close);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        variant="fullscreen"
        showCloseButton={false}
        data-phone-connectors={props.detail ? "detail" : props.market ? "market" : "form"}
      >
        <header>
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={props.detail ? gt`Back` : gt`Close`}
            disabled={props.busy}
            onClick={close}
          >
            {props.detail ? <ChevronLeftIcon size={21} /> : <XIcon size={21} />}
          </button>
          <div>
            <DialogTitle>{props.title}</DialogTitle>
            {!props.market && <small>{props.subtitle ?? computer?.label}</small>}
          </div>
          {props.manage && (
            <button
              type="button"
              data-pac-phone-circle=""
              disabled={props.busy}
              onClick={props.manage}
              aria-label={gt`More`}
            >
              <EllipsisIcon size={23} />
            </button>
          )}
        </header>
        <div data-connector-scroll="">{props.children}</div>
        <footer>{props.footer}</footer>
      </DialogPopup>
    </Dialog>
  );
}

export function PhoneConnectorIdentity(props: {
  title: string;
  id: string;
  description?: string | undefined;
}) {
  return (
    <div data-connector-identity="">
      <ConnectorIcon title={props.title} id={props.id} size="lg" />
      <div>
        <strong>{props.title}</strong>
        {props.description && <small>{props.description}</small>}
      </div>
    </div>
  );
}

export function PhoneMarketToolReview(props: { preview: McpServerPreview; endpoint: string }) {
  const gt = useGT();
  return (
    <>
      <div data-connector-fields="">
        <label className="flex flex-col">
          {gt`Server address`}
          <span data-connector-address="">{props.endpoint}</span>
        </label>
      </div>
      <div data-connector-preview="">
        <h2>{gt`Preview tools`}</h2>
        {props.preview.tools.map((tool) => (
          <div key={tool.name}>
            <GlobeIcon size={20} />
            <span>{tool.name}</span>
            <small>{tool.readOnly ? gt`Read only` : gt`Can write`}</small>
          </div>
        ))}
        <p data-connector-caption="">{gt`Review what each tool can do before connecting.`}</p>
      </div>
    </>
  );
}

export function PhoneConnectorReview({
  preview,
  signedIn = false,
  endpoint,
}: {
  preview: McpServerPreview;
  signedIn?: boolean;
  endpoint?: string;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const count = preview.tools.length;
  const limited = count > 4 && !expanded;
  return (
    <>
      <div data-connector-card="result">
        <strong>
          <CircleCheckIcon size={21} />
          {signedIn ? gt`Signed in` : gt`Test succeeded`}
        </strong>
        {signedIn ? (
          <p>{gt`Review the tools before confirming this connection.`}</p>
        ) : (
          <code>{endpoint}</code>
        )}
      </div>
      <div data-connector-card="preview">
        <div>
          <strong>{gt`${plural({ count }, { one: part`${{ count }} tool`, other: part`${{ count }} tools` })}`}</strong>
          {limited ? (
            <button
              type="button"
              aria-label={gt`Show all`}
              onClick={() => setExpanded(true)}
            >{gt`Showing the first 4`}</button>
          ) : (
            <span>{gt`Access`}</span>
          )}
        </div>
        {(limited ? preview.tools.slice(0, 4) : preview.tools).map((tool) => (
          <div key={tool.name}>
            <code>{tool.name}</code>
            <span>{tool.readOnly ? gt`Read only` : gt`Can write`}</span>
          </div>
        ))}
      </div>
      {!signedIn && (
        <p data-connector-caption="">{gt`Once connected, Agents on this computer can use the tools you allow.`}</p>
      )}
    </>
  );
}

export function PhoneConnectorToolbar(props: {
  total: number;
  filter: ConnectorToolFilter;
  onFilterChange: (filter: ConnectorToolFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
}) {
  const gt = useGT();
  const filters = [
    ["all", `${gt`All`} ${props.total}`],
    ["read", gt`Read only`],
    ["write", gt`Can write`],
  ] as const;
  return (
    <>
      <div data-connector-filter="">
        {filters.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-pressed={key === props.filter}
            onClick={() => props.onFilterChange(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <Search value={props.query} change={props.onQueryChange} label={gt`Search tools`} />
      {props.filter !== "all" && (
        <h2 data-connector-filter-heading="">
          {props.filter === "write" ? gt`Writable tools` : gt`Read-only tools`}
        </h2>
      )}
    </>
  );
}

export function PhoneConnectorDetail(props: {
  server: McpServerInfo;
  row: ConnectorRow;
  status: string;
  busy: "sync" | "remove" | null;
  error: unknown;
  disabled: boolean;
  sync: () => void;
  disconnect: () => void;
  signIn: () => void;
  close: () => void;
  children: ReactNode;
  warning: ReactNode;
}) {
  const gt = useGT();
  const [manage, setManage] = useState(false);
  const [confirming, confirm] = useState(false);
  const { server, row } = props;
  const close = () => {
    if (confirming) confirm(false);
    else if (manage) setManage(false);
    else props.close();
  };
  const busy = props.busy !== null;
  const enabled = server.enabledToolCount;
  const detail =
    row.state === "inactive" && row.toolCount
      ? gt`All tools are off. Turn on at least one to use this service.`
      : row.state === "connected" && enabled !== undefined
        ? gt`${plural({ count: enabled }, { one: part`${{ count: enabled }} tool enabled`, other: part`${{ count: enabled }} tools enabled` })}`
        : row.state === "down"
          ? server.healthError
          : undefined;
  return (
    <PhoneConnectorDialog
      title={row.title}
      subtitle={gt`MCP · ${{ type: server.transport.toUpperCase() }}`}
      detail
      busy={busy}
      close={close}
      {...(!manage ? { manage: () => setManage(true) } : {})}
      footer={
        manage ? (
          <>
            <button type="button" disabled={busy} onClick={close}>{gt`Cancel`}</button>
            <button
              type="button"
              data-danger=""
              disabled={props.disabled || busy}
              onClick={() => (confirming ? props.disconnect() : confirm(true))}
            >
              {props.busy === "remove" && <Spinner size="sm" />}
              {gt`Disconnect`}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={busy || props.disabled || server.disabled}
              onClick={props.sync}
            >
              {props.busy === "sync" ? <Spinner size="sm" /> : <RefreshCwIcon size={18} />}
              {gt`Sync tools`}
            </button>
            <button
              type="button"
              disabled={busy}
              data-strong=""
              onClick={() => (row.state === "signin" ? props.signIn() : setManage(true))}
            >
              {row.state === "signin" ? gt`Sign in` : gt`Manage`}
            </button>
          </>
        )
      }
    >
      <div data-connector-summary={row.tone}>
        <div>
          <ConnectorIcon title={row.title} id={serverIconId(row.name, row.presetId)} size="lg" />
          <div>
            <strong data-connector-tone={row.tone}>{props.status}</strong>
            <code>{server.endpoint}</code>
          </div>
        </div>
        {detail && <p>{detail}</p>}
      </div>
      <InlineError error={props.error} />
      {manage ? (
        <>
          {confirming && (
            <p data-connector-card="confirm" role="alert">
              {gt`Disconnect ${{ name: row.title }}? Agents on this computer will lose access to its tools.`}
            </p>
          )}
          {props.warning}
        </>
      ) : (
        props.children
      )}
    </PhoneConnectorDialog>
  );
}
