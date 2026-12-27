import { useMediaQuery } from "~/hooks/useMediaQuery";
import { usePanelNavigationSuppression } from "~/panelAnimations";
import { isPacProduct } from "../product";

/** Keep the app's chat transition local to its right panel. A restored layout paints in place. */
export function useChatPanelMotion(
  threadKey: string,
  open: boolean,
  settings: { active: boolean; durationMs: number },
) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const useDefault = isPacProduct() && !reduced && settings.durationMs === 0;
  const navigating = usePanelNavigationSuppression(threadKey, useDefault);
  if (useDefault && !navigating) return open ? 280 : 150;
  return settings.active ? settings.durationMs : 0;
}
