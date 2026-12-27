import { create } from "zustand";

// Install closes every tunnel. Block new cloud work from the last check until a failed
// install gives control back. A successful install exits the process.
export const usePacAppRestarting = create<boolean>(() => false);
export const isPacAppRestarting = usePacAppRestarting.getState;

let reserved = false;
const local = new Set<() => boolean>();

export function restartStillValid() {
  return [...local].every((verify) => verify());
}

// A native menu or device request holds its own reservation. Its cancellation
// must not unlock an install the renderer is still waiting for, or vice versa.
export function reservePacRestart(hold: boolean) {
  reserved = hold;
  usePacAppRestarting.setState(reserved || local.size > 0);
}

export async function restartPacApp<T>(
  install: () => Promise<T>,
  valid?: () => boolean,
): Promise<T> {
  const verify = () => valid?.() ?? true;
  local.add(verify);
  usePacAppRestarting.setState(true);
  try {
    return await install();
  } finally {
    local.delete(verify);
    usePacAppRestarting.setState(reserved || local.size > 0);
  }
}
