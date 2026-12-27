import type { ComponentProps } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AttachmentImage } from "~/components/media/AttachmentImage";
import { useChatImage, useChatImageProximity } from "../cache/useChatImage";
import { PacSkeleton } from "../PacSkeletons";

/** Sent photos share the transcript cache once the optimistic local preview has a server URL. */
export function TranscriptAttachmentImage({
  environmentId,
  attachmentId,
  ...props
}: ComponentProps<typeof AttachmentImage> & {
  environmentId: EnvironmentId;
  attachmentId: string;
}) {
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
        ref={observe}
        data-pac-preload-motion={near ? "" : undefined}
        className={props.className}
      >
        {near ? <PacSkeleton className="size-full" /> : null}
      </span>
    );
  }
  return (
    <AttachmentImage
      {...props}
      src={cached?.src ?? props.src}
      loading={cached ? "eager" : props.loading}
    />
  );
}
