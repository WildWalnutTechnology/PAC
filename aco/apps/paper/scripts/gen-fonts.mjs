// 从 @fontsource 生成 src/fonts.css：只收拉丁和中文分片，字体名去掉 “Variable” 后缀，和设计里写的名字一致。
import { readFileSync, writeFileSync } from 'node:fs'

const LIST = [
  ['@fontsource-variable/geist', ['wght']],
  ['@fontsource-variable/instrument-sans', ['wght', 'wght-italic']],
  ['@fontsource-variable/manrope', ['wght']],
  ['@fontsource-variable/outfit', ['wght']],
  ['@fontsource-variable/space-grotesk', ['wght']],
  ['@fontsource-variable/syne', ['wght']],
  ['@fontsource-variable/bricolage-grotesque', ['opsz']],
  ['@fontsource/instrument-serif', ['400', '400-italic']],
  ['@fontsource/cormorant-garamond', ['300', '400', '400-italic', '500', '600']],
  ['@fontsource-variable/fraunces', ['opsz', 'opsz-italic']],
  ['@fontsource-variable/playfair-display', ['wght', 'wght-italic']],
  ['@fontsource-variable/newsreader', ['opsz', 'opsz-italic']],
  ['@fontsource-variable/geist-mono', ['wght']],
  ['@fontsource-variable/jetbrains-mono', ['wght']],
  ['@fontsource-variable/noto-sans-sc', ['wght']],
  ['@fontsource-variable/noto-serif-sc', ['wght']],
]
const SKIP = /-(cyrillic|cyrillic-ext|greek|greek-ext|vietnamese|hebrew|math|symbols|devanagari|kannada|telugu|tamil|thai|arabic)-/
const out = ['/* 由 scripts/gen-fonts.mjs 生成，不要手改。字体均为 SIL OFL 1.1 授权。 */']
for (const [pkg, sheets] of LIST) for (const sheet of sheets) {
  const css = readFileSync(new URL(`../node_modules/${pkg}/${sheet}.css`, import.meta.url), 'utf8')
  for (const [face] of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
    const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(face)?.[1]
    if (!file || SKIP.test(file)) continue
    const get = (p) => new RegExp(`${p}:\\s*([^;]+);`).exec(face)?.[1].trim()
    const range = get('unicode-range')?.replace(/\s+/g, '')
    out.push(`@font-face{font-family:${get('font-family').replace(' Variable', '')};font-style:${get('font-style')};font-weight:${get('font-weight')};font-display:swap;src:url(../node_modules/${pkg}/files/${file}) format('woff2')${range ? `;unicode-range:${range}` : ''}}`)
  }
}
writeFileSync(new URL('../src/fonts.css', import.meta.url), `${out.join('\n')}\n`)
console.log(`${out.length - 1} font faces`)

// OFL 要求许可证随字体一起分发。各包的正文相同，只有版权行不同。
const licenses = LIST.map(([pkg]) => readFileSync(new URL(`../node_modules/${pkg}/LICENSE`, import.meta.url), 'utf8').split('\n'))
writeFileSync(new URL('../public/fonts/OFL.txt', import.meta.url), `${LIST.map(([pkg], i) => `${pkg.split('/')[1]}: ${licenses[i].slice(0, licenses[i].findIndex((l) => l.startsWith('This Font Software'))).join(' ').trim()}`).join('\n')}\n\n${licenses[0].slice(licenses[0].findIndex((l) => l.startsWith('This Font Software'))).join('\n')}`)
