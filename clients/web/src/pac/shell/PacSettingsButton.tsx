import { useGT } from "gt-react";
import { SettingsIcon } from "lucide-react";

export function PacSettingsButton(props: {
  readonly settingsActive: boolean;
  readonly onOpenSettings: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-label={gt`Settings`}
      title={gt`Settings`}
      aria-current={props.settingsActive ? "page" : undefined}
      onClick={props.onOpenSettings}
      className="grid size-10 shrink-0 place-items-center rounded-lg text-foreground outline-none hover:bg-secondary aria-[current=page]:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      <SettingsIcon aria-hidden size={21} />
    </button>
  );
}
