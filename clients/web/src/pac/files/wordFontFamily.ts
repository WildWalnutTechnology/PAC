const wordFamilies: Record<string, string> = {
  "pingfang sc": "Microsoft YaHei",
  "苹方-简": "Microsoft YaHei",
  "pingfang tc": "Microsoft JhengHei",
  "蘋方-繁": "Microsoft JhengHei",
  "songti sc": "SimSun",
  "宋体-简": "SimSun",
  仿宋_gb2312: "SimSun",
  楷体_gb2312: "SimSun",
};
export function wordFontFamily(family: string) {
  const name = family.trim().replace(/^@/, "");
  const key = name.toLowerCase();
  return Object.hasOwn(wordFamilies, key) ? wordFamilies[key]! : name;
}
