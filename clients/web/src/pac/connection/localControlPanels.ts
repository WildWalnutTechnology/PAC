import { create } from "zustand";

type LocalControlPanel = { deviceId: string; focus: () => void };

const usePanels = create<readonly LocalControlPanel[]>(() => []);

export function registerLocalControlPanel(panel: LocalControlPanel) {
  usePanels.setState((panels) => [...panels, panel], true);
  return () => usePanels.setState((panels) => panels.filter((entry) => entry !== panel), true);
}

export function useLocalControlPanel(deviceId: string | undefined) {
  return usePanels((panels) => panels.findLast((panel) => panel.deviceId === deviceId));
}
