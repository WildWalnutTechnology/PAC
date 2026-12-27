// Local initials for the connector cards and model picker.
function monogram(letters: string, color: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color}"/><text x="16" y="21" text-anchor="middle" font-family="system-ui,sans-serif" fill="white" font-size="13" font-weight="650">${letters}</text></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

export const chatgptLogo = monogram("GP", "#24695b");
export const claudeLogo = monogram("CL", "#984728");
export const geminiLogo = monogram("GE", "#41469d");
export const grokBotLogo = monogram("GB", "#2b303a");
export const hermesLogo = monogram("HE", "#8a5829");
export const instinctLogo = monogram("IN", "#405762");
export const museLogo = monogram("MU", "#6f4c93");
export const openClawLogo = monogram("OC", "#ad3547");
export const pokeLogo = monogram("PO", "#3b5885");
