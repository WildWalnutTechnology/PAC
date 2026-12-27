import type { IngressStatus } from "@t3tools/pac-contracts";
import { json, type PacModule } from "../module.ts";
import type { IngressConfig } from "./client.ts";

export interface IngressService {
  status(): IngressStatus;
  publicUrl(rest: string): string | undefined;
  oauthCallback(): { url: string; serverId: string } | undefined;
}

// A self-hosted server must never inherit another installation's enrollment.
export function readIngressConfig(): IngressConfig | undefined {
  return undefined;
}

const local: IngressService = {
  status: () => ({ configured: false, connected: false, received: 0, duplicates: 0 }),
  publicUrl: () => undefined,
  oauthCallback: () => undefined,
};

export const ingressModule: PacModule = {
  name: "ingress",
  service: () => local,
  routes: () => [
    {
      method: "GET",
      path: "/pac/ingress/status",
      handle: async () => json(local.status()),
    },
  ],
};
