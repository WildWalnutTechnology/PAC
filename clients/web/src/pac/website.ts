/** Public PAC links are also used on pages that never show the setup wizard. */
export const PAC_WEBSITE_URL = "https://www.pac.computer";
export const PAC_DOWNLOAD_URL = `${PAC_WEBSITE_URL}/download`;
export const PAC_ROUTER_NAME = "Pacli";

export function pacProviderLabel(name: string) {
  return name === "pac-router" ? PAC_ROUTER_NAME : name;
}
