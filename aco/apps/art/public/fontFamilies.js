// Keep CSS, project validation and the two font pickers in sync. No font
// files are fetched. Equivalent system families are used on other devices.
const families = [
  [
    "sans",
    "无衬线",
    'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
  ],
  ["serif", "衬线", 'Georgia, "Songti SC", "Noto Serif CJK SC", serif'],
  ["mono", "等宽", '"SFMono-Regular", Consolas, monospace'],
  ["arial", "Arial", 'Arial, "Liberation Sans", "PingFang SC", sans-serif'],
  ["times", "Times New Roman", '"Times New Roman", "Liberation Serif", "Songti SC", serif'],
  ["pingfang", "苹方", '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'],
  ["song", "宋体", '"Songti SC", SimSun, "Noto Serif CJK SC", serif'],
  ["kai", "楷体", '"Kaiti SC", KaiTi, "Songti SC", serif'],
];
export const fontEntries = families.map(([id, title]) => [id, title]);
export const fonts = Object.fromEntries(families.map(([id, , stack]) => [id, stack]));
export const fontIds = Object.keys(fonts);
