import { useMessages, useGT } from "gt-react";
import { memo, useRef } from "react";
import { CheckIcon, CopyIcon, LinkIcon, type LucideIcon } from "lucide-react";
import { Button } from "../ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
// PAC: morph the shared control in the PAC product.
import { PacMorphIcon } from "~/pac/PacMorphIcon";
import { isPacPhoneDevice } from "~/pac/shell/pacPhone";
import { isPacProduct } from "~/pac/product";

export const MessageCopyButton = memo(function MessageCopyButton({
  text,
  label: labelProp,
  icon: Icon = CopyIcon,
  extraFlavors,
  size = "xs",
  variant = "outline",
  className,
}: {
  text: string;
  label?: string;
  icon?: LucideIcon;
  extraFlavors?: Readonly<Record<string, string>>;
  size?: "xs" | "icon-xs";
  variant?: "outline" | "ghost";
  className?: string;
}) {
  const m = useMessages();
  const gt = useGT();
  const idleLabel = labelProp ?? gt`Copy message`;
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error: Error) => showAnchoredCopyErrorToast(ref, error, m),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
    ...(extraFlavors ? { extraFlavors } : {}),
  });
  const label = isCopied ? gt`Copied` : idleLabel;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          onClick={() => copyToClipboard(text)}
          ref={ref}
          type="button"
          size={size}
          variant={variant === "ghost" ? "ghost-muted" : variant}
          className={className}
        />
      }
      label={
        <>
          <p>{label}</p>
        </>
      }
    >
      {isPacProduct() && (Icon === CopyIcon || (Icon === LinkIcon && isPacPhoneDevice())) ? (
        <PacMorphIcon name={isCopied ? "check" : Icon === LinkIcon ? "link" : "copy"} size={14} />
      ) : isCopied ? (
        <CheckIcon className="size-3 text-primary" />
      ) : (
        <Icon className="size-3" />
      )}
    </SharedTooltipTrigger>
  );
});
