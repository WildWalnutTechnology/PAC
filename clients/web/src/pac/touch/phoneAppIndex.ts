// The system collation handles simplified and traditional names without shipping a dictionary.
const pinyin = new Intl.Collator("zh-Hans-u-co-pinyin");
const initials = "ABCDEFGHJKLMNOPQRSTWXYZ";
const boundaries = Array.from("阿八嚓搭蛾发噶哈击喀拉妈拿哦趴七然撒塌挖昔压匝");
const latin = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#";
const koreanInitials = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const kanaRows = ["ぁ", "か", "さ", "た", "な", "は", "ま", "ゃ", "ら", "ゎ"];

export function appInitial(title: string, locale: string): string {
  const first = Array.from(title.trimStart().normalize("NFKC"))[0];
  if (!first) return "#";
  const upper = first.toUpperCase();
  if (
    (locale === "sv" && /^[ÅÄÖ]$/.test(upper)) ||
    (locale === "es" && upper === "Ñ") ||
    (locale === "pl" && /^[ĄĆĘŁŃÓŚŹŻ]$/.test(upper)) ||
    (locale === "ru" && /^[А-ЯЁ]$/.test(upper))
  )
    return upper;

  // Decompose Hangul to its leading jamo and treat voiced and unvoiced
  // kana as members of the same row. Never assign Chinese pinyin to kanji.
  const base = upper.normalize("NFD")[0]!;
  if (locale === "ko") {
    const consonant = koreanInitials[base.charCodeAt(0) - 0x1100];
    if (consonant) return consonant;
  }
  if (locale === "ja") {
    if (/\p{Script=Han}/u.test(first)) return first;
    if (/[ぁ-ゖァ-ヶ]/.test(base)) {
      const kana = base >= "ァ" ? String.fromCharCode(base.charCodeAt(0) - 0x60) : base;
      return "あかさたなはまやらわ"[kanaRows.findLastIndex((row) => kana >= row)] ?? "#";
    }
  }
  if (/[0-9A-Z]/.test(base)) return base;
  if (base === "Œ" || base === "Ø") return "O";
  if (base === "Æ") return "A";
  if (base === "Ł") return "L";
  if (!/\p{Script=Han}/u.test(first)) return "#";
  const index = boundaries.findLastIndex((boundary) => pinyin.compare(first, boundary) >= 0);
  return initials[index] ?? "#";
}

// Retain the A-Z rail for Latin and pinyin groups. In other scripts expose
// the sections that actually occur, in exactly the order of the visible list.
export function appAlphabet(rows: ReadonlyArray<{ initial: string }>): string[] {
  const groups = new Set(rows.map(({ initial }) => initial).filter((key) => !/[0-9#]/.test(key)));
  if ([...groups].every((key) => latin.includes(key))) return Array.from(latin);
  return [...groups, "#"];
}

export function indexApps<T extends { title: string }>(apps: readonly T[], locale: string) {
  const names = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const language = locale.split("-")[0]!;
  return apps
    .map((app) => ({ app, initial: appInitial(app.title, language) }))
    .sort((left, right) => {
      if (left.initial === right.initial) return names.compare(left.app.title, right.app.title);
      if (left.initial === "#") return 1;
      if (right.initial === "#") return -1;
      // Keep distinct but collator-equivalent headings (e.g. Е and Ё) contiguous.
      return names.compare(left.initial, right.initial) || (left.initial < right.initial ? -1 : 1);
    });
}
