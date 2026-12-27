import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";

export function useMinimapMusicSetting() {
  return useLocalStorage("pac:minimap-music", false, Schema.Boolean);
}

export async function requestMinimapAudio() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  const audio = stream.getAudioTracks()[0];
  if (audio?.readyState !== "live") {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("System audio is unavailable.");
  }
  stream.getVideoTracks().forEach((track) => track.stop());
  return { stream, audio };
}
