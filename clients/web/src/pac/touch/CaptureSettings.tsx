import { useGT } from "gt-react";
import { ScanLineIcon } from "lucide-react";
import { Switch } from "~/components/ui/switch";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { playSnapShotSound } from "~/lib/snapShotSound";
import { PacSelect, SettingsBlock, SettingsLine } from "../settings/ui";

/** Use the same attachment preferences as the desktop coordinator. The
 * native action captures this app only, so it needs no global shortcut. */
export default function CaptureSettings() {
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.snapShotEnabled);
  const animations = useClientSettings((settings) => settings.snapShotAnimations);
  const sound = useClientSettings((settings) =>
    settings.snapShotPlaySound ? settings.snapShotSound : ("off" as const),
  );
  const title = gt`Enable snapshots`;
  const soundTitle = gt`Choose the sound played when capture starts.`;
  return (
    <SettingsBlock id="snap-shot" title={gt`Screenshots`}>
      <SettingsLine
        id="snap-shot-enabled"
        title={title}
        leading={<ScanLineIcon size={21} />}
        description={gt`Tap the capture button in PAC to attach the current view to a chat draft. Review the image before sending.`}
        control={
          <Switch
            aria-label={title}
            checked={enabled}
            onCheckedChange={(value) => void updateClientSettings({ snapShotEnabled: value })}
          />
        }
      />
      <SettingsLine
        id="snap-shot-sound"
        title={soundTitle}
        control={
          <PacSelect<"off" | "soft-pop" | "camera-shutter">
            label={soundTitle}
            disabled={!enabled}
            value={sound}
            options={[
              { value: "off", label: gt({ context: "snapshot sound turned off" })`Off` },
              { value: "soft-pop", label: gt`Whoosh (Default)` },
              {
                value: "camera-shutter",
                label: gt({ context: "name of a camera-shutter sound" })`Click`,
              },
            ]}
            onChange={(next) => {
              if (next !== "off") playSnapShotSound(next);
              void updateClientSettings(
                next === "off"
                  ? { snapShotPlaySound: false }
                  : { snapShotPlaySound: true, snapShotSound: next },
              );
            }}
          />
        }
      />
      <SettingsLine
        id="snap-shot-animations"
        title={gt`Animate snapshots`}
        control={
          <Switch
            aria-label={gt`Animate snapshots`}
            checked={animations}
            disabled={!enabled}
            onCheckedChange={(value) => void updateClientSettings({ snapShotAnimations: value })}
          />
        }
      />
    </SettingsBlock>
  );
}
