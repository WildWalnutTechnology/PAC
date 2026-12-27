/** Words the Bot page shows for kinds the logic returns (groups, schedules). */
import { useGT } from "gt-react";

import { describeCron, OTHER_GROUP } from "./botsPage.logic";

export function useGroupLabel() {
  const gt = useGT();
  return (key: string) => {
    switch (key) {
      case "routine":
        return gt({ context: "bot group" })`Daily routine`;
      case "engineering":
        return gt({ context: "bot group" })`Engineering`;
      case "external":
        return gt({ context: "bot group" })`External`;
      case OTHER_GROUP:
        return gt({ context: "bot group" })`Other`;
      default:
        return key;
    }
  };
}

/** A cron line in words ("Every weekday 09:00"). */
export function useCronLabel() {
  const gt = useGT();
  const weekdays = [
    gt`Sunday`,
    gt`Monday`,
    gt`Tuesday`,
    gt`Wednesday`,
    gt`Thursday`,
    gt`Friday`,
    gt`Saturday`,
  ];
  return (cron: string) => {
    const plan = describeCron(cron);
    switch (plan.kind) {
      case "daily":
        return gt`Every day ${{ time: plan.time }}`;
      case "weekdays":
        return gt`Every weekday ${{ time: plan.time }}`;
      case "weekly":
        return gt`Every ${{ weekday: weekdays[plan.weekday] ?? "" }} ${{ time: plan.time }}`;
      case "monthly":
        return gt`Day ${{ day: plan.day }} of every month ${{ time: plan.time }}`;
      case "every-minutes":
        return gt`Every ${{ count: plan.every }} minutes`;
      case "hourly":
        return gt`Every hour at minute ${{ minute: plan.minute }}`;
      default:
        return plan.cron;
    }
  };
}
