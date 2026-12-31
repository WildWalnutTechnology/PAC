import { Ellipsis, Zap } from "lucide-react";
import { plainWhen, statusWord, type Automation, type AutomationStatus } from "@/lib/automations";
import { t } from "@/lib/i18n";
import { SidebarPopoverMenu, type SidebarMenuItem } from "@/components/SidebarPopoverMenu";

type Props = {
  automation: Automation;
  status: AutomationStatus;
  title: string;
  line: string;
  busy: boolean;
  onOpen: () => void;
  onToggle: () => void;
  items: SidebarMenuItem[];
};

const action =
  "inline-flex min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-full text-ink-secondary hover:bg-inset hover:text-ink focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 pointer-coarse:min-h-10 pointer-coarse:min-w-10";

export function PacTriggerSummary({
  automation,
  status,
  title,
  line,
  busy,
  onOpen,
  onToggle,
  items,
}: Props) {
  const warning = status.state === "needs-you" || status.unfinished;
  const when = automation.schedule && plainWhen(automation.schedule);
  const subtitle = [when, line].filter(Boolean).join(" · ");
  return (
    <>
      <div className="flex items-start gap-2">
        <Zap size={14} aria-hidden className="mt-0.5 shrink-0 text-ink-secondary" />
        <button
          type="button"
          onClick={onOpen}
          className="min-w-0 flex-1 cursor-pointer text-start font-medium leading-snug wrap-anywhere text-ink hover:text-accent-text"
        >
          {title}
        </button>
        <span className={warning ? "text-[12px] text-warning" : "text-[12px] text-ink-secondary"}>
          {status.state === "working" && (
            <span
              aria-hidden
              className="me-1.5 inline-block size-1.5 rounded-full bg-success align-middle"
            />
          )}
          {statusWord(status)}
        </span>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 ps-[22px] text-[12px] text-ink-secondary">
        <span className="min-w-0 flex-1 basis-32 wrap-anywhere">{subtitle}</span>
        <div className="ms-auto flex items-center gap-1">
          {status.state !== "done" && (
            <button type="button" disabled={busy} onClick={onToggle} className={action + " px-2"}>
              {automation.enabled ? t("automations.pause") : t("automations.resume")}
            </button>
          )}
          <SidebarPopoverMenu
            items={items}
            ariaLabel={t("automations.more")}
            align="end"
            placement="below"
            triggerClassName={action}
            renderTrigger={() => <Ellipsis size={16} aria-hidden />}
          />
        </div>
      </div>
    </>
  );
}
