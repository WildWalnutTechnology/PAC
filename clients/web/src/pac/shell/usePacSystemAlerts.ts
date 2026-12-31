import { useGT, useLocale } from "gt-react";
import { useEffect } from "react";

import { useAccountDetails } from "../account/useAccountDetails";
import { expiryAlerts } from "../settings/notificationPrefs.logic";
import { showPacSystemNotification } from "../settings/notificationPrefs";

const EXPIRY_KEY = "pac:expiry-alerts";

function announcedExpiries(): Set<string> {
  try {
    return new Set(JSON.parse(window.localStorage.getItem(EXPIRY_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** Account-wide subscription notices. */
export function usePacSystemAlerts(): void {
  const gt = useGT();
  const locale = useLocale();
  const { details } = useAccountDetails();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- raises a system notification once per threshold when a subscription is about to end.
  useEffect(() => {
    if (details === null) return;
    const announced = announcedExpiries();
    for (const alert of expiryAlerts(details.computers, Date.now(), announced)) {
      announced.add(alert.key);
      showPacSystemNotification(
        "subscription",
        gt`Subscription ending`,
        gt`${{ name: alert.label }} ends on ${{ date: new Date(alert.endsAt).toLocaleDateString(locale) }}. Its data is removed then.`,
      );
    }
    try {
      window.localStorage.setItem(EXPIRY_KEY, JSON.stringify([...announced]));
    } catch {
      // Without storage the alert may show again next start.
    }
  }, [details, gt, locale]);
}
