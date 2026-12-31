import type { RefObject } from "react";
import { ChatLoadingLogo } from "../chat/ChatLoadingLogo";

// Keep the entrance inside the project column so the file panel stays interactive.
export function SpaceLoadingLogo({
  ref,
  fading,
  inline,
}: {
  ref?: RefObject<HTMLDivElement | null>;
  fading?: boolean;
  inline?: boolean;
}) {
  return (
    <div
      ref={ref}
      data-work-preload=""
      className={
        inline
          ? "h-full min-h-0 flex-1"
          : fading
            ? "pointer-events-none absolute inset-0 z-20"
            : "absolute inset-0 z-20"
      }
    >
      <ChatLoadingLogo />
    </div>
  );
}
