import { useRef, type ComponentProps } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AttachmentImage } from "~/components/media/AttachmentImage";
import { useChatImage, useChatImageProximity } from "../cache/useChatImage";

import { revealAfterPhoneWait } from "../cache/phoneReveal";
import { PacSkeleton } from "../PacSkeletons";

/** Sent photos share the transcript cache once the optimistic local preview has a server URL. */
export function TranscriptAttachmentImage({
  environmentId,
  attachmentId,
  single,
  ...props
}: ComponentProps<typeof AttachmentImage> & {
  environmentId: EnvironmentId;
  attachmentId: string;
  single?: boolean;
}) {
  const started = useRef<number | null>(null);
  const { near, observe } = useChatImageProximity();
  const cached = useChatImage(
    environmentId,
    { _tag: "attachment", attachmentId },
    props.src ? { _tag: "Success", url: props.src, expiresAt: 0 } : { _tag: "Loading" },
    true,
    null,
    near,
  );
  if (cached === null) {
    return (
      <span
        aria-hidden
        data-pac-media-frame=""
        data-pac-image-preload=""
        style={props.style}
        ref={(node) => {
          if (node && near && started.current === null) started.current = performance.now();
          return observe(node);
        }}
        data-pac-preload-motion={near ? "" : undefined}
        className={props.className}
      >
        {near ? <PacSkeleton className="size-full" /> : null}
      </span>
    );
  }
  const frame =
    (null);
  return (
    <AttachmentImage
      {...props}
      style={
        (props.style)
      }
      onLoad={(event) => {
        revealAfterPhoneWait(event.currentTarget, started.current);
        started.current = null;
        props.onLoad?.(event);
      }}
      src={cached?.src ?? props.src}
      loading={cached ? "eager" : props.loading}
    />
  );
}
