import { computed, ref } from "vue";
import {
  dateDeDE, dateEnGB, dateEsAR, dateFrFR, dateJaJP, dateKoKR, datePlPL,
  datePtBR, dateRuRU, dateSvSE, dateUkUA, dateViVN, dateZhCN,
  deDE, enGB, esAR, frFR, jaJP, koKR, plPL, ptBR, ruRU, svSE, ukUA, viVN, zhCN,
} from "naive-ui";
import translations from "./ui.json";

const languages = {
  de: [deDE, dateDeDE], en: [enGB, dateEnGB], es: [esAR, dateEsAR], fr: [frFR, dateFrFR],
  ja: [jaJP, dateJaJP], ko: [koKR, dateKoKR], pl: [plPL, datePlPL], pt: [ptBR, datePtBR],
  ru: [ruRU, dateRuRU], sv: [svSE, dateSvSE], uk: [ukUA, dateUkUA], vi: [viVN, dateViVN],
  zh: [zhCN, dateZhCN],
} as const;
type Language = keyof typeof languages;

const launch = "pac.launchLanguage";
const supported = (code: string | null | undefined): code is Language =>
  !!code && Object.hasOwn(languages, code);

function initial(): Language {
  if (typeof window === "undefined") return "en";
  const tag = new URLSearchParams(window.location.search).get("pac_lang");
  const code = tag?.split(/[-_]/)[0].toLowerCase();
  try {
    const saved = localStorage.getItem("locale");
    if (supported(saved)) return saved;
    // Keep the launch hint through SPA navigation and reloads in this window only.
    if (supported(code)) sessionStorage.setItem(launch, code);
    const previous = sessionStorage.getItem(launch);
    if (supported(previous)) return previous;
  } catch {
    // A private browsing session can still follow the launch language.
  }
  return supported(code) ? code : "en";
}

export const pacLocale = ref(initial());
export const pacUi = computed(() => languages[pacLocale.value][0]);
export const pacDate = computed(() => languages[pacLocale.value][1]);
export const pacTag = computed(() => pacLocale.value === "pt" ? "pt-BR" : pacLocale.value);

export function setPacLocale(code: string) {
  if (!supported(code) || pacLocale.value === code) return;
  pacLocale.value = code;
  try {
    localStorage.setItem("locale", code);
    sessionStorage.removeItem(launch);
  } catch {
    // Changing the language does not require persistent storage.
  }
}

const labels: Record<string, Record<string, string>> = translations;

export function pacText(source: string, ...values: unknown[]): string {
  const dictionary = labels[pacLocale.value];
  const text = Object.hasOwn(dictionary, source) ? dictionary[source] : source;
  if (!values.length) return text;
  return text.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
}

const regionNames = computed(() =>
  Intl.DisplayNames ? new Intl.DisplayNames(pacTag.value, { type: "region", fallback: "none" }) : undefined,
);
export function pacCountry(country: string, fallback: string): string {
  if (!/^[A-Z]{2}$/.test(country)) return fallback;
  return regionNames.value?.of(country) ?? fallback;
}

// Intl handles ordinary time units. Larger ones are not standard Intl units.
const longPeriods = {
  de: ["Jahrzehnt|Jahrzehnte", "Jahrhundert|Jahrhunderte", "Jahrtausend|Jahrtausende"],
  es: ["década|décadas", "siglo|siglos", "milenio|milenios"],
  fr: ["décennie|décennies", "siècle|siècles", "millénaire|millénaires"],
  ja: ["年代", "世紀", "千年紀"],
  ko: ["십 년", "세기", "천년"],
  pl: ["dekada|dekad|dekady", "wiek|wieków|wieki", "tysiąclecie|tysiącleci|tysiąclecia"],
  pt: ["década|décadas", "século|séculos", "milênio|milênios"],
  ru: ["десятилетие|десятилетий|десятилетия", "век|веков|века", "тысячелетие|тысячелетий|тысячелетия"],
  sv: ["årtionde|årtionden", "århundrade|århundraden", "årtusende|årtusenden"],
  uk: ["десятиліття|десятиліть|десятиліття", "століття|століть|століття", "тисячоліття|тисячоліть|тисячоліття"],
  vi: ["thập kỷ", "thế kỷ", "thiên niên kỷ"],
  zh: [" 个十年", " 个世纪", " 个千年"],
};

export function pacDuration(unit: string, count: number, formatted: string | number, english: string) {
  const code = pacLocale.value;
  if (code === "en") return english;
  const index = ["decade", "century", "millenium"].indexOf(unit);
  if (index === 0 && ["ja", "zh", "ko"].includes(code)) {
    return new Intl.NumberFormat(pacTag.value, { style: "unit", unit: "year", unitDisplay: "long" }).format(count * 10);
  }
  if (index < 0) {
    return new Intl.NumberFormat(pacTag.value, { style: "unit", unit, unitDisplay: "long" }).format(count);
  }
  const forms = longPeriods[code][index].split("|");
  const rule = new Intl.PluralRules(pacTag.value).select(count);
  const name = forms[rule === "one" ? 0 : rule === "few" ? 2 : 1] ?? forms[0];
  return String(formatted) + (["ja", "zh", "ko"].includes(code) ? "" : " ") + name;
}
