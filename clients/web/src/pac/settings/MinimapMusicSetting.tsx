import { useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";

import { requestMinimapAudio, useMinimapMusicSetting } from "../minimap/minimapMusicSettings";

export function MinimapMusicSetting() {
  const gt = useGT();
  const [enabled, setEnabled] = useMinimapMusicSetting();
  const [request, setRequest] = useState<"idle" | "pending" | "failed">("idle");
  const title = gt`Chat timeline music visualization`;
  const openRecordingSettings = () =>
    window.desktopBridge?.openSystemSettings("screen-recording").catch(() => false);

  async function changeEnabled(next: boolean) {
    if (!next) {
      setEnabled(false);
      setRequest("idle");
      return;
    }

    setRequest("pending");
    try {
      const { audio } = await requestMinimapAudio();
      audio.stop();
      setEnabled(true);
      setRequest("idle");
    } catch {
      setRequest("failed");
      void openRecordingSettings();
    }
  }

  return (
    <SettingsRow
      title={title}
      description={
        <>
          {gt`The marks beside your chat move with the sound playing on this device.`}
          {request === "failed" ? (
            <span className="block">
              <span role="alert" className="block text-destructive">
                {gt`Allow system audio capture in your system settings, then try again.`}
              </span>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => void openRecordingSettings()}
              >
                {gt`Open System Settings →`}
              </Button>
            </span>
          ) : null}
        </>
      }
      control={
        <Switch
          aria-label={title}
          checked={enabled}
          disabled={request === "pending"}
          onCheckedChange={(next) => void changeEnabled(next)}
        />
      }
    />
  );
}
