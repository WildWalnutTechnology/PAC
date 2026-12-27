const INK = "#141414",
  W = "#fff";
const P = (d, cls = "pp", st = "") =>
  `<path class="${cls}" ${st ? `style="${st}"` : ""} d="${d}"/>`;
const L = (d, c = INK, w = 3.5) =>
  `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const FACES = {
  round: {
    n: "圆脸",
    ear: 53,
    d: "M100 50 C135 50 154 75 154 108 C154 145 130 168 100 168 C70 168 46 145 46 108 C46 75 65 50 100 50 Z",
  },
  oval: {
    n: "鹅蛋脸",
    ear: 49,
    d: "M100 48 C132 48 150 74 150 106 C150 146 128 172 100 172 C72 172 50 146 50 106 C50 74 68 48 100 48 Z",
  },
  square: {
    n: "方下巴",
    ear: 53,
    d: "M100 50 C136 50 154 74 154 104 C154 130 151 149 138 161 C127 170 114 172 100 172 C86 172 73 170 62 161 C49 149 46 130 46 104 C46 74 64 50 100 50 Z",
  },
};
function circles(cx, cy, rx, ry, a0, a1, step, r) {
  let s = "";
  for (let a = a0; a <= a1; a += step) {
    const t = (a * Math.PI) / 180;
    s += `<circle class="fi" cx="${(cx + rx * Math.cos(t)).toFixed(1)}" cy="${(cy + ry * Math.sin(t)).toFixed(1)}" r="${r}"/>`;
  }
  return s;
}
const CURL_W =
  '<g fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"><path d="M70 56 q6 -6 12 0"/><path d="M110 48 q6 -6 12 0"/><path d="M134 66 q6 -5 10 2"/><path d="M54 76 q4 -6 10 -2"/></g>';
const HAIR = {
  short: {
    n: "短碎发",
    front: P(
      "M44 104 C38 70 50 40 78 34 C86 22 108 22 116 30 C136 28 160 48 158 76 C160 86 158 96 156 104 C150 96 146 88 144 78 C136 84 124 84 116 76 C110 86 96 90 84 84 C78 92 66 96 58 90 C54 96 50 100 44 104 Z",
      "fi",
    ),
  },
  bedhead: {
    n: "乱发",
    front: P(
      "M44 104 C38 66 50 42 72 36 L64 20 L86 30 L92 10 L106 28 L124 14 L126 34 C146 36 162 56 160 76 L174 74 L160 90 L156 104 C150 96 146 88 144 78 C136 84 124 84 116 76 C110 86 96 90 84 84 C78 92 66 96 58 90 C54 96 50 100 44 104 Z",
      "fi",
    ),
  },
  curly: {
    n: "卷发",
    front:
      P(
        "M44 102 C40 58 66 36 100 36 C134 36 160 58 156 102 C150 90 140 80 130 78 C120 80 110 78 100 74 C90 78 80 80 70 78 C60 80 50 90 44 102 Z",
        "fi",
      ) +
      circles(100, 96, 56, 50, 180, 360, 18, 15) +
      [66, 82, 100, 118, 134]
        .map((x) => `<circle class="fi" cx="${x}" cy="${x === 100 ? 72 : 76}" r="7"/>`)
        .join("") +
      CURL_W,
  },
  afro: {
    n: "爆炸头",
    front:
      P(
        "M40 104 C34 50 64 22 100 22 C136 22 166 50 160 104 C150 88 136 78 120 76 C110 80 90 80 80 76 C64 78 50 88 40 104 Z",
        "fi",
      ) +
      circles(100, 74, 66, 58, 150, 390, 20, 20) +
      CURL_W,
  },
  side: {
    n: "侧分",
    front:
      P(
        "M44 104 C38 62 62 34 100 34 C140 34 164 60 156 104 C152 92 150 82 146 74 C128 72 104 64 90 50 C84 68 66 86 44 104 Z",
        "fi",
      ) + L("M118 46 q14 4 22 16", "#fff", 2.6),
  },
  middle: {
    n: "中分",
    front: P(
      "M44 104 C40 60 66 36 100 36 C134 36 160 60 156 104 C150 92 146 82 140 74 C128 70 112 64 102 50 L98 50 C88 64 72 70 60 74 C54 82 50 92 44 104 Z",
      "fi",
    ),
  },
  slick: {
    n: "油头",
    front:
      P(
        "M46 98 C40 54 64 26 102 26 C122 26 140 32 150 46 C160 60 158 80 154 98 C150 84 146 74 140 68 C122 62 80 62 62 68 C54 76 50 86 46 98 Z",
        "fi",
      ) +
      L("M80 64 Q84 44 104 30", "#fff", 3) +
      L("M96 50 Q120 38 142 50 M100 60 Q124 50 146 62", "#fff", 2.6),
  },
  buzz: {
    n: "寸头",
    front: P(
      "M48 96 C46 58 70 40 100 40 C130 40 154 58 152 96 C148 84 142 74 134 70 C116 66 84 66 66 70 C58 74 52 84 48 96 Z",
      "fi",
    ),
  },
  bald: { n: "光头", front: L("M118 62 q10 4 14 13", INK, 3.5) },
  pixie: {
    n: "短发",
    front:
      P(
        "M44 108 C38 62 64 34 102 34 C140 34 162 62 156 106 C152 96 150 86 146 78 C134 82 120 80 110 74 C100 86 82 94 62 96 C56 100 50 104 44 108 Z",
        "fi",
      ) + L("M104 46 q-10 16 -30 26", "#fff", 2.6),
  },
  bob: {
    n: "波波头",
    hideEars: 1,
    back: P(
      "M36 104 C32 54 64 30 100 30 C136 30 168 54 164 104 L166 146 C160 156 148 156 140 150 L60 150 C52 156 40 156 34 146 Z",
      "fi",
    ),
    front: P(
      "M46 102 C44 60 68 38 100 38 C132 38 156 60 154 102 C154 112 154 120 157 128 C149 122 147 108 147 84 Q130 89 114 82 Q100 89 86 82 Q70 89 53 84 C53 108 51 122 43 128 C46 120 46 112 46 102 Z",
      "fi",
    ),
  },
  long: {
    n: "长卷发",
    hideEars: 1,
    back: P(
      "M34 108 C26 52 66 28 100 28 C134 28 174 52 166 108 C178 124 162 138 172 156 C168 176 156 186 160 204 L40 204 C44 186 32 176 28 156 C38 138 22 124 34 108 Z",
      "fi",
    ),
    front: P(
      "M100 38 C66 38 44 62 44 108 C50 96 58 84 66 72 C80 64 92 54 100 44 C108 54 120 64 134 72 C142 84 150 96 156 108 C156 62 134 38 100 38 Z",
      "fi",
    ),
  },
  straight: {
    n: "长直发",
    hideEars: 1,
    back: P("M36 104 C32 52 66 30 100 30 C134 30 168 52 164 104 L168 206 L32 206 Z", "fi"),
    front: P(
      "M100 38 C66 38 44 62 44 112 C48 130 50 150 46 170 C56 150 58 120 58 96 C70 80 90 64 100 46 C110 64 130 80 142 96 C142 120 144 150 154 170 C150 150 152 130 156 112 C156 62 134 38 100 38 Z",
      "fi",
    ),
  },
  bun: {
    n: "丸子头",
    top: '<circle class="fi" cx="100" cy="30" r="22"/>',
    front:
      P(
        "M46 104 C42 64 64 42 100 42 C136 42 158 64 154 104 C148 94 144 86 140 78 C128 82 114 78 106 66 C102 78 94 84 84 86 C74 92 62 94 46 104 Z",
        "fi",
      ) + L("M52 100 q-6 14 -2 24", INK, 3.5),
  },
  buns: {
    n: "双丸子",
    top: '<circle class="fi" cx="62" cy="46" r="16"/><circle class="fi" cx="138" cy="46" r="16"/>',
    front: P(
      "M100 40 C66 40 44 62 44 104 C52 92 62 82 72 74 C84 68 94 58 100 46 C106 58 116 68 128 74 C138 82 148 92 156 104 C156 62 134 40 100 40 Z",
      "fi",
    ),
  },
  pony: {
    n: "马尾",
    back: P(
      "M138 58 C176 58 186 100 178 140 C174 158 160 164 156 150 C166 120 164 90 140 76 Z",
      "fi",
    ),
    front:
      P(
        "M44 104 C40 62 64 38 100 38 C136 38 160 62 156 104 C150 90 146 80 140 72 C118 80 86 76 66 62 C60 76 52 90 44 104 Z",
        "fi",
      ) +
      '<rect x="146" y="56" width="10" height="16" rx="4" fill="#fff" stroke="#141414" stroke-width="3.5" transform="rotate(30 151 64)"/>',
  },
};
const MOODS = {
  smile: {
    n: "微笑",
    eyes: "dot",
    brows: "M74 96 Q82 91 90 95 M110 95 Q118 91 126 96",
    mouth: L("M90 138 Q100 147 110 138", INK, 5),
  },
  confident: {
    n: "自信",
    eyes: "dot",
    brows: "M74 95 Q82 92 90 95 M110 92 Q118 86 126 90",
    mouth: L("M89 139 Q103 146 113 133", INK, 5),
  },
  grin: {
    n: "开朗",
    eyes: "dot",
    brows: "M74 92 Q82 86 90 90 M110 90 Q118 86 126 92",
    mouth:
      '<path class="fi" stroke="#141414" stroke-width="4" stroke-linejoin="round" d="M84 134 Q100 137 116 134 Q114 156 100 156 Q86 156 84 134 Z"/><path fill="#fff" d="M91 147 Q100 142 109 147 Q105 152 100 152 Q95 152 91 147 Z"/>',
  },
  neutral: {
    n: "平静",
    eyes: "dot",
    brows: "M74 96 Q82 94 90 96 M110 96 Q118 94 126 96",
    mouth: L("M93 141 L107 141", INK, 5),
  },
  tired: {
    n: "疲惫",
    eyes: "half",
    brows: "M74 98 Q82 96 90 98 M110 98 Q118 96 126 98",
    mouth: L("M93 142 Q100 140 107 142", INK, 5),
    extra: L("M75 124 Q82 128 89 124 M111 124 Q118 128 125 124", INK, 3),
  },
  gentle: {
    n: "温和",
    eyes: "happy",
    brows: "M74 96 Q82 92 90 95 M110 95 Q118 92 126 96",
    mouth: L("M92 139 Q100 145 108 139", INK, 5),
  },
};
const EYES = {
  dot: '<ellipse class="fi" cx="82" cy="112" rx="4.6" ry="5.6"/><ellipse class="fi" cx="118" cy="112" rx="4.6" ry="5.6"/>',
  half:
    '<ellipse class="fi" cx="82" cy="115" rx="4.4" ry="4.2"/><ellipse class="fi" cx="118" cy="115" rx="4.4" ry="4.2"/>' +
    L("M74 111 Q82 108 90 111 M110 111 Q118 108 126 111", INK, 4),
  happy: L("M74 115 Q82 105 90 115 M110 115 Q118 105 126 115", INK, 5),
};
const NOSE = L("M103 116 C108 124 106 129 99 128", INK, 4.5);
const GLASSES = {
  none: { n: "无" },
  round: {
    n: "圆框",
    d: '<g class="ln" style="stroke-width:4.5"><circle cx="82" cy="112" r="13"/><circle cx="118" cy="112" r="13"/><path d="M95 110 Q100 106 105 110 M69 109 L52 105 M131 109 L148 105"/></g>',
  },
  square: {
    n: "粗框",
    d: '<g class="ln" style="stroke-width:6"><rect x="66" y="101" width="31" height="23" rx="8"/><rect x="103" y="101" width="31" height="23" rx="8"/><path d="M97 110 L103 110 M66 108 L52 104 M134 108 L148 104"/></g>',
  },
  thin: {
    n: "细框",
    d: '<g class="ln" style="stroke-width:3"><rect x="67" y="104" width="29" height="18" rx="4"/><rect x="104" y="104" width="29" height="18" rx="4"/><path d="M96 110 L104 110 M67 108 L52 105 M133 108 L148 105"/></g>',
  },
  half: {
    n: "半框",
    d: '<g class="ln"><path style="stroke-width:7" d="M66 104 Q82 100 97 104 M103 104 Q118 100 134 104"/><path style="stroke-width:2.6" d="M66 104 Q66 122 82 123 Q96 122 97 104 M103 104 Q104 122 118 123 Q134 122 134 104"/><path style="stroke-width:4" d="M97 106 L103 106 M66 106 L52 103 M134 106 L148 103"/></g>',
  },
  shades: {
    n: "墨镜",
    hidesEyes: 1,
    d: '<g><path class="fi" d="M64 104 H98 V114 C98 124 92 128 82 128 C70 128 64 122 64 112 Z M102 104 H136 V112 C136 122 130 128 118 128 C108 128 102 124 102 114 Z"/><path class="ln" style="stroke-width:4.5" d="M62 104 H138 M64 106 L52 103 M136 106 L148 103"/><path fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" d="M72 110 l6 -3 M110 110 l6 -3"/></g>',
  },
};
const HATS = {
  none: { n: "无" },
  cap: {
    n: "棒球帽",
    d:
      P("M42 88 C40 46 68 26 100 26 C134 26 160 46 158 88 C130 78 70 78 42 88 Z") +
      L("M100 28 C92 46 92 66 96 82") +
      '<circle class="fi" cx="100" cy="27" r="4.5"/>' +
      P(
        "M42 88 C70 78 130 78 158 88 C166 94 160 98 150 97 C120 90 80 90 50 97 C40 98 34 94 42 88 Z",
      ),
  },
  backcap: {
    n: "反戴帽",
    d:
      P("M150 70 Q180 64 186 78 Q176 88 154 86 Z") +
      P("M44 90 C40 46 68 28 100 28 C134 28 160 46 156 90 C130 80 70 80 44 90 Z") +
      L("M100 30 C108 48 108 68 104 84") +
      P("M88 84 h24 v8 h-24 z", "pp", "stroke-width:3.5"),
  },
  beanie: {
    n: "毛线帽",
    d:
      P("M44 84 C42 42 70 24 100 24 C130 24 158 42 156 84 Z", "fi") +
      P("M40 84 C70 74 130 74 160 84 L160 96 C130 86 70 86 40 96 Z") +
      L("M60 82 v8 M80 79 v8 M100 78 v8 M120 79 v8 M140 82 v8", INK, 3),
  },
  beret: {
    n: "贝雷帽",
    d:
      P("M44 74 C38 46 86 28 132 36 C166 42 172 64 152 74 C120 86 66 86 44 74 Z", "fi") +
      L("M120 34 l5 -9", INK, 5) +
      L("M56 72 Q100 80 146 70", "#fff", 2.6),
  },
  bucket: {
    n: "渔夫帽",
    d:
      P("M56 78 C54 44 74 30 100 30 C126 30 146 44 144 78 Z") +
      P(
        "M34 96 C40 80 56 74 100 74 C144 74 160 80 166 96 C150 90 130 86 100 86 C70 86 50 90 34 96 Z",
      ),
  },
  phones: {
    n: "耳机",
    d:
      '<path class="ln" style="stroke-width:13" d="M40 108 C34 36 166 36 160 108"/><path fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" d="M40 108 C34 36 166 36 160 108"/><rect class="pp" x="27" y="92" width="24" height="38" rx="11"/><rect class="pp" x="149" y="92" width="24" height="38" rx="11"/>' +
      L("M36 102 v18 M164 102 v18"),
  },
  headset: {
    n: "耳麦",
    d:
      '<path class="ln" style="stroke-width:10" d="M42 108 C36 40 164 40 158 108"/><path fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" d="M42 108 C36 40 164 40 158 108"/><rect class="pp" x="30" y="96" width="22" height="32" rx="10"/><rect class="pp" x="148" y="96" width="22" height="32" rx="10"/>' +
      L("M40 126 Q44 150 76 148", INK, 4.5) +
      '<rect class="fi" x="74" y="142" width="14" height="10" rx="5"/>',
  },
};
function stubble() {
  let s = "";
  for (const [rx, ry, a0] of [
    [40, 42, 30],
    [33, 35, 45],
  ])
    for (let a = a0; a <= 180 - a0; a += 10) {
      const r = (a * Math.PI) / 180;
      s += `<circle class="fi" cx="${(100 + rx * Math.cos(r)).toFixed(1)}" cy="${(120 + ry * Math.sin(r)).toFixed(1)}" r="1.9"/>`;
    }
  return s;
}
const BEARDS = {
  none: { n: "无" },
  full: {
    n: "络腮胡",
    d: P(
      "M48 120 C50 156 74 176 100 176 C126 176 150 156 152 120 C145 138 134 148 120 151 C110 153 90 153 80 151 C66 148 55 138 48 120 Z",
      "fi",
    ),
  },
  stubble: { n: "胡茬", d: stubble() },
  mustache: {
    n: "八字胡",
    d: P("M84 135 Q92 127 100 132 Q108 127 116 135 Q108 139 100 135 Q92 139 84 135 Z", "fi"),
  },
  goatee: { n: "山羊胡", d: P("M90 152 Q100 170 110 152 Q100 157 90 152 Z", "fi") },
};
function hoodBack(k) {
  if (k === "none") return "";
  const f = k === "black" ? INK : W,
    lc = k === "black" ? W : INK;
  return (
    `<path d="M100 14 C152 14 182 56 180 112 C179 150 166 178 146 196 L54 196 C34 178 21 150 20 112 C18 56 48 14 100 14 Z" fill="${f}" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/>` +
    L("M82 172 L80 194 M118 172 L120 194", lc, 3.5) +
    `<circle cx="80" cy="195" r="3" fill="${lc}"/><circle cx="120" cy="195" r="3" fill="${lc}"/>`
  );
}
function hoodRim(k) {
  if (k === "none") return "";
  const d = "M48 120 C40 60 64 31 100 31 C136 31 160 60 152 120";
  return k === "black"
    ? L(d, INK, 18) + L("M55 118 C48 68 70 41 100 41 C130 41 152 68 145 118", W, 3)
    : L(d, INK, 22) +
        L(d, W, 12) +
        L("M100 15 V20", INK, 3.5) +
        L("M34 140 C30 100 40 60 60 40 M166 140 C170 100 160 60 140 40", INK, 2.6);
}
const EARX = {
  none: { n: "无" },
  earring: { n: "耳环", ear: "ring" },
  stud: { n: "耳钉", ear: "stud" },
  pencil: {
    n: "耳后铅笔",
    d: '<g transform="rotate(40 158 100)"><rect class="pp" style="stroke-width:3.5" x="134" y="94" width="40" height="11" rx="2"/><path class="pp" style="stroke-width:3.5" d="M174 94 L186 99.5 L174 105 Z"/><path class="fi" d="M182 97.6 L186 99.5 L182 101.4 Z"/><path class="fi" d="M134 94 h6 v11 h-6 z"/></g>',
  },
  brush: {
    n: "耳后画笔",
    d: '<g transform="rotate(42 158 100)"><rect class="pp" style="stroke-width:3.5" x="126" y="95" width="44" height="9" rx="4"/><rect class="fi" x="168" y="94" width="8" height="11" rx="1"/><path class="fi" d="M175 94.5 Q190 96 194 99.5 Q190 103 175 104.5 Z"/></g>',
  },
  bud: {
    n: "蓝牙耳机",
    d: '<rect class="pp" style="stroke-width:3.5" x="150" y="108" width="12" height="12" rx="6"/><rect class="pp" style="stroke-width:3.5" x="153" y="116" width="7" height="20" rx="3.5"/>',
  },
  earset: {
    n: "演讲耳麦",
    d:
      L("M150 102 C164 98 168 118 156 124", INK, 3.5) +
      L("M156 124 Q146 146 116 144", INK, 3.5) +
      '<rect class="fi" x="106" y="139" width="13" height="9" rx="4.5"/>',
  },
};
const FACEX = {
  none: { n: "无" },
  freckle: {
    n: "雀斑",
    d: '<g class="fi"><circle cx="68" cy="128" r="2.2"/><circle cx="75" cy="133" r="2.2"/><circle cx="64" cy="135" r="2.2"/><circle cx="132" cy="128" r="2.2"/><circle cx="125" cy="133" r="2.2"/><circle cx="136" cy="135" r="2.2"/></g>',
  },
  paint: {
    n: "颜料点",
    d:
      P(
        "M62 128 C60 120 70 118 74 123 C80 122 82 130 76 133 C74 140 64 138 64 133 C58 133 58 128 62 128 Z",
        "fi",
      ) +
      '<circle class="pp" style="stroke-width:3.5" cx="132" cy="134" r="5"/><circle class="fi" cx="140" cy="126" r="2.6"/>',
  },
  bandaid: {
    n: "创可贴",
    d: '<g transform="rotate(-24 130 132)"><rect class="pp" style="stroke-width:4" x="114" y="125" width="32" height="13" rx="6.5"/><rect class="pp" style="stroke-width:3" x="124" y="125" width="12" height="13"/><g class="fi"><circle cx="128" cy="129" r="1.2"/><circle cx="132" cy="134" r="1.2"/></g></g>',
  },
  blush: {
    n: "腮红线",
    d: L(
      "M64 128 l-4 6 M70 128 l-4 6 M76 128 l-4 6 M136 128 l-4 6 M142 128 l-4 6 M130 128 l-4 6",
      INK,
      2.6,
    ),
  },
};
function ears(f, ex) {
  const a = 100 - f.ear,
    b = 100 + f.ear;
  let s =
    P(`M${a + 7} 100 C${a - 15} 95 ${a - 15} 131 ${a + 7} 126`) +
    P(`M${b - 7} 100 C${b + 15} 95 ${b + 15} 131 ${b - 7} 126`) +
    L(`M${a + 1} 107 q-5 6 0 12 M${b - 1} 107 q5 6 0 12`);
  if (ex.ear === "ring")
    s += `<circle cx="${a - 1}" cy="136" r="5.5" fill="none" stroke="#141414" stroke-width="3.5"/><circle cx="${b + 1}" cy="136" r="5.5" fill="none" stroke="#141414" stroke-width="3.5"/>`;
  if (ex.ear === "stud")
    s += `<circle class="fi" cx="${a - 2}" cy="126" r="3.4"/><circle class="fi" cx="${b + 2}" cy="126" r="3.4"/>`;
  return s;
}
const DEF = {
  face: "round",
  hair: "short",
  mood: "smile",
  glasses: "none",
  hat: "none",
  hood: "none",
  fore: "none",
  earx: "none",
  facex: "none",
  beard: "none",
  mouthx: "none",
  tear: "none",
  thair: "none",
  icon: "star",
  eyes: "dot",
  brow: "normal",
};
function hairLayer(parts) {
  return parts ? `<g class="portrait-hair">${parts}</g>` : "";
}

export function head(cc, o = {}) {
  const c = { ...DEF, ...cc };
  const f = FACES[c.face] || FACES.round,
    h = HAIR[c.hair] || HAIR.short,
    m = MOODS[c.mood] || MOODS.smile,
    g = GLASSES[c.glasses] || GLASSES.none,
    hat = HATS[c.hat] || HATS.none,
    bd = BEARDS[c.beard] || BEARDS.none,
    ex = EARX[c.earx] || EARX.none,
    fx = FACEX[c.facex] || FACEX.none;
  const hooded = c.hood !== "none",
    covered = (!!hat.d && !["phones", "headset"].includes(c.hat)) || hooded;
  const showEars = !h.hideEars && !hooded;
  const wrap = (cls, content) => (content ? `<g class="${cls}">${content}</g>` : "");
  const inner =
    (o.style
      ? "<style>.ln{fill:none;stroke:#141414;stroke-width:5;stroke-linecap:round;stroke-linejoin:round}.fi{fill:#141414}.pp{fill:#fff;stroke:#141414;stroke-width:5;stroke-linejoin:round}</style>"
      : "") +
    wrap("portrait-layer-outfit", hoodBack(c.hood)) +
    wrap("portrait-layer-hair", hooded ? "" : hairLayer(h.back)) +
    wrap("portrait-layer-head", (showEars ? ears(f, ex) : "") + P(f.d)) +
    wrap(
      "portrait-layer-features",
      (m.extra || "") + (c.beard === "full" || c.beard === "stubble" ? bd.d : "") + (fx.d || ""),
    ) +
    wrap("portrait-layer-hair", hairLayer((covered ? "" : h.top || "") + (h.front || ""))) +
    wrap(
      "portrait-layer-features",
      '<g class="browsG">' +
        L(m.brows, INK, (BROWS_W[c.brow] || BROWS_W.normal).w) +
        '</g><g class="eyesG">' +
        (g.hidesEyes
          ? ""
          : m.fe
            ? EYES[m.fe]
            : m.eyes === "happy"
              ? EYES.happy
              : EYES[c.eyes] || EYES.dot) +
        "</g>" +
        NOSE +
        (c.beard === "mustache" ? bd.d : "") +
        m.mouth +
        (c.beard === "goatee" ? bd.d : ""),
    ) +
    wrap(
      "portrait-layer-outfit",
      (g.d || "") +
        hoodRim(c.hood) +
        (hat.d || "") +
        (ex.d && (showEars || ["earset", "coil"].includes(c.earx)) ? ex.d : ""),
    );
  if (o.raw) return inner;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -24 212 222">` + inner + `</svg>`;
}

GLASSES.monocle = {
  n: "单片眼镜",
  d:
    '<circle cx="118" cy="112" r="13" fill="none" stroke="#141414" stroke-width="5"/>' +
    L("M131 114 Q140 130 134 150", INK, 2.4),
};
GLASSES.hud = {
  n: "数据眼镜",
  d:
    '<path class="ln" style="stroke-width:5" d="M62 98 H138 Q148 98 148 108 V118 Q148 128 138 128 H62 Q52 128 52 118 V108 Q52 98 62 98 Z"/>' +
    L("M126 120 L131 113 L136 117 L143 105", INK, 2.8) +
    '<circle class="fi" cx="143" cy="105" r="2.4"/>' +
    L("M60 104 h10", INK, 2.4) +
    L("M52 108 L44 104 M148 108 L156 104", INK, 4),
};
EARX.coil = {
  n: "螺旋耳机线",
  d:
    '<circle class="fi" cx="153" cy="113" r="5"/>' +
    L(
      "M154 118 c7 3 -5 7 1 10 c7 3 -5 7 1 10 c7 3 -5 7 1 10 c7 3 -5 7 1 10 c7 3 -5 7 1 10 L156 196",
      INK,
      3,
    ),
};
/* 头上只留自然的东西：不用服饰，也不把工具插在头上 */
for (const k of ["goggle"]) delete GLASSES[k];
for (const k of ["cap", "backcap", "beanie", "beret", "bucket", "visor", "hardhat", "chef"])
  delete HATS[k];
HATS.phones.n = "耳机";
HATS.headset.n = "耳麦";
delete EARX.earring;
delete EARX.stud;
delete EARX.pencil;
delete EARX.brush;
delete HAIR.long;
delete HAIR.straight;
delete HAIR.bob;
HAIR.pixie.n = "短发（女）";
HAIR.bun.n = "丸子头（女）";
HAIR.buns.n = "双丸子（女）";
HAIR.pony.n = "马尾（女）";
function dotsOn(cx, cy, rx, ry, a0, a1, step, r = 1.8) {
  let s = "";
  for (let a = a0; a <= a1; a += step) {
    const t = (a * Math.PI) / 180;
    s += `<circle class="fi" cx="${(cx + rx * Math.cos(t)).toFixed(1)}" cy="${(cy + ry * Math.sin(t)).toFixed(1)}" r="${r}"/>`;
  }
  return s;
}
Object.assign(HAIR, {
  bowl: {
    n: "锅盖头",
    front:
      P(
        "M42 106 C38 52 66 30 100 30 C134 30 162 52 158 106 L150 106 L150 88 L50 88 L50 106 Z",
        "fi",
      ) + L("M70 46 Q100 36 132 46", "#fff", 2.6),
  },
  spiky: {
    n: "刺猬头",
    front: P(
      "M44 100 L34 86 L45 78 L34 62 L51 60 L46 42 L63 46 L64 27 L80 37 L88 18 L100 33 L112 18 L120 37 L136 27 L137 46 L154 42 L149 60 L166 62 L155 78 L166 86 L156 100 C150 92 146 84 142 78 C126 82 112 80 100 74 C88 80 74 82 58 78 C54 84 50 92 44 100 Z",
      "fi",
    ),
  },
  mohawk: {
    n: "莫西干",
    front:
      dotsOn(100, 98, 50, 46, 195, 345, 9) +
      dotsOn(100, 98, 43, 39, 200, 340, 10) +
      P("M86 70 C80 44 86 16 100 4 C114 16 120 44 114 70 C108 64 92 64 86 70 Z", "fi"),
  },
  quiff: {
    n: "侧边大波浪",
    front:
      '<path class="fi"  d="M44 104 C38 66 56 40 86 34 C96 22 118 20 130 28 C150 28 164 46 158 70 C160 82 158 94 156 104 C150 94 148 84 144 76 C136 80 126 78 120 72 C116 80 106 84 96 82 C100 72 98 62 92 56 C80 70 62 86 44 104 Z"/>',
  },
  receding: {
    n: "地中海",
    front:
      P("M47 116 C42 94 46 80 58 70 C62 82 62 98 59 116 Z", "fi") +
      P("M153 116 C158 94 154 80 142 70 C138 82 138 98 141 116 Z", "fi") +
      L("M86 52 Q100 47 116 52 M90 58 Q102 54 114 58", INK, 3),
  },
  flattop: {
    n: "板寸",
    front:
      P(
        "M48 98 C46 74 49 52 54 38 L146 38 C151 52 154 74 152 98 C148 86 144 78 138 72 C120 68 80 68 62 72 C56 78 52 86 48 98 Z",
        "fi",
      ) + L("M70 42 v18 M86 42 v16 M100 42 v16 M114 42 v16 M130 42 v18", "#fff", 2.2),
  },
});
Object.assign(EYES, {
  narrow: L("M75 112 h14 M111 112 h14", INK, 5),
  big: '<ellipse class="fi" cx="82" cy="112" rx="6.4" ry="7.6"/><ellipse class="fi" cx="118" cy="112" rx="6.4" ry="7.6"/><circle fill="#fff" cx="84.5" cy="109" r="2.2"/><circle fill="#fff" cx="120.5" cy="109" r="2.2"/>',
  sleepy:
    '<ellipse class="fi" cx="82" cy="115" rx="4.6" ry="4.2"/><ellipse class="fi" cx="118" cy="115" rx="4.6" ry="4.2"/>' +
    L("M73 111 Q82 108 91 111 M109 111 Q118 108 127 111", INK, 4),
  sharp:
    '<path class="fi" d="M73 115 Q81 105 91 108 Q86 117 73 115 Z"/><path class="fi" d="M127 115 Q119 105 109 108 Q114 117 127 115 Z"/>',
  round:
    '<circle cx="82" cy="112" r="7.5" fill="#fff" stroke="#141414" stroke-width="4"/><circle cx="118" cy="112" r="7.5" fill="#fff" stroke="#141414" stroke-width="4"/><circle class="fi" cx="83" cy="113" r="3.4"/><circle class="fi" cx="119" cy="113" r="3.4"/>',
});
const BROWS_W = {
  normal: { n: "普通", w: 5 },
  thick: { n: "浓眉", w: 8.5 },
  thin: { n: "细眉", w: 3 },
};
MOODS.tired.eyes = "dot";
MOODS.grin.n = "开朗";

const TIE = (x, y, r) =>
  `<rect x="${x - 5}" y="${y - 8}" width="10" height="16" rx="4" fill="#fff" stroke="#141414" stroke-width="3.5" transform="rotate(${r} ${x} ${y})"/>`;
const SHORT_F =
  "M44 110 C38 62 64 36 100 36 C136 36 162 62 156 110 C152 100 150 90 146 82 C132 88 116 86 106 76 C100 86 86 92 70 92 C60 94 52 100 44 110 Z";
Object.assign(HAIR, {
  twinshort: {
    n: "短发双马尾（女）",
    back:
      P("M50 80 C32 70 16 82 18 100 C19 112 26 120 32 118 C32 106 38 96 50 92 Z", "fi") +
      P("M150 80 C168 70 184 82 182 100 C181 112 174 120 168 118 C168 106 162 96 150 92 Z", "fi"),
    front: P(SHORT_F, "fi") + TIE(50, 84, -30) + TIE(150, 84, 30),
  },
  twintails: {
    n: "双马尾（女）",
    back:
      P("M50 76 C24 78 16 112 22 142 C26 162 38 174 46 168 C36 146 38 112 54 90 Z", "fi") +
      P("M150 76 C176 78 184 112 178 142 C174 162 162 174 154 168 C164 146 162 112 146 90 Z", "fi"),
    front: P(SHORT_F, "fi") + TIE(50, 80, -20) + TIE(150, 80, 20),
  },
});

Object.assign(EYES, {
  xx: L("M75 105 L89 112 L75 119 M125 105 L111 112 L125 119", INK, 5),
  closed: L("M74 111 Q82 118 90 111 M110 111 Q118 118 126 111", INK, 5),
});
Object.assign(MOODS, {
  s_think: {
    n: "思考",
    brows: "M74 97 Q82 95 90 97 M110 91 Q118 85 126 90",
    mouth: L("M94 142 Q102 139 109 140", INK, 5),
  },
  s_run: {
    n: "运行中",
    brows: "M74 94 L90 98 M110 98 L126 94",
    mouth: L("M94 141 L106 141", INK, 5),
  },
  s_need: {
    n: "需要你",
    brows: "M74 92 Q82 86 90 90 M110 90 Q118 86 126 92",
    mouth:
      '<path class="fi" stroke="#141414" stroke-width="4" stroke-linejoin="round" d="M90 136 Q100 135 110 136 Q109 151 100 151 Q91 151 90 136 Z"/>',
  },
  s_done: {
    n: "完成",
    fe: "happy",
    brows: "M74 92 Q82 86 90 90 M110 90 Q118 86 126 92",
    mouth: MOODS.grin.mouth,
  },
  s_err: {
    n: "出错",
    fe: "xx",
    brows: "M74 98 L90 92 M110 92 L126 98",
    mouth: L("M87 144 Q91 138 95 144 Q99 150 103 144 Q107 138 111 144", INK, 4.5),
  },
  s_off: {
    n: "离线",
    fe: "closed",
    brows: "M74 99 Q82 97 90 99 M110 99 Q118 97 126 99",
    mouth: L("M96 142 Q100 145 104 142", INK, 5),
  },
  s_annoyed: {
    n: "不耐烦",
    fe: "sleepy",
    brows: "M74 97 L90 99 M110 99 L126 97",
    mouth: L("M93 142 L107 142", INK, 5),
  },
  s_pet: {
    n: "被摸头",
    fe: "happy",
    brows: "M74 95 Q82 91 90 94 M110 94 Q118 91 126 95",
    mouth: L("M90 139 Q100 147 110 139", INK, 5),
  },
  s_peek: {
    n: "偷看",
    fe: "sleepy",
    brows: "M74 99 Q82 97 90 99 M110 99 Q118 97 126 99",
    mouth: L("M96 142 Q100 144 104 142", INK, 5),
  },
});
