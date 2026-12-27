import { createContext, useContext } from "react";

import { useTouchNavigation } from "./navigation";

export const PhoneWindowNavigation = createContext<{
  readonly back: () => void;
  readonly close: () => void;
} | null>(null);

/** Window-owned navigation still minimizes or closes the same live session. */
export function usePhoneWindowNavigation() {
  const actions = useContext(PhoneWindowNavigation);
  const { home } = useTouchNavigation();
  return actions ?? { back: home, close: home };
}
