import { toastManager } from "~/components/ui/toast";
import { isPacProduct } from "../product";
import { subscribePacWorkspaceChange, useSelectedComputer } from "../workspaceScope";

// The global toast host can still dispatch a click while a dismissed notification is fading.
function untilSwitch(close: () => void) {
  const selection = useSelectedComputer.getState();
  let active = true;
  const dispose = () => {
    active = false;
    unsubscribe();
  };
  const unsubscribe = subscribePacWorkspaceChange(() => {
    // Zustand also calls listeners added while a switch is dispatching. A notification
    // created by that switch already belongs to the destination.
    if (useSelectedComputer.getState() === selection) return;
    dispose();
    close();
  });
  return { dispose, active: () => active };
}

export function addWorkspaceToast(options: Parameters<typeof toastManager.add>[0]) {
  if (!isPacProduct()) return toastManager.add(options);
  const action = options.actionProps;
  const id = toastManager.add({
    ...options,
    ...(action && {
      actionProps: {
        ...action,
        onClick: (event) => {
          if (visit.active()) action.onClick?.(event);
        },
      },
    }),
    onRemove: () => {
      visit.dispose();
      options.onRemove?.();
    },
  });
  const visit = untilSwitch(() => toastManager.close(id));
  return id;
}

export function observeWorkspaceNotification(notification: Notification) {
  if (!isPacProduct()) return () => true;
  const visit = untilSwitch(() => notification.close());
  notification.addEventListener("close", visit.dispose, { once: true });
  return visit.active;
}
