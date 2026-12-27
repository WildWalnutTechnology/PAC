import { isPacProduct } from "../product";
import { PacLoader } from "../cache/PacLoading";

/** A chat pane has something visible on its first paint, including while its route loads. */
export function ChatLoadingLogo() {
  return (
    <div
      data-pac-chat-preload=""
      className="flex h-full min-h-0 flex-1 items-center justify-center bg-pac-base"
    >
      <PacLoader size="xl" />
    </div>
  );
}

// Route modules can load before the thread view exists. Keep the surrounding shell mounted.
export const pacChatPending = isPacProduct()
  ? { pendingMs: 0, pendingMinMs: 0, pendingComponent: ChatLoadingLogo }
  : {};
