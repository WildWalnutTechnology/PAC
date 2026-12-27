export const CLOUD_SIMULATOR_NAME = "PAC_Cloud_Android";

export const CLOUD_SIMULATOR = {
  status: "/pac/cloud-simulator",
  install: "/pac/cloud-simulator",
  remove: "/pac/cloud-simulator",
} as const;

export type CloudSimulatorState =
  | "ready"
  | "unsupported"
  | "resources-unavailable"
  | "insufficient-memory"
  | "insufficient-storage"
  | "no-kvm"
  | "missing-java"
  | "missing-tools"
  | "device-conflict"
  | "installing"
  | "installed"
  | "failed";

export interface CloudSimulatorStatus {
  state: CloudSimulatorState;
  availableMemoryBytes: number | null;
  requiredMemoryBytes: number;
  availableDiskBytes: number | null;
  requiredDiskBytes: number;
}

export interface CloudSimulatorInstallRequest {
  acceptSdkTerms: true;
}
