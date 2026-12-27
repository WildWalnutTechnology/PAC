import { ui } from "./i18n";
import { useEffect, useReducer, useState } from "react";
import { request } from "./api";

export type PersonalTemplate = {
  id: string;
  title: string;
  description: string;
  sheetNames: string[];
  updatedAt: string;
  version: number;
};

export function validPersonal(item: PersonalTemplate) {
  return typeof item?.id === "string" && /^mt_[a-f0-9]{32}$/.test(item.id) && typeof item.title === "string" &&
    typeof item.description === "string" && Array.isArray(item.sheetNames) && item.sheetNames.every((n) => typeof n === "string") &&
    Number.isSafeInteger(item.version) && item.version > 0;
}

export function useTemplateList(enabled: boolean) {
  const [items, setItems] = useState<PersonalTemplate[] | null>(null);
  const [error, setError] = useState("");
  const [generation, reload] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    setError("");
    setItems(null);
    if (!enabled) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request<{ templates: PersonalTemplate[] }>("api/templates/mine", { signal, cache: "no-store" }).then(
      (data) => {
        if (signal.aborted) return;
        if (Array.isArray(data.templates) && data.templates.every(validPersonal)) setItems(data.templates);
        else setError(ui("暂时无法读取个人模板"));
      },
      () => { if (!signal.aborted) setError(ui("暂时无法读取个人模板")); },
    );
    return () => controller.abort();
  }, [enabled, generation]);
  return { items, error, reload };
}
