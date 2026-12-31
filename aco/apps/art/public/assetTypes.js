// Keep local attachment classification shared by the project store and the UI.
export const audioPattern = /\.(mp3|m4a|ogg|wav|aac|flac)$/i;
export const isAudio = (id) => audioPattern.test(id);
export const isAudioAsset = (id) =>
  typeof id === "string" && /^[a-f0-9]{64}\.[a-z0-9]{3,4}$/.test(id) && isAudio(id);
export const audioAccept =
  "audio/mpeg,audio/mp4,audio/wav,audio/x-wav,audio/ogg,audio/aac,audio/flac,.m4a,.wav,.mp3,.ogg,.aac,.flac";
