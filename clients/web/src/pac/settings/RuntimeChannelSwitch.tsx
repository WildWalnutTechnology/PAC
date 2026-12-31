import type { PacRuntimeChannel } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { useState } from "react";

import { Switch } from "~/components/ui/switch";

import { InlineError, SettingsLine } from "./ui";

/** Whether the selected cloud computer also installs ACO development builds. */
export function RuntimeChannelSwitch(props: {
  readonly value: PacRuntimeChannel;
  readonly save: (channel: PacRuntimeChannel) => Promise<void>;
}) {
  const gt = useGT();
  const [saving, setSaving] = useState<PacRuntimeChannel | null>(null);
  const [error, setError] = useState<unknown>(null);
  const title = gt`Development builds`;
  const change = async (channel: PacRuntimeChannel) => {
    if (saving) return;
    setSaving(channel);
    setError(null);
    try {
      await props.save(channel);
    } catch (cause) {
      setError(cause);
    }
    setSaving(null);
  };
  return (
    <>
      <SettingsLine
        title={title}
        description={gt`Get new ACO versions early on this cloud computer. They are less tested and install automatically when it is idle. After you turn this off, it keeps its version until a stable release catches up.`}
        control={
          <Switch
            aria-label={title}
            checked={(saving ?? props.value) === "dev"}
            disabled={saving !== null}
            onCheckedChange={(checked) => void change(checked ? "dev" : "stable")}
          />
        }
      />
      {error ? <InlineError error={error} /> : null}
    </>
  );
}
