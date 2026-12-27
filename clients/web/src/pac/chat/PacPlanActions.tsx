import { useGT } from "gt-react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";

export function PacPlanActions(props: {
  copied: boolean;
  canSave: boolean;
  onCopy: () => void;
  onDownload: () => void;
  onSave: () => void;
}) {
  const gt = useGT();
  const actions = [
    {
      id: "copy",
      label: props.copied ? gt`Copied!` : gt`Copy to clipboard`,
      icon: props.copied ? "check" : "copy",
      onClick: props.onCopy,
    },
    {
      id: "download",
      label: gt`Download as markdown`,
      icon: "download",
      onClick: props.onDownload,
    },
    {
      id: "save",
      label: gt`Save to workspace`,
      icon: "save",
      onClick: props.onSave,
    },
  ] as const;
  return (
    <div
      role="group"
      aria-label={gt`Plan actions`}
      className="ms-auto flex shrink-0 items-center gap-1"
    >
      {actions.map((action) => (
        <Tooltip key={action.id}>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                type="button"
                aria-label={action.label}
                disabled={action.id === "save" && !props.canSave}
                onClick={action.onClick}
              />
            }
          >
            <PacMorphIcon name={action.icon} />
          </TooltipTrigger>
          <TooltipPopup>{action.label}</TooltipPopup>
        </Tooltip>
      ))}
    </div>
  );
}
