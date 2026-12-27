import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

/** The "Remote control…" picker of a thread's right panel; PacRemoteControlPicker renders it. */
export const usePacRemoteControlPickerStore = create<{ readonly threadKey: string | null }>(() => ({
  threadKey: null,
}));

export function openPacRemoteControlPicker(threadRef: ScopedThreadRef): void {
  usePacRemoteControlPickerStore.setState({ threadKey: scopedThreadKey(threadRef) });
}

export function closePacRemoteControlPicker(): void {
  usePacRemoteControlPickerStore.setState({ threadKey: null });
}
