import type { RuntimeMode } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";
import { use, useState, type ReactElement } from "react";
import type { RuntimeModeOption } from "~/components/chat/ComposerFooterControls";
import { useComposerMenuProps } from "~/components/chat/composerEventScope";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  RuntimeModeLimitsTargetContext,
  useProviderRuntimeModeLimits,
} from "~/state/runtimeModeLimits";
import { useDuoLayout } from "./useDuoLayout";
import "./phoneChatSheets.css";

export function PhoneChatSheetHeading({
  title,
  close,
  confirm,
  disabled,
}: {
  readonly title: string;
  readonly close: () => void;
  readonly confirm?: () => void;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  return (
    <header data-phone-chat-sheet-heading="">
      <button type="button" onClick={close} aria-label={gt`Close`}>
        <XIcon size={20} />
      </button>
      <h2>{title}</h2>
      {confirm && (
        <button type="button" onClick={confirm} disabled={disabled} aria-label={gt`Done`}>
          <CheckIcon size={22} />
        </button>
      )}
    </header>
  );
}

interface PermissionProps {
  readonly mode: RuntimeMode;
  readonly options: ReadonlyArray<RuntimeModeOption>;
  readonly onChange: (mode: RuntimeMode) => void;
}

/** Re-check policy on every open, just as the desktop permission menu does. */
function PermissionChoices({
  mode,
  options,
  onChange,
  close,
}: PermissionProps & { readonly close: () => void }) {
  const gt = useGT();
  useProviderRuntimeModeLimits(use(RuntimeModeLimitsTargetContext), "picker");
  const [chosen, setChosen] = useState(mode);
  const enabled = options.some(
    (option) => option.mode === chosen && option.disabledReason === undefined,
  );
  const title = gt`Run permissions`;
  return (
    <>
      <PhoneChatSheetHeading
        title={title}
        close={close}
        disabled={!enabled}
        confirm={() => {
          if (!enabled) return;
          if (chosen !== mode) onChange(chosen);
          close();
        }}
      />
      <fieldset data-phone-permissions="">
        <legend className="sr-only">{title}</legend>
        {options.map((option) => (
          <label key={option.mode}>
            <span>
              <strong>{option.label}</strong>
              <span>{option.disabledReason ?? option.description}</span>
            </span>
            <input
              type="radio"
              name="phone-runtime-mode"
              disabled={option.disabledReason !== undefined}
              checked={chosen === option.mode}
              onChange={() => setChosen(option.mode)}
            />
            <span aria-hidden>
              {chosen === option.mode && <CheckIcon size={14} strokeWidth={3} />}
            </span>
          </label>
        ))}
      </fieldset>
    </>
  );
}

export function PhonePermissionPicker({
  trigger,
  open,
  setOpen,
  ...props
}: PermissionProps & {
  readonly trigger: ReactElement;
  readonly open: boolean;
  readonly setOpen: (show: boolean) => void;
}) {
  const menuProps = useComposerMenuProps();
  // The Duo sheet is pinned to a pane. Flipping around its trigger makes
  // WebKit alternate between the two available heights on every frame.
  const duo = useDuoLayout();
  const gt = useGT();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverPopup
        {...menuProps}
        collisionAvoidance={duo ? { side: "none", align: "none" } : undefined}
        data-pac-chat-sheet="permissions"
        aria-label={gt`Run permissions`}
        padding="none"
        touchBackdrop
      >
        <PermissionChoices {...props} close={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}
