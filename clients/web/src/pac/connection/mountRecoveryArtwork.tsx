import { createRoot } from "react-dom/client";
import RecoveryArtwork from "./RecoveryArtwork";

export function mountRecoveryArtwork(artwork: HTMLElement, anchor: HTMLElement) {
  if (!artwork.isConnected) return;
  createRoot(artwork).render(
    <RecoveryArtwork
      appearance={document.documentElement.classList.contains("dark") ? "dark" : "light"}
      background="var(--pac-recovery-background)"
      anchorRef={{ current: anchor }}
    />,
  );
}
