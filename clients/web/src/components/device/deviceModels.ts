import {
  resolveDeviceModelId,
  type DeviceAccessorySource,
  type DeviceModelSource,
} from "@t3tools/client-runtime/device/model";
import type { DevicePlatform } from "@t3tools/contracts";
// The renderer falls back to its procedural frame. Operators may supply
// locally licensed device models without changing imports or checking them in.
const files = import.meta.glob<string>("./models/*.glb", {
  eager: true,
  query: "?url",
  import: "default",
});

export function deviceModel(platform: DevicePlatform, name: string): DeviceModelSource | null {
  const id = resolveDeviceModelId(platform, name);
  const url = id && files['./models/' + id + '.glb'];
  return id && url ? { id, url } : null;
}

export function deviceKeyboard(
  platform: DevicePlatform,
  name: string,
): DeviceAccessorySource | null {
  const modelId = resolveDeviceModelId(platform, name);
  const id = "ipad-pro-13-m5-magic-keyboard";
  const url = files['./models/' + id + '.glb'];
  return modelId === "ipad-pro-13-m5" && url ? { id, modelId, url } : null;
}
