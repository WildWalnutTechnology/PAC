import type { AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { buildThreadRouteParams } from "~/threadRoutes";

export async function navigateToThread(router: AnyRouter, threadRef: ScopedThreadRef) {
  return router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}
