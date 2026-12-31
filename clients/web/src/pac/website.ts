/** Public PAC links are also used on pages that never show the setup wizard. */
export const PAC_WEBSITE_URL = "https://www.pac.computer";
export const PAC_DOWNLOAD_URL = `${PAC_WEBSITE_URL}/download`;
export const PAC_CHANGELOG_URL = `${PAC_WEBSITE_URL}/changelog`;
export const PAC_ACCOUNT_GUIDE_URL = `${PAC_WEBSITE_URL}/docs/models#keep-work-and-personal-accounts-separate`;
export const PAC_WORKFLOW_GUIDE_URL = `${PAC_WEBSITE_URL}/docs/automation#workflows`;
export const PAC_ROUTER_NAME = "Pacli";

export function pacProviderLabel(name: string) {
  return name === "pac-router" ? PAC_ROUTER_NAME : name;
}
