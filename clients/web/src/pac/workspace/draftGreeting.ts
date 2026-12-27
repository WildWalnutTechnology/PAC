import { mainlandSchedule, movable } from "./draftGreetingDates";
import type { draftGreetings } from "./draftGreetingMessages";

type Occasion = keyof typeof draftGreetings;
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const western = "US CA GB IE FR DE AT CH ES PT BR MX AR SE NO DK FI NL BE IT AU NZ".split(" ");
const nationalDays: Record<string, string> = {
  US: "07-04",
  CA: "07-01",
  FR: "07-14",
  DE: "10-03",
  AT: "10-26",
  CH: "08-01",
  ES: "10-12",
  PT: "06-10",
  BR: "09-07",
  MX: "09-16",
  AR: "07-09",
  SE: "06-06",
  NO: "05-17",
  FI: "12-06",
  BE: "07-21",
  IT: "06-02",
  RU: "06-12",
  IN: "08-15",
  SG: "08-09",
  KR: "10-03",
  JP: "02-11",
  VN: "09-02",
  AE: "12-02",
  IE: "03-17",
};

export function greetingRegion(locale: string): string {
  try {
    return new Intl.Locale(locale).region ?? "";
  } catch {
    return "";
  }
}

export function greetingOccasion(date: Date, region: string): Occasion {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const weekday = date.getDay();
  const md = [month, day].map((n) => String(n).padStart(2, "0")).join("-");
  const iso = `${year}-${md}`;
  const on = (calendar: keyof typeof movable) => movable[calendar].includes(iso);
  const week = Math.ceil(day / 7);
  const sunday = weekday === 0;
  const lastSunday = sunday && new Date(year, month - 1, day + 7).getMonth() !== month - 1;
  const local = (...regions: string[]) => regions.includes(region);

  if (region === "CN") {
    if (mainlandSchedule[iso] === "makeup") return "makeup";
    if (on("lunarEve")) return "lunarEve";
    if (on("lunar")) return "lunar";
    if (on("moon")) return "moon";
    if (on("dragon")) return "dragon";
    if (on("qingming")) return "qingming";
    if (mainlandSchedule[iso]) return mainlandSchedule[iso] as Occasion;
    if (md === "10-01") return "national";
  }
  if (md === "01-01") return "newYear";
  if (md === "12-31") return "yearEnd";
  if (nationalDays[region] === md) return region === "CA" ? "canada" : "national";
  if (
    (region === "KR" && on("lunarKR")) ||
    (region === "VN" && on("lunarVN")) ||
    (local("SG", "TW", "HK", "MY") && on("lunar"))
  )
    return "lunar";
  if ((region === "IN" && on("diwaliIN")) || (region === "SG" && on("diwaliSG"))) return "diwali";
  if (
    (region === "IN" && on("eidIN")) ||
    (region === "AE" && on("eidAE")) ||
    (region === "SG" && on("eidSG")) ||
    (region === "MY" && on("eidMY")) ||
    (region === "ID" && on("eidID")) ||
    (region === "EG" && on("eidEG"))
  )
    return "eid";
  const west = western.includes(region);
  if ((west && on("easter")) || (region === "RU" && on("orthodoxEaster"))) return "easter";
  if (md === "03-08" && local("CN", "DE", "RU", "IT", "BR", "VN", "ES", "FR", "PT")) return "women";
  if (md === "02-14" && (west || local("CN", "KR", "JP")) && region !== "BR") return "valentine";
  if (region === "BR" && md === "06-12") return "valentine";
  if (month === 9 && weekday === 1 && week === 1 && local("CA", "US")) return "labor";
  if (month === 5 && weekday === 1 && week === 1 && local("GB", "IE")) return "labor";
  if (
    md === "05-01" &&
    local("CN", "FR", "DE", "ES", "IT", "PT", "BR", "SE", "RU", "VN", "SG", "AT", "FI", "MX", "AR")
  )
    return "labor";
  if (region === "US" && month === 11 && week === 4 && weekday === 4) return "thanks";
  if (region === "CA" && month === 10 && week === 2 && weekday === 1) return "thanks";
  if ((local("GB", "IE") && on("motherGB")) || (region === "FR" && on("motherFR"))) return "mother";
  if (region === "DE" && on("fatherDE")) return "father";
  if (month === 5 && sunday) {
    if (
      week === 2 &&
      local("US", "CA", "DE", "BR", "JP", "AU", "NZ", "IT", "FI", "AT", "CH", "BE", "NL")
    )
      return "mother";
    if (week === 1 && local("ES", "PT")) return "mother";
    if (lastSunday && region === "SE") return "mother";
  }
  if (region === "MX" && md === "05-10") return "mother";
  if (month === 6 && week === 3 && sunday && local("US", "CA", "GB", "IE", "FR", "JP", "MX", "NL"))
    return "father";
  if (month === 8 && week === 2 && sunday && region === "BR") return "father";
  if (month === 11 && week === 2 && sunday && local("SE", "FI", "NO")) return "father";
  if (month === 9 && week === 1 && sunday && local("AU", "NZ")) return "father";
  if (md === "03-19" && local("ES", "PT", "IT")) return "father";
  if (md === "10-31" && (west || region === "JP")) return "halloween";
  if (west || local("KR", "JP", "SG", "IN")) {
    if (md === "12-24") return "xmasEve";
    if (md === "12-25") return "xmas";
  }
  if (region === "RU" && md === "01-06") return "xmasEve";
  if (region === "RU" && md === "01-07") return "xmas";
  return weekdays[weekday]!;
}
