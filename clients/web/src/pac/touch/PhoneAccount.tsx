import { useRouter } from "@tanstack/react-router";
import { pacPagePath } from "../pages.logic";
import { PacSettingsButton } from "../shell/PacSettingsButton";

export function PhoneAccount() {
  const router = useRouter();
  return (
    <PacSettingsButton
      settingsActive={false}
      onOpenSettings={() => void router.navigate({ to: pacPagePath("settings") })}
    />
  );
}
