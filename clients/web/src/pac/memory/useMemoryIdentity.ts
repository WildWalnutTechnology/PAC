import { MEMORY_API } from "@t3tools/pac-contracts";
import { useLocale } from "gt-react";
import { useEffect } from "react";
import type { PacApi } from "../api";

export function useMemoryIdentity(api: PacApi | null, displayName: string | null | undefined) {
  const name = displayName?.trim().replace(/\s+/gu, " ");
  const locale = useLocale();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync the owner's display name and language on connection and after either changes.
  useEffect(() => {
    if (!api || name === undefined || name.length > 80 || /[@<>]/u.test(name)) return;
    const abort = new AbortController();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void api
      .put(
        MEMORY_API.identity,
        { name, timeZone },
        {
          signal: abort.signal,
          headers: { "accept-language": locale },
        },
      )
      .catch(() => undefined);
    return () => abort.abort();
  }, [api, name, locale]);
}
