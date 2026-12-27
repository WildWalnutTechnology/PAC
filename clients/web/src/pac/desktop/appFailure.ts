import { APP_FAILURES, appFailureTemplate } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";

// Translate at render time. The desktop cache can outlive both the selected
// language and the connection to the ACO version that recorded this error.
export function useAppFailure() {
  const gt = useGT();
  return (reason: string) => {
    const line = appFailureTemplate(reason);
    if (!line) return reason;
    switch (line.key) {
      case APP_FAILURES.update:
        return gt`This version is no longer supported. Update the app in App Center before opening it again.`;
      case APP_FAILURES.isolation:
        return gt`This app is set to run offline. It did not start because ACO could not create an isolated network.`;
      case APP_FAILURES.interrupted:
        return gt`The install was interrupted.`;
      case APP_FAILURES.stop:
        return gt`Could not confirm that the idle app stopped.`;
      case APP_FAILURES.timeout:
        return gt`The app did not pass its health check within ${{ seconds: line.values[0] }} s. ${{ reason: line.values[1] }}`;
      case APP_FAILURES.snapshot:
        return gt`Could not save the update snapshot or restart version ${{ version: line.values[0] }}. ${{ reason: line.values[1] }}`;
      case APP_FAILURES.rollback:
        return gt`The update and rollback both failed. ${{ reason: line.values[0] }}`;
    }
  };
}
