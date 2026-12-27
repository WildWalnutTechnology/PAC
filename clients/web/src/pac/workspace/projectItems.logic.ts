export const companyApps = ["pac.docs", "pac.paper", "pac.sheets"] as const;
export type CompanyApp = (typeof companyApps)[number];

export interface ProjectItem {
  appId: CompanyApp;
  target: string;
  title?: string;
  threadId?: string;
  date?: string;
}

function isApp(id: unknown): id is CompanyApp {
  return companyApps.some((appId) => appId === id);
}

// An app can also open a filesystem path. Only a native object ID belongs in
// the app library. A file opened with an editor still belongs to Files.
export function projectItem(
  appId: unknown,
  target: unknown,
  title: unknown,
  threadId?: string,
  date?: string,
): ProjectItem | undefined {
  if (!isApp(appId) || typeof target !== "string" || !/^[\p{L}\p{N}_-]{1,128}$/u.test(target))
    return;
  const label = typeof title === "string" ? title.trim().slice(0, 256) : "";
  const generic = /^(?:PAC )?(?:Docs|Design|Paper|Sheets?|OpenPaper)$/iu.test(label);
  return {
    appId,
    target,
    ...(label && !generic && label !== target && { title: label }),
    ...(threadId && { threadId }),
    ...(date && { date }),
  };
}
