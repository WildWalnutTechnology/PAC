import { msg, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PlusIcon,
  StarIcon,
} from "lucide-react";
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { DEFAULT_VARIANT_CHOICE_ID } from "@t3tools/shared/model";
import type { ModelPickerSidebar } from "~/components/chat/ModelPickerSidebar";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Switch } from "~/components/ui/switch";
import { registerModelPickerContent } from "~/modelPickerVisibility";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "~/providerInstances";
import { pacHaptic } from "../shell/pacPhone";
import { PhoneModelContext } from "./phoneModelContext";
import "./phoneChatSheets.css";

function markSheetOpen(sheet: HTMLElement | null) {
  if (sheet) return registerModelPickerContent(sheet.ownerDocument);
}

function AccountIcon({ entry }: { entry: ProviderInstanceEntry }) {
  return (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      className="size-6 shrink-0"
      iconClassName="size-6"
    />
  );
}

/** Selection takes effect immediately. Only mount search and its virtual list while browsing. */
export function PhoneModelSheet(props: {
  browsing: boolean;
  onBrowse: (open: boolean) => void;
  onDone: () => void;
  provider: ProviderInstanceEntry | null;
  label: string;
  picker: ReactNode;
  effort: ReactNode;
  footer: ReactNode;
  price: ReactNode;
}) {
  const gt = useGT();
  const { browsing, onBrowse, provider } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  const select = (open: boolean) => {
    onBrowse(open);
    heading.current?.focus({ preventScroll: true });
  };
  return (
    <PhoneModelContext value>
      <section data-phone-model-sheet="" ref={markSheetOpen}>
        <header data-phone-chat-sheet-heading="">
          {browsing ? (
            <button type="button" aria-label={gt`Back`} onClick={() => select(false)}>
              <ChevronLeftIcon size={23} />
            </button>
          ) : (
            <span />
          )}
          <h2 ref={heading} tabIndex={-1}>
            {browsing ? gt`Choose model` : gt`Model and reasoning`}
          </h2>
          <button type="button" aria-label={gt`Done`} onClick={props.onDone}>
            <CheckIcon size={22} />
          </button>
        </header>
        {browsing ? (
          props.picker
        ) : (
          <div data-phone-model-summary="">
            <button type="button" data-phone-choose-model="" onClick={() => select(true)}>
              {provider && <AccountIcon entry={provider} />}
              <span>
                <strong>{props.label}</strong>
                {provider && <small>{provider.displayName}</small>}
              </span>
              <ChevronRightIcon size={19} />
            </button>
            {props.effort}
            <div data-phone-model-footer="">{props.footer}</div>
            {props.price}
          </div>
        )}
      </section>
    </PhoneModelContext>
  );
}

/** A native menu handles arbitrary account names without a horizontal scroll or opening search. */
export function PhoneModelProviders(
  props: ComponentProps<typeof ModelPickerSidebar> & {
    describeUnavailable: (entry: ProviderInstanceEntry) => string;
  },
) {
  const m = useMessages();
  const { selectedInstanceId, instanceEntries, onSelectInstance } = props;
  const selected = instanceEntries.find((entry) => entry.instanceId === selectedInstanceId);
  return (
    <div data-phone-model-providers="">
      <label>
        {selected ? <AccountIcon entry={selected} /> : <StarIcon size={19} />}
        <span>{selected?.displayName ?? m(msg("Favorites"))}</span>
        <ChevronDownIcon size={16} />
        <select
          aria-label={m(msg("Providers"))}
          value={selectedInstanceId}
          onChange={(event) => {
            const id = event.currentTarget.value;
            const entry = instanceEntries.find((item) => item.instanceId === id);
            if (entry) onSelectInstance(entry.instanceId);
            else if (id === "favorites") onSelectInstance(id);
          }}
        >
          {props.showFavorites !== false && (
            <option value="favorites">{m(msg("Favorites"))}</option>
          )}
          {instanceEntries.map((entry) => {
            const unavailable = !isProviderInstancePickerReady(entry);
            const locked = props.disabledInstanceIds?.has(entry.instanceId);
            const disabled =
              locked ||
              (unavailable && !props.selectableUnavailableInstanceIds?.has(entry.instanceId));
            return (
              <option key={entry.instanceId} value={entry.instanceId} disabled={disabled}>
                {unavailable
                  ? props.describeUnavailable(entry)
                  : locked
                    ? (props.getDisabledInstanceTooltip?.(entry) ?? entry.displayName)
                    : entry.displayName}
              </option>
            );
          })}
        </select>
      </label>
      {props.onAddProvider && (
        <button type="button" onClick={props.onAddProvider} aria-label={m(msg("Add provider"))}>
          <PlusIcon size={21} />
        </button>
      )}
    </div>
  );
}

/** Workflow modes and arbitrary agent presets don't belong on an intensity scale. */
const effortScale = [
  DEFAULT_VARIANT_CHOICE_ID,
  "default",
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "extra",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];

export function hasPhoneEffortScale(choices: ReadonlyArray<{ id: string }>) {
  let previous = -1;
  for (const choice of choices) {
    const rank = effortScale.indexOf(choice.id.toLowerCase());
    if (rank <= previous) return false;
    previous = rank;
  }
  return choices.length > 1;
}

export function PhoneModelSwitch(props: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label data-phone-model-switch="">
      <span>{props.label}</span>
      <Switch
        data-effort-row
        checked={props.checked}
        onCheckedChange={props.onChange}
        aria-label={props.label}
      />
    </label>
  );
}

/** Preview discrete levels while dragging. Persist the final choice once, including keyboard input. */
export function PhoneEffortSlider(props: {
  label: string;
  choices: ReadonlyArray<{ id: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
}) {
  const { choices, value, onChange } = props;
  const [preview, setPreview] = useState<number | null>(null);
  const dragging = useRef(false);
  const index = preview ?? choices.findIndex((choice) => choice.id === value);
  const max = choices.length - 1;
  const current = choices[index];
  const commit = (step: number) => {
    const choice = choices[step];
    if (choice && choice.id !== value) onChange(choice.id);
    setPreview(null);
  };
  return (
    <label data-phone-effort-slider="">
      <span>
        {props.label}
        <strong>{current?.label}</strong>
      </span>
      <span data-phone-effort-track="" aria-hidden="true">
        <span style={{ width: `${(index * 100) / max}%` }} />
        {choices.map((choice, step) => (
          <i key={choice.id} data-filled={step <= index || undefined} />
        ))}
      </span>
      <input
        type="range"
        min={0}
        max={max}
        step={1}
        value={index}
        aria-label={props.label}
        aria-valuetext={current?.label}
        onPointerDown={() => {
          dragging.current = true;
        }}
        onPointerCancel={() => {
          dragging.current = false;
          setPreview(null);
        }}
        onPointerUp={(event) => {
          dragging.current = false;
          commit(event.currentTarget.valueAsNumber);
        }}
        onChange={(event) => {
          const step = event.currentTarget.valueAsNumber;
          pacHaptic("selection");
          if (dragging.current) setPreview(step);
          else commit(step);
        }}
      />
      <small aria-hidden="true">
        <span>{choices[0]?.label}</span>
        <span>{choices[max]?.label}</span>
      </small>
    </label>
  );
}
