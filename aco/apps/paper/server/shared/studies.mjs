/**
 * Original examples shared by the Learn tab, HTML importer and write_html.
 * The markup is editable. No external fonts, images or scripts are required.
 */
export const STUDIES = [
  { id: 'fold', name: 'Fold · Responsive studio', zh: 'Fold · 响应式网站' },
  { id: 'ridge', name: '山行 · Art print', zh: '山行 · 山水海报' },
  { id: 'luna', name: 'Luna · Mobile', zh: 'Luna · 月相应用' },
  { id: 'brew', name: '野集 · Responsive grid', zh: '野集 · 自适应商品网格' },
]

const round = (value) => Math.round(value * 100) / 100
const repeat = (count, render) => Array.from({ length: count }, (_, i) => render(i)).join('')
const svg = (name, width, height, content, props = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" data-name="${name}" viewBox="0 0 ${width} ${height}" ${props}>${content}</svg>`

// Project a stack of paper discs along a trefoil. Their foreshortening comes from
// the tangent to the space curve, and back-to-front ordering gives real occlusion.
function sculpture() {
  const point = (t) => {
    const a = -0.42
    const x = 77 * (Math.sin(t) + 2 * Math.sin(2 * t))
    const y = 74 * (Math.cos(t) - 2 * Math.cos(2 * t))
    return [
      324 + x * Math.cos(a) - y * Math.sin(a),
      315 + x * Math.sin(a) + y * Math.cos(a),
      -115 * Math.sin(3 * t),
    ]
  }
  const discs = Array.from({ length: 228 }, (_, i) => {
    const t = i * Math.PI * 2 / 228
    const [x, y, z] = point(t)
    const [u, v, w] = point(t + 0.0001)
    const radius = 76 + 9 * Math.cos(3 * t + 1.2)
    const angle = Math.atan2(v - y, u - x) * 180 / Math.PI
    const depth = Math.abs(w - z) / Math.hypot(u - x, v - y, w - z)
    const ink = z > 5 ? 'hot' : 'cool'
    return {
      z,
      shape: `<ellipse transform="translate(${round(x)} ${round(y)}) rotate(${round(angle)})" rx="${round(Math.max(4.4, radius * depth))}" ry="${round(radius)}" fill="url(#${ink})" stroke="#7d1409" stroke-width="1.05"/>`,
    }
  })
  return svg('Trefoil · 228 slices', 640, 620, `<defs>
    <radialGradient id="hot" cx="0.48" cy="0.45" r=".56">
      <stop stop-color="#7d0a05"/><stop offset=".62" stop-color="#df2810"/>
      <stop offset=".95" stop-color="#ff5629"/><stop offset="1" stop-color="#ffb687"/>
    </radialGradient>
    <radialGradient id="cool" cx=".5" cy=".5" r=".53">
      <stop stop-color="#3e0805"/><stop offset=".58" stop-color="#901005"/>
      <stop offset=".92" stop-color="#ea3918"/><stop offset="1" stop-color="#ff6436"/>
    </radialGradient>
  </defs>${discs.sort((a, b) => a.z - b.z).map((d) => d.shape).join('')}`, 'style="width:100%;height:100%"')
}

function fold() {
  const emblem = svg('Fold symbol', 38, 28, repeat(5, (i) =>
    `<path d="M${1 + 5 * i} 27L${13 + 5 * i} 1H${17 + 5 * i}L${5 + 5 * i} 27Z" fill="#eb4823"/>`), 'data-editable="true" style="width:38px;height:28px;flex:none"')
  const arrow = svg('Northeast arrow', 18, 18, '<path d="M2 16L16 2" stroke="#f4f2ec" fill="none" stroke-width="1.7"/><path d="M4 2H16V14" stroke="#f4f2ec" fill="none" stroke-width="1.7"/>', 'data-editable="true" style="width:18px;height:18px"')
  return `<style>
    .studio { display:flex; flex-direction:column; width:1200px; box-sizing:border-box; padding:0 32px; color:#201f1c; background:#f6f5f0; font-family:Inter; font-size:14px }
    .bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:23px 0 }
    .name { display:flex; align-items:center; gap:9px; font-size:29px; line-height:1; font-weight:650; letter-spacing:-1.5px }
    .nav { display:flex; gap:22px; align-items:center; font-weight:500 }
    .small { font-family:Geist Mono; font-size:12px; line-height:1.4; letter-spacing:.4px }
    .hero { display:flex; flex-wrap:wrap; gap:12px 28px; align-items:center; padding:36px 0; border-top:1px solid #cbc9c0; border-bottom:1px solid #cbc9c0 }
    .lead { display:flex; flex:1 1 275px; min-width:0; flex-direction:column; gap:24px; padding:16px 0 }
    .type { font-family:Instrument Serif; font-size:114px; line-height:.88; letter-spacing:-4.2px }
    .intro { font-size:16px; line-height:1.52; max-width:310px; color:#504f49 }
    .cta { display:flex; align-items:center; justify-content:center; align-self:flex-start; gap:24px; padding:16px 21px; border-radius:28px; background:#24241f; color:#ffffff; font-weight:500 }
    .object { display:flex; flex:1.6 1 352px; min-width:0; aspect-ratio:1.2; height:auto; justify-content:center; align-items:center }
  </style>
  <main class="studio" lang="en" data-name="Fold · Fluid Matter">
    <header class="bar" data-name="Masthead" data-motion="fade .8s">
      <div class="name" data-name="Fold">${emblem}<div>Fold</div></div>
      <nav class="nav"><div>Index</div><div>Studio</div><div>Contact ↗</div></nav>
    </header>
    <section class="hero" data-name="Responsive project">
      <div class="lead" data-name="Project introduction">
        <div class="small" data-motion="rise .8s">FORM STUDIES   /   01</div>
        <div class="type" data-name="Project title" data-motion="rise 1s .08s">Fluid<br>Matter</div>
        <div class="intro" data-motion="rise 1s .18s">A continuous knot built from 228 paper discs. Each slice turns a little further than the last.</div>
        <div class="cta" data-name="Explore the series" data-motion="rise 1s .26s"><div>Explore the series</div>${arrow}</div>
      </div>
      <div class="object" data-name="Kinetic sculpture" data-motion="scale 1.4s, sway 12s">${sculpture()}</div>
    </section>
    <footer class="bar small" data-name="Index" data-motion="fade 1s .5s">
      <div>01   /   03</div><div>PARAMETRIC SCULPTURE</div><div>NEXT   →</div>
    </footer>
  </main>`
}

function ridge() {
  const place = (x, y, w, h) => `style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px"`
  const mountain = (name, d, fill) => svg(name, 740, 1020,
    `<path d="${d} L740 1020H0Z" fill="${fill}"/>`, place(0, 0, 740, 1020))
  const mist = mountain('薄雾', 'M0 514Q95 442 161 470T312 424Q360 374 407 391Q435 392 482 354T558 345Q575 366 639 316Q695 266 740 294', '#dbcba6')
  const far = mountain('远岫', 'M0 458Q61 419 113 453T211 487Q280 466 322 488Q344 501 403 456C462 410 471 436 506 427C581 407 573 363 650 377Q682 378 740 336', '#afbaa1')
  const crags = mountain('石壁', 'M0 488C68 439 93 528 154 502Q181 501 249 540C300 570 346 564 417 513Q462 482 533 481C566 489 595 399 640 411Q690 406 740 391', '#78998a')
  const river = svg('山涧', 740, 1020, `<path fill="#efdfb6" d="M391 551C544 543 605 548 507 558S320 578 401 592C524 613 654 601 581 630S214 649 342 688Q511 739 650 745L686 854H404Q168 736 208 691C250 646 593 640 538 631S276 593 357 575S611 548 391 551Z"/>
    <path d="M292 688Q310 708 496 756M442 608L526 623M467 558L444 562" fill="none" stroke="#caad78" stroke-width="2"/>`, place(0, 0, 740, 1020))
  const middle = svg('谷地', 740, 1020, `<path fill="#426b62" d="M0 533C157 472 194 572 332 595Q392 608 483 623Q426 641 280 651L15 789H0ZM740 485C618 499 597 526 570 553C556 571 513 580 487 584Q629 600 666 619Q663 647 491 673L740 808Z"/>`, place(0, 0, 740, 1020))
  const forest = (x, y, height, seed) => {
    const branches = repeat(18, (j) => {
      const w = (j + 2) ** 0.78 * (1.6 + .5 * Math.sin(j * 9 + seed))
      const h = 8 + j * 4.5
      return `M0 ${h - 5}l${round(-w)} ${round(w * 1.5)}l${round(w)} ${round(-w * .48)}l${round(w * .84)} ${round(w * .38)}Z`
    })
    return `<path transform="translate(${x} ${y}) scale(${round(height / 100)})" fill="#143d38" d="M0 -1L2.15 100H-2.15Z${branches}"/>`
  }
  const trees = svg('近松', 740, 1020, [
    [4, 545, 196], [43, 501, 209], [84, 584, 144], [116, 592, 153], [141, 632, 106],
    [170, 650, 121], [177, 674, 75], [206, 694, 90], [230, 686, 128], [246, 731, 72],
    [716, 509, 238], [664, 618, 142], [688, 612, 131], [624, 651, 140], [600, 688, 113],
    [558, 733, 96], [500, 772, 73], [488, 754, 80],
  ].map(([x, y, h], i) => forest(x, y, h, i)).join(''), place(0, 0, 740, 1020))
  const near = mountain('松林', 'M0 617Q140 651 195 723Q251 751 291 764C375 792 381 859 460 803Q492 774 580 760Q650 744 740 590', '#143d38')
  const flight = svg('归鸟', 126, 64, '<path d="M1 36Q17 31 30 45Q45 26 65 29 M70 6Q82 5 89 13Q93 3 107 2 M86 53Q97 51 104 58Q112 50 124 51" stroke="#243931" fill="none" stroke-width="3.5" stroke-linecap="round"/>', place(298, 288, 126, 64) + ' data-motion="fade 1.2s .45s, drift 18s"')
  const grain = svg('纸纹', 740, 1020, '<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".68" numOctaves="3" stitchTiles="stitch"/></filter><rect width="740" height="1020" filter="url(#grain)" opacity=".19" />', place(0, 0, 740, 1020))
  return `<style>
    .print { position:relative; width:740px; height:1020px; overflow:hidden; background:#f4ebd3; color:#143d38; font-family:Noto Serif SC }
    .folio { position:absolute; left:46px; width:648px; display:flex; justify-content:space-between; align-items:center; font-family:Geist Mono; font-size:14px; letter-spacing:2px }
  </style>
  <div class="print" lang="zh-CN" data-name="山行 · Into the Hills">
    <div data-name="落日" data-motion="scale 1.6s, breathe 16s" style="position:absolute;left:412px;top:134px;width:237px;height:237px;border-radius:50%;background:#e84f2b"></div>
    ${mist}${far}${crags}${river}${middle}${trees}${near}${flight}
    <div class="folio" data-name="卷首" data-motion="fade .8s" style="top:34px;padding-bottom:15px;border-bottom:1px solid #284c40">
      <div>山 水 版 画</div><div>LANDSCAPES   /   01</div>
    </div>
    <div data-name="山行" data-motion="rise 1.4s .1s" style="position:absolute;left:46px;top:100px;font-size:148px;font-weight:700;line-height:1.05">山<br>行</div>
    <div data-name="印" data-motion="fade .9s .5s" style="position:absolute;left:215px;top:307px;border:2px solid #d6492b;border-radius:4px;color:#a32e19;font-size:18px;line-height:1.05;padding:4px">入<br>山</div>
    <div data-name="英文标题" data-motion="rise 1.2s .3s" style="position:absolute;top:838px;left:46px;color:#f4ebd3;font-family:Instrument Serif;font-size:80px;line-height:1.05;letter-spacing:-2px">Into the Hills</div>
    <div class="folio" data-name="跋" data-motion="fade 1s .55s" style="top:945px;padding-top:15px;border-top:1px solid #b1b495;color:#f4ebd3">
      <div>松 间 有 风</div><div>A WALK THROUGH THE PINES</div>
    </div>
    ${grain}
  </div>`
}

function luna() {
  const stars = repeat(90, (i) => `<circle cx="${(i * i * 37 + 31 * i + 5) % 362}" cy="${(i * 73 + 47) % 326}" r="${i % 8 ? .6 : 1.1}" fill="#c7dcff" opacity="${round(.3 + .65 * (i % 7) / 7)}"/>`)
  const ticks = repeat(96, (i) => `<path d="M180 18v${i % 8 ? 3 : 8}" transform="rotate(${i * 3.75} 180 165)" stroke="#c2d5ff" opacity="${i % 8 ? .38 : .85}"/>`)
  const dial = svg('Star chart', 360, 330, `${stars}${ticks}
    <g transform="rotate(-23 180 165)"><ellipse cx="180" cy="165" rx="183" ry="59" fill="none" stroke="#91b1d9" stroke-width=".7" opacity=".76"/><circle cx="347" cy="189" r="3.6" fill="#ffcb95"/></g>
    <circle cx="180" cy="165" r="128" fill="none" stroke="#57708e" stroke-width=".6" stroke-dasharray="2 4"/>
    <path d="M180 30l3 5h-6Z M180 300l3-5h-6Z" fill="#ffcb95"/>`, 'style="position:absolute;left:0;top:0;width:360px;height:330px"')
  const globe = svg('Waxing gibbous', 236, 236, `<defs>
    <radialGradient id="rock" cx=".87" cy=".21" r=".93">
      <stop stop-color="#ffffed"/><stop offset=".53" stop-color="#f5d9b6"/><stop offset=".79" stop-color="#c5957c"/><stop offset="1" stop-color="#6a5065"/>
    </radialGradient>
    <radialGradient id="dark" cx=".87" cy=".47" r=".76"><stop stop-color="#0b152c"/><stop offset=".95" stop-color="#293656"/><stop offset="1" stop-color="#40517a"/></radialGradient>
    <filter id="lunar"><feTurbulence baseFrequency=".022" numOctaves="7" seed="7" type="fractalNoise"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="3" intercept="-1"/><feFuncG type="linear" slope="3" intercept="-1"/><feFuncB type="linear" slope="3" intercept="-1"/></feComponentTransfer></filter>
    <clipPath id="disc"><circle cx="118" cy="118" r="111"/></clipPath>
  </defs>
  <g clip-path="url(#disc)" transform="rotate(18 118 118)">
    <circle cx="118" cy="118" r="111" fill="url(#rock)"/>
    <rect width="236" height="236" filter="url(#lunar)" opacity=".59" style="mix-blend-mode:multiply"/>
    <path d="M118 7A111 111 0 0 0 118 229C43 225 43 12 118 7Z" fill="url(#dark)" opacity=".98"/>
  </g>
  <circle cx="118" cy="118" r="111" fill="none" stroke="#ffdcb5" stroke-width=".6" opacity=".7"/>`, 'style="position:absolute;left:62px;top:47px;width:236px;height:236px" data-motion="scale 1.6s .1s, float 14s"')
  const orbit = svg('Orbit marker', 360, 330, `<g transform="rotate(-23 180 165)"><path d="M-3 165A183 59 0 0 0 363 165" stroke="#c1d9ff" stroke-width="1" fill="none" opacity=".69"/><circle cx="71" cy="212" r="4.5" fill="#f2c497"/></g>`, 'style="position:absolute;left:0;top:0;width:360px;height:330px"')
  const waves = svg('Elevation curve', 334, 95, `<defs><linearGradient id="light" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#f2bd89" stop-opacity=".38"/><stop offset="1" stop-color="#f2bd89" stop-opacity="0"/></linearGradient></defs>
    <path d="M0 73 Q30 73 62 48 C140 -14 202 -4 272 48 Q302 73 334 73 V95H0Z" fill="url(#light)"/>
    <path d="M0 73 Q30 73 62 48 C140 -14 202 -4 272 48 Q302 73 334 73" fill="none" stroke="#ffc790" stroke-width="2"/>
    <path d="M0 73H334 M99 30V91" fill="none" stroke="#b2bcce" stroke-dasharray="2 4" opacity=".65"/>
    <circle cx="99" cy="24" r="10" fill="#ffc790" opacity=".19"/><circle cx="99" cy="24" r="4" fill="#ffce95"/>`, 'style="width:334px;height:95px" data-motion="wipe-right 1.4s .4s"')
  const glyph = svg('Calendar', 23, 23, '<rect x="2" y="4" width="19" height="17" rx="4" fill="none" stroke="#eef3ff" stroke-width="1.6"/><path d="M2 10H21 M7 2V6 M16 2V6" fill="none" stroke="#eef3ff" stroke-linecap="round" stroke-width="1.6"/>', 'style="width:23px;height:23px"')
  return `<style>
    .sky { width:390px;height:844px;display:flex;flex-direction:column;align-items:center;overflow:hidden;
      background:radial-gradient(ellipse at 65% 31%,#253957 0%,#101d37 39%,#0b1122 78%);color:#edf3ff;font-family:Inter }
    .between { width:334px;display:flex;align-items:center;justify-content:space-between }
    .sub { font-size:12px;color:#b1bed6;letter-spacing:.4px;line-height:1.4 }
    .numbers { font-size:24px;line-height:1.2;font-weight:450;letter-spacing:-.5px }
    .reading { display:flex;flex-direction:column;gap:6px;align-items:center }
  </style>
  <main class="sky" lang="zh-CN" data-name="Luna · Moon tracker">
    <header class="between" data-name="Navigation" style="height:80px;flex:none" data-motion="fade 1s">
      <div style="font-size:22px;font-family:Geist Mono;letter-spacing:3.6px">LUNA</div>${glyph}
    </header>
    <div data-name="Lunar orbit" style="width:360px;height:330px;flex:none;position:relative">${dial}${globe}${orbit}</div>
    <div class="reading" data-motion="rise 1s .16s" style="padding:12px 0 32px">
      <div class="sub" style="letter-spacing:2.4px;color:#f6c597">WAXING GIBBOUS</div>
      <div style="font-size:45px;font-family:Noto Serif SC;line-height:1.14">盈凸月</div>
      <div class="sub">十月初十　·　杭州</div>
    </div>
    <div class="between" data-motion="rise 1s .28s" style="border-top:1px solid #3a465e;padding:23px 0">
      <div class="reading"><div class="sub">月出</div><div class="numbers">15:07</div></div>
      <div class="reading"><div class="sub">照明度</div><div class="numbers">75.6%</div></div>
      <div class="reading"><div class="sub">月落</div><div class="numbers">02:34</div></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:4px;border-top:1px solid #3a465e;padding-top:19px" data-name="Elevation">
      <div class="between"><div style="font-size:14px;font-weight:500">月亮高度</div><div class="sub" style="color:#f6c597">18:20　+34°</div></div>
      ${waves}
      <div class="between sub"><div>15:00</div><div>18:00</div><div>21:00</div><div>00:00</div><div>03:00</div></div>
    </div>
    <div data-name="Home indicator" style="position:absolute;bottom:9px;left:132px;border-radius:3px;width:126px;height:4px;background:#edf3ff"></div>
  </main>`
}

// The print, brushed rim and lighting are drawn in the same viewBox. Each
// tin is a self-contained image, so changing grid tracks can't split a label.
function tin(index, { name, origin, paper, ink, accent, stock }) {
  const burst = (x, y, r, count) => repeat(count, i =>
    `<ellipse transform="translate(${x} ${y}) rotate(${round(360 * i / count)})" cy="${-r / 2}" rx="${round(1.32 * r / count)}" ry="${r / 2}"/>`)
  const art = [
    `<g fill="${accent}">${burst(146, 207, 55, 12)}${burst(279, 209, 54, 11)}</g>
     <g fill="${ink}">${burst(218, 181, 30, 10)}${burst(213, 237, 28, 8)}</g>
     <circle cx="146" cy="207" r="12" fill="${ink}"/><circle cx="218" cy="181" r="6" fill="${accent}"/>
     <circle cx="279" cy="209" r="9" fill="${ink}"/><circle cx="213" cy="237" r="6" fill="${accent}"/>`,
    `<circle cx="235" cy="189" r="36" fill="${accent}"/>
     <path d="M65 247Q125 213 169 210C212 205 254 240 335 201V282H65" fill="${paper}"/>
     <g stroke="${ink}" stroke-width="3.6" fill="none">${repeat(22, i =>
       `<path d="M87 ${208 + i * 4} C156 ${112 + i * 8} 237 ${311 + i * 2} 316 ${187 + i * 4}"/>`)}</g>
     <path d="M92 235 Q176 309 321 216 V334H92" fill="${accent}"/>
     <path d="M92 273 Q140 218 311 276 V329H92" fill="${paper}"/>`,
    `<g transform="translate(0 82) scale(1 .68) rotate(-21 200 220)">${repeat(4, i => {
      const x = 85 + i * 58
      const leaf = `M${x} 244 Q${x - 41} 181 ${x + 8} 133 Q${x + 52} 190 ${x} 244`
      return `<path d="${leaf}" fill="${i === 2 ? accent : ink}"/>
        <path d="M${x} 246Q${x + 10} 185 ${x + 8} 143" stroke="${paper}" stroke-width="2" fill="none"/>`
    })}</g>
     <path d="M86 198Q166 251 309 253V321H86" fill="${paper}"/>
     ${repeat(4, i => `<circle cx="${121 + i * 48}" cy="${223 + i * 7}" r="21" fill="${i % 2 ? ink : accent}"/>`)}`,
  ][index]
  const foil = `<linearGradient id="foil">
    <stop stop-color="#685f50"/><stop offset=".055" stop-color="#ded7c8"/>
    <stop offset=".11" stop-color="#a49f91"/><stop offset=".27" stop-color="#fffef7"/>
    <stop offset=".4" stop-color="#eee8db"/><stop offset=".65" stop-color="#b6af9e"/>
    <stop offset=".84" stop-color="#777368"/><stop offset=".94" stop-color="#a5a094"/><stop offset="1" stop-color="#f2eee0"/>
  </linearGradient>`
  const product = `<defs>
    ${foil}
    <linearGradient id="light">
      <stop stop-color="#180e02" stop-opacity=".34"/><stop offset=".09" stop-color="#361702" stop-opacity=".05"/>
      <stop offset=".24" stop-color="#fff" stop-opacity=".17"/><stop offset=".48" stop-color="#fff" stop-opacity="0"/>
      <stop offset=".84" stop-color="#0b0804" stop-opacity=".28"/><stop offset=".955" stop-color="#0b0804" stop-opacity=".39"/>
      <stop offset="1" stop-color="#0b0804" stop-opacity=".15"/>
    </linearGradient>
    <radialGradient id="shadow"><stop stop-color="#321808" stop-opacity=".48"/><stop offset="1" stop-color="#321808" stop-opacity="0"/></radialGradient>
    <linearGradient id="studio" x2="1" y2=".75"><stop stop-color="#fff" stop-opacity=".32"/><stop offset=".7" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#301808" stop-opacity=".08"/></linearGradient>
    <clipPath id="label"><path d="M105 76Q200 92 295 76V328Q200 355 105 328Z"/></clipPath>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2"/></filter>
  </defs>
  <rect width="400" height="400" fill="${stock}"/><rect width="400" height="400" fill="url(#studio)"/>
  <ellipse cx="299" cy="335" rx="177" ry="28" fill="url(#shadow)" transform="rotate(-6 299 335)"/>
  <ellipse cx="204" cy="339" rx="118" ry="17" fill="url(#shadow)"/>
  <path d="M104 319H296V333Q200 360 104 333Z" fill="url(#foil)" stroke="#534632" stroke-opacity=".35"/>
  <path d="M105 331Q200 358 295 331" stroke="#fff" stroke-opacity=".84" fill="none"/>
  <g clip-path="url(#label)">
    <rect x="105" y="70" width="190" height="274" fill="${paper}"/>
    ${art}
    <g fill="${ink}">
      <path transform="translate(132 97) skewX(-6)" d="M0 0H17L26 20L36 0H53L34 32V49H18V32Z M53 1H90V13H69V20H87V31H69V39H91V50H53Z M106 1H122V33Q122 53 100 49L94 47V34Q106 39 106 31Z M128 0H144V48H128Z"/>
      <g text-anchor="middle" font-family="sans-serif" font-weight="bold">
        <text x="200" y="281" font-size="10" letter-spacing="2.4">${origin}</text>
        <text x="200" y="302" font-size="8" letter-spacing="1.3">SPECIALTY COFFEE</text>
        <text x="200" y="319" font-size="7.5" letter-spacing=".8">WHOLE BEAN　 /　 150 g</text>
      </g>
    </g>
    <rect x="105" y="70" width="190" height="274" fill="url(#light)"/>
    <path d="M105 80Q200 99 295 80" fill="none" stroke="#301c09" stroke-width="5" opacity=".26"/>
    <rect x="105" y="70" width="190" height="274" filter="url(#grain)" opacity=".125"/>
  </g>
  <path d="M103 64L297 64V78Q200 95 103 78Z" fill="url(#foil)" stroke="#756951" stroke-width=".6"/>
  <path d="M103 76Q200 93 297 76" fill="none" stroke="#fff" stroke-width="1"/>
  <ellipse cx="200" cy="63" rx="97" ry="10" fill="url(#foil)" stroke="#fffef4" stroke-width="1.3"/>
  <ellipse cx="200" cy="63" rx="89" ry="7.6" fill="#d0caba" stroke="#867d68" stroke-width="1"/>
  <ellipse cx="200" cy="64" rx="85" ry="6.4" fill="url(#foil)" stroke="#fff9e7" stroke-width=".8"/>`
  return svg(`${name} · 包装插画`, 400, 400, product, 'style="width:100%;height:100%;object-fit:contain"')
}

function brew() {
  const lots = [
    { name: '春日白花', origin: 'ETHIOPIA', region: '埃塞俄比亚 · 古吉', notes: '茉莉花、白桃、蜂蜜', price: 108, paper: '#313cca', ink: '#fff7dc', accent: '#ffb5ba', stock: '#d4d8f3' },
    { name: '落日橘园', origin: 'COLOMBIA', region: '哥伦比亚 · 薇拉', notes: '血橙、红茶、焦糖', price: 128, paper: '#f34e18', ink: '#411923', accent: '#ffe584', stock: '#f8d3af' },
    { name: '山野莓果', origin: 'YUNNAN', region: '中国 · 云南保山', notes: '蔓越莓、乌梅、可可', price: 98, paper: '#154d38', ink: '#e8f59e', accent: '#ffa897', stock: '#ceddc5' },
  ]
  const rosette = svg('花标', 40, 40, repeat(10, i =>
    `<path d="M20 19C8 7 21 -10 23 7Q24 14 20 19Z" transform="rotate(${i * 36} 20 20)" fill="#20241e"/>`),
  'style="width:32px;height:32px" data-motion="spin 45s" data-editable="true"')
  const plus = svg('加入购物袋', 35, 35, '<circle cx="17.5" cy="17.5" r="16.8" stroke="#93938a" fill="none"/><path d="M10 17.5H25" stroke="#20241e" stroke-width="1.4"/><path d="M17.5 10V25" stroke="#20241e" stroke-width="1.4"/>', 'style="width:35px;height:35px" data-editable="true"')
  return `<style>
    .coffee { display:flex; flex-direction:column; width:1200px; padding:0 32px; box-sizing:border-box; color:#20241e; background:#fcfbf6; font:14px Inter }
    .between { display:flex; align-items:center; flex-wrap:wrap; gap:12px; justify-content:space-between }
    .menu { padding:22px 0; border-bottom:1px solid #bfbfb6 }
    .brand { display:flex; align-items:center; gap:9px; font-size:26px; font-weight:800; letter-spacing:-1px }
    .small { font:12px Geist Mono; letter-spacing:.8px }
    .bag { padding:10px 19px; background:#20241e; color:#fcfbf6; border-radius:30px; font-size:13px }
    .intro { padding:36px 0 24px; align-items:flex-end }
    .title { display:flex; flex-direction:column; gap:9px }
    .serif { font-family:Noto Serif SC; font-weight:700; line-height:1.25 }
    .lots { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 290px), 1fr)); gap:36px 20px; align-items:start }
    .lot { display:flex; flex-direction:column; min-width:0; gap:17px }
    .photo { display:flex; aspect-ratio:1; align-items:center; justify-content:center; overflow:hidden }
    .description { display:flex; flex-direction:column; gap:6px }
    .detail { font-family:Noto Sans SC; color:#606157; font-size:13px; line-height:1.5 }
    .price { display:flex; align-items:center; gap:10px; font-size:17px; font-weight:550 }
    .foot { border-top:1px solid #bfbfb6; margin-top:34px; padding:20px 0; color:#54554c }
  </style>
  <main class="coffee" lang="zh-CN" data-name="野集 · Seasonal coffee">
    <header class="between menu" data-motion="fade .7s" data-name="店铺导航">
      <div class="brand">${rosette}<div>YEJI 野集</div></div>
      <div class="bag" data-name="购物袋">购物袋　0</div>
    </header>
    <section class="between intro" data-name="本季甄选">
      <div class="title">
        <div class="small" data-motion="fade .9s">THE SEASONAL EDIT　 /　 03</div>
        <div class="serif" style="font-size:52px" data-motion="rise 1s">风味采集</div>
      </div>
      <div class="detail" data-motion="rise 1s .08s">单一产地咖啡豆　 /　 每罐 150 克</div>
    </section>
    <section class="lots" data-name="自适应商品网格">
      ${lots.map((lot, i) => `<article class="lot" data-name="${lot.name}" data-motion="rise 1.1s ${round(.1 + .12 * i)}s">
        <div class="photo" data-name="产品图">${tin(i, lot)}</div>
        <div class="between">
          <div class="description">
            <div class="detail">${lot.region}</div>
            <div class="serif" style="font-size:26px">${lot.name}</div>
            <div class="detail">${lot.notes}</div>
          </div>
          <div class="price"><div>¥${lot.price}</div>${plus}</div>
        </div>
      </article>`).join('')}
    </section>
    <footer class="between small foot" data-name="烘焙与配送" data-motion="fade 1s .5s">
      <div>YEJI COFFEE ROASTERS</div><div>每周二、五烘焙发货</div>
    </footer>
  </main>`
}

export function studyHtml(id) {
  if (id === 'fold') return fold()
  if (id === 'ridge') return ridge()
  if (id === 'luna') return luna()
  if (id === 'brew') return brew()
  throw new Error('Unknown design example.')
}
