import type { AppPublicAccess } from "@t3tools/pac-contracts";

export interface PublicAddress extends AppPublicAccess {
  origin: string | null;
}
