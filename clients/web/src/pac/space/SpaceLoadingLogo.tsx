import type { Ref } from "react";
import { ChatLoadingLogo } from "../chat/ChatLoadingLogo";

// Keep the entrance inside the project column so the file panel stays interactive.
export function SpaceLoadingLogo({ ref, fading }: { ref?: Ref<HTMLDivElement>; fading?: boolean }) {
  return (
    <div
      ref={ref}
      data-work-preload=""
      className={fading ? "pointer-events-none absolute inset-0 z-20" : "absolute inset-0 z-20"}
    >
      <ChatLoadingLogo />
    </div>
  );
}
