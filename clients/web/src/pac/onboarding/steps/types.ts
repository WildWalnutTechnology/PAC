import type { EnvironmentId } from "@t3tools/contracts";
import type { OnboardingStepOutcome } from "@t3tools/pac-contracts";

import type { PacApi } from "../../api";

export interface OnboardingStepProps {
  readonly api: PacApi;
  readonly environmentId: EnvironmentId;
  readonly computerLabel: string;
  /** A save is running. */
  readonly busy: boolean;
  readonly complete: (outcome: OnboardingStepOutcome) => Promise<void>;
  readonly back: (() => void) | null;
}
