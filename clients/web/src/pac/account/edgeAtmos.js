/* oxlint-disable -- PAC-VI visual prototype, retained as the design reference. */
/* PAC · 边缘至弥散 Edge to Atmosphere
 * A design language: a form (letter, number, line, geometry, curve, free form) whose edge is lit,
 * and whose light falls into the page background until it becomes the background.
 *
 *   1  form      crisp above `soft` (50 %) of its height; white at the top, warm core at its bottom edge
 *   2  dissolve  below the soft line the form blurs in place: sigma = kb * px below the line (progressive blur)
 *   3  column    the bottom slice of the form is swept downward as a column of light
 *   4  wash      additive light: left colour spreads lower-left, right colour to the right, mid colour at the bottom
 *   Motion:  enter()  the form surfaces, light falls, the wash blooms           (once, ~1.8 s)
 *            live()   the wash drifts, the column breathes (4 s), never stops  (loop)
 *   prefers-reduced-motion: enter() is a 300 ms fade, live() does nothing.
 *
 * Plain HTML / CSS / SVG + Web Animations. No WebGL, no dependencies.
 *
 *   var ea = EdgeAtmos.mount(el, { form: EdgeAtmos.text('404'), tone: 'brand', width: 1200, height: 640 });
 *   ea.enter().then(ea.live);
 */
var TONES = {
  // K: core light at the edge · L: left · M: deep middle · R: right   (brand = measured from the reference)
  brand: { K: "#FCD3AA", L: "#1E2FD8", M: "#6A2FA8", R: "#F0402F" },
  light: { K: "#B88D96", L: "#6379D7", M: "#9382BA", R: "#CB827F" },
  cold: { K: "#D6F7FF", L: "#2B3CFF", M: "#5B3FD0", R: "#3FC8E8" },
  warm: { K: "#FFE3B5", L: "#FF7A1A", M: "#B0203F", R: "#FF2E3A" },
};
var EASE = "cubic-bezier(.22,1,.36,1)",
  EASE_IO = "cubic-bezier(.65,0,.35,1)";
var FONT = "'Montserrat', 'MiSans', sans-serif";
var seq = 0;

/* ---------- forms: { svg, bounds:[x0,y0,x1,y1] }, drawn in white; black cuts ---------- */
function text(str, o) {
  o = o || {};
  var weight = o.weight || 500,
    font = o.font || FONT,
    size = 100,
    track = o.tracking || 0;
  var b = measureText(str, weight, font, size, track);
  var svg =
    '<text x="0" y="0" font-family="' +
    font.replace(/"/g, "'") +
    '" font-weight="' +
    weight +
    '" font-size="' +
    size +
    '"' +
    (track ? ' letter-spacing="' + track + '"' : "") +
    ">" +
    esc(str) +
    "</text>";
  return { svg: svg, bounds: b, kind: "text" };
}
function measureText(str, weight, font, size, track) {
  if (typeof document === "undefined") return [0, -size * 0.7, size * 0.6 * str.length, 0];
  var c = document.createElement("canvas").getContext("2d");
  c.font = weight + " " + size + "px " + font;
  if ("letterSpacing" in c && track) c.letterSpacing = track + "px";
  var m = c.measureText(str);
  return [
    -m.actualBoundingBoxLeft,
    -m.actualBoundingBoxAscent,
    m.actualBoundingBoxRight,
    m.actualBoundingBoxDescent,
  ];
}
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
}
function path(d, o) {
  // filled outline
  o = o || {};
  return {
    svg: '<path d="' + d + '"' + (o.evenodd ? ' fill-rule="evenodd"' : "") + "/>",
    bounds: o.bounds || pathBounds(d, 0),
    kind: "shape",
  };
}
function stroke(d, width, o) {
  // a line or curve of a given thickness
  o = o || {};
  return {
    svg:
      '<path d="' +
      d +
      '" fill="none" stroke="#fff" stroke-width="' +
      width +
      '" stroke-linecap="' +
      (o.cap || "round") +
      '" stroke-linejoin="round"/>',
    bounds: o.bounds || pathBounds(d, width / 2),
    kind: "line",
  };
}
function pathBounds(d, pad) {
  if (typeof document === "undefined") return [0, 0, 100, 100];
  var ns = "http://www.w3.org/2000/svg",
    s = document.createElementNS(ns, "svg"),
    p = document.createElementNS(ns, "path");
  s.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden");
  p.setAttribute("d", d);
  s.appendChild(p);
  document.body.appendChild(s);
  var bb = p.getBBox();
  document.body.removeChild(s);
  return [bb.x - pad, bb.y - pad, bb.x + bb.width + pad, bb.y + bb.height + pad];
}
var FORMS = {
  // presets in a 100-unit box (bounds are exact)
  line: function () {
    return {
      svg: '<rect x="0" y="49" width="100" height="2.2"/>',
      bounds: [0, 49, 100, 51.2],
      kind: "line",
    };
  },
  triangle: function () {
    return { svg: '<path d="M50 6 L96 86 L4 86 Z"/>', bounds: [4, 6, 96, 86], kind: "shape" };
  },
  circle: function () {
    return { svg: '<circle cx="50" cy="50" r="44"/>', bounds: [6, 6, 94, 94], kind: "shape" };
  },
  square: function () {
    return {
      svg: '<rect x="8" y="8" width="84" height="84"/>',
      bounds: [8, 8, 92, 92],
      kind: "shape",
    };
  },
  diamond: function () {
    return {
      svg: '<path d="M50 4 L96 50 L50 96 L4 50 Z"/>',
      bounds: [4, 4, 96, 96],
      kind: "shape",
    };
  },
  ring: function () {
    return {
      svg: '<circle cx="50" cy="50" r="40" fill="none" stroke="#fff" stroke-width="3"/>',
      bounds: [8.5, 8.5, 91.5, 91.5],
      kind: "line",
    };
  },
  arc: function () {
    return {
      svg: '<path d="M6 80 A44 44 0 0 1 94 80" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>',
      bounds: [4.7, 34.7, 95.3, 81.3],
      kind: "line",
    };
  },
  curve: function () {
    return {
      svg: '<path d="M0 30 C26 96 62 96 100 4" fill="none" stroke="#fff" stroke-width="2.4"/>',
      bounds: [0, 3, 100, 79.5],
      kind: "line",
    };
  },
  wave: function () {
    return {
      svg: '<path d="M0 50 C16 20 34 20 50 50 S84 80 100 50" fill="none" stroke="#fff" stroke-width="2.4"/>',
      bounds: [0, 27, 100, 73],
      kind: "line",
    };
  },
  blob: function () {
    return {
      svg: '<path d="M58 6 C80 4 92 22 86 40 C82 52 96 60 92 74 C86 92 62 90 48 84 C32 78 12 86 8 68 C4 50 22 46 28 34 C34 20 40 8 58 6 Z"/>',
      bounds: [6.4, 5.6, 93.8, 88.6],
      kind: "shape",
    };
  },
};

/* ---------- colour helpers ---------- */
function hex(h) {
  return [1, 3, 5].map(function (i) {
    return parseInt(h.slice(i, i + 2), 16);
  });
}
function mix(a, b, t) {
  return a.map(function (v, i) {
    return v * (1 - t) + b[i] * t;
  });
}
function mul(a, k) {
  return [a[0] * k, a[1] * k, a[2] * k].concat(a.length > 3 ? [a[3]] : []);
}
function rgba(c) {
  var a = c.length > 3 ? c[3] : 1;
  return (
    "rgba(" +
    c
      .slice(0, 3)
      .map(function (v) {
        return Math.round(Math.min(255, Math.max(0, v)));
      })
      .join(",") +
    "," +
    (+a).toFixed(3) +
    ")"
  );
}
function sm(t) {
  return t * t * (3 - 2 * t);
}
function f(n) {
  return (+n).toFixed(2);
}

function vmask(id, a, b, W, H) {
  var st = "";
  for (var i = 0; i <= 8; i++)
    st +=
      '<stop offset="' +
      (i / 8).toFixed(3) +
      '" stop-color="#fff" stop-opacity="' +
      (1 - sm(i / 8)).toFixed(4) +
      '"/>';
  return (
    '<linearGradient id="g' +
    id +
    '" x1="0" x2="0" y1="' +
    f(a) +
    '" y2="' +
    f(b) +
    '" gradientUnits="userSpaceOnUse">' +
    st +
    "</linearGradient>" +
    '<mask id="' +
    id +
    '" maskUnits="userSpaceOnUse" x="0" y="0" width="' +
    W +
    '" height="' +
    H +
    '"><rect width="' +
    W +
    '" height="' +
    H +
    '" fill="url(#g' +
    id +
    ')"/></mask>'
  );
}
// a 2-D colour field: rows of (left, centre, right) gradients blended vertically
function field(uid, rows, x0, x1, W, H) {
  var defs = "",
    layers = "";
  for (var k = rows.length - 1; k >= 0; k--) {
    var c = rows[k][1];
    defs +=
      '<linearGradient id="' +
      uid +
      "h" +
      k +
      '" x1="' +
      f(x0) +
      '" x2="' +
      f(x1) +
      '" y1="0" y2="0" gradientUnits="userSpaceOnUse">' +
      [0, 0.5, 1]
        .map(function (o, j) {
          return '<stop offset="' + o + '" stop-color="' + rgba(c[j]) + '"/>';
        })
        .join("") +
      "</linearGradient>";
    if (k === rows.length - 1)
      layers += '<rect width="' + W + '" height="' + H + '" fill="url(#' + uid + "h" + k + ')"/>';
    else {
      defs += vmask(uid + "b" + k, rows[k][0], rows[k + 1][0], W, H);
      layers +=
        '<rect width="' +
        W +
        '" height="' +
        H +
        '" fill="url(#' +
        uid +
        "h" +
        k +
        ')" mask="url(#' +
        uid +
        "b" +
        k +
        ')"/>';
    }
  }
  return [defs, layers];
}
function blob(cx, cy, sg, c, amp, i) {
  var R = sg * 3.2,
    st = [];
  for (var j = 0; j <= 12; j++)
    st.push(
      "rgba(" +
        c.slice(0, 3).map(Math.round).join(",") +
        "," +
        (amp * Math.exp(-Math.pow((j / 12) * 3.2, 2) / 2)).toFixed(4) +
        ") " +
        ((j / 12) * 100).toFixed(1) +
        "%",
    );
  return (
    '<div class="ea-blob" data-i="' +
    i +
    '" style="position:absolute;left:' +
    f(cx - R) +
    "px;top:" +
    f(cy - R) +
    "px;width:" +
    f(2 * R) +
    "px;height:" +
    f(2 * R) +
    "px;" +
    "background:radial-gradient(ellipse closest-side, " +
    st.join(", ") +
    ');mix-blend-mode:plus-lighter;will-change:transform"></div>'
  );
}

/* ---------- render ----------
   o: form {svg,bounds}, tone 'brand'|'cold'|'warm'|{K,L,M,R}
      width, height   design px of the canvas the light lives in (the background area)
      size            display width (default = width); the whole canvas scales
      x, y            centre-x and top of the form, fractions of width / height (default .5, .18)
      w, h            max width / height of the form, fractions (default .56, .32)
      soft .5, kb .13, slice .88
      bg              the page background the light falls into (default '#111113'); 'transparent' fades by alpha
      stage 1-4       build the recipe step by step                                                     */
function html(o) {
  var W = o.width || 1200,
    H = o.height || Math.round(W * 0.5),
    size = o.size || W,
    k = size / W;
  var soft = o.soft == null ? 0.5 : o.soft,
    kb = o.kb == null ? 0.13 : o.kb,
    slice = o.slice == null ? 0.88 : o.slice;
  var stage = o.stage || 4,
    bg = o.bg || "#111113",
    clear = bg === "transparent";
  var light = o.tone === "light",
    tone = typeof o.tone === "string" ? TONES[o.tone] : o.tone || TONES.brand;
  var K = hex(tone.K),
    L = hex(tone.L),
    M = hex(tone.M),
    R = hex(tone.R),
    core = light ? hex("#0A0A0C") : [255, 255, 255],
    BG = clear ? [0, 0, 0] : hex(bg);
  function toBg(c, t) {
    return clear ? c.slice(0, 3).concat([1 - t]) : mix(c, BG, t);
  }
  var form = o.form || FORMS.triangle(),
    b = form.bounds;
  var sc = Math.min(
    ((o.w == null ? 0.56 : o.w) * W) / (b[2] - b[0]),
    ((o.h == null ? 0.32 : o.h) * H) / (b[3] - b[1]),
  );
  var w = (b[2] - b[0]) * sc,
    h = (b[3] - b[1]) * sc;
  var x0 = (o.x == null ? 0.5 : o.x) * W - w / 2,
    y0 = (o.y == null ? 0.18 : o.y) * H,
    x1 = x0 + w,
    y1 = y0 + h,
    depth = Math.max(1, H - y1);
  var wide = o.spread === "wide";
  var G = Math.max(w, 0.35 * Math.min(W, H)); // wash scale follows the width of the form
  var uid = "ea" + ++seq + "x";
  var shape =
    '<g transform="translate(' +
    f(x0 - b[0] * sc) +
    " " +
    f(y0 - b[1] * sc) +
    ") scale(" +
    sc.toFixed(5) +
    ')" fill="#fff">' +
    form.svg +
    "</g>";
  var ysoft = y0 + soft * h,
    open =
      '<svg width="' +
      W +
      '" height="' +
      H +
      '" viewBox="0 0 ' +
      W +
      " " +
      H +
      '" style="position:absolute;left:0;top:0;display:block;overflow:visible">';

  // 1 · form
  var formRows = [
    [y0, [core, core, core]],
    [y0 + 0.5 * h, [core, core, core]],
    [y0 + 0.78 * h, [mix(core, K, 0.4), mix(core, K, 0.15), mix(core, R, 0.3)]],
    [y1, [K, mix(K, core, 0.35), mix(R, core, 0.4)]],
  ];
  var t1 = field(uid + "t", formRows, x0, x1, W, H);
  var top =
    open +
    '<defs><g id="' +
    uid +
    's">' +
    shape +
    "</g>" +
    t1[0] +
    '<mask id="' +
    uid +
    'sm" maskUnits="userSpaceOnUse" x="0" y="0" width="' +
    W +
    '" height="' +
    H +
    '"><use href="#' +
    uid +
    's"/></mask>' +
    (stage >= 2 ? vmask(uid + "tf", ysoft, ysoft + 0.12 * h, W, H) : "") +
    "</defs>" +
    "<g" +
    (stage >= 2 ? ' mask="url(#' + uid + 'tf)"' : "") +
    '><g mask="url(#' +
    uid +
    'sm)">' +
    t1[1] +
    "</g></g></svg>";

  // 2 + 3 · dissolve + column
  var col = "";
  if (stage >= 2) {
    var ystart = ysoft - 0.02 * h,
      yslice = y0 + slice * h,
      step = Math.max(2, H / 240);
    var rows = formRows.slice(1, -1).concat([
      [y1 - 0.05 * h, [K, mix(K, core, 0.3), mix(R, core, 0.35)]],
      [
        y1 + 0.1 * depth,
        light
          ? [toBg(L, 0.58), toBg(M, 0.66), toBg(R, 0.62)]
          : [mul(mix(K, L, 0.35), 0.85), mul(mix(K, R, 0.45), 0.95), R],
      ],
      [
        y1 + 0.28 * depth,
        light
          ? [toBg(L, 0.78), toBg(M, 0.84), toBg(R, 0.78)]
          : [mix(L, M, 0.3), mix(M, R, 0.55), mul(R, 0.88)],
      ],
      [
        y1 + 0.5 * depth,
        light ? [toBg(L, 0.9), toBg(M, 0.94), toBg(R, 0.9)] : [L, M, toBg(R, 0.45)],
      ],
      [
        y1 + 0.78 * depth,
        light
          ? [toBg(L, 0.97), toBg(M, 1), toBg(R, 0.97)]
          : [toBg(L, 0.55), toBg(M, 0.6), toBg(R, 0.78)],
      ],
      [H, [toBg(L, 1), toBg(M, 1), toBg(R, 1)]],
    ]);
    var column = function (i) {
      // The ten blur bands share the same unfiltered shapes, gradients and mask.
      if (i !== 0) return open + '<use href="#' + uid + 'column"/></svg>';
      var U = uid + "c" + i + "q",
        reps = '<use href="#' + U + 'body"/>';
      if (stage >= 3)
        for (var r = 1; r <= Math.floor((H - yslice) / step) + 1; r++)
          reps += '<use href="#' + U + 'sl" y="' + f(r * step) + '"/>';
      var t2 = field(U, rows, x0, x1, W, H);
      return (
        open +
        "<defs>" +
        '<clipPath id="' +
        U +
        'cl" clipPathUnits="userSpaceOnUse"><rect x="-9999" y="' +
        f(ystart) +
        '" width="99999" height="' +
        H +
        '"/></clipPath>' +
        '<clipPath id="' +
        U +
        'cs" clipPathUnits="userSpaceOnUse"><rect x="-9999" y="' +
        f(yslice) +
        '" width="99999" height="' +
        H +
        '"/></clipPath>' +
        '<g id="' +
        U +
        'body" clip-path="url(#' +
        U +
        'cl)">' +
        shape +
        '</g><g id="' +
        U +
        'sl" clip-path="url(#' +
        U +
        'cs)">' +
        shape +
        "</g>" +
        t2[0] +
        '<mask id="' +
        U +
        'ext" maskUnits="userSpaceOnUse" x="0" y="0" width="' +
        W +
        '" height="' +
        H +
        '">' +
        reps +
        "</mask></defs>" +
        '<g id="' +
        uid +
        'column" mask="url(#' +
        U +
        'ext)">' +
        t2[1] +
        "</g></svg>"
      );
    };
    var span = H - ysoft,
      ds = [0, 0.03, 0.07, 0.12, 0.19, 0.28, 0.4, 0.55, 0.74, 1.0];
    var cs = ds.map(function (d) {
      return ysoft + d * span;
    });
    for (var i = 0; i < cs.length; i++) {
      var yc = cs[i],
        sg = kb * Math.max(0, yc - ysoft),
        prv = cs[i - 1],
        nxt = cs[i + 1],
        m;
      if (i === 0)
        m =
          "linear-gradient(to bottom, #000 0px, #000 " +
          f(yc) +
          "px, transparent " +
          f(nxt) +
          "px)";
      else if (nxt == null)
        m =
          "linear-gradient(to bottom, transparent " +
          f(prv) +
          "px, #000 " +
          f(yc) +
          "px, #000 " +
          H +
          "px)";
      else
        m =
          "linear-gradient(to bottom, transparent " +
          f(prv) +
          "px, #000 " +
          f(yc) +
          "px, transparent " +
          f(nxt) +
          "px)";
      col +=
        '<div style="position:absolute;inset:0;filter:blur(' +
        f(sg) +
        "px);-webkit-mask-image:" +
        m +
        ";mask-image:" +
        m +
        ';mix-blend-mode:plus-lighter">' +
        column(i) +
        "</div>";
    }
  }
  // 4 · wash
  var cx = (x0 + x1) / 2,
    LR = mix(L, R, 0.5);
  var wash =
    stage >= 4
      ? wide
        ? blob(x0 + 0.11 * w, y1 + 0.17 * depth, 0.19 * G, L, 0.17, 1) +
          blob(x1 - 0.1 * w, y1 + 0.14 * depth, 0.19 * G, R, 0.15, 2) +
          blob(cx - 0.19 * w, y1 - 0.02 * h, 0.15 * G, mix(L, M, 0.6), 0.16, 4) +
          blob(cx + 0.12 * w, y1 - 0.04 * h, 0.14 * G, mix(K, R, 0.32), 0.17, 6)
        : blob(cx, y1 + 0.35 * depth, 0.4 * G, LR, 0.12, 5) + // a faint base that joins the patches
          blob(x0 + 0.15 * w, y1 + 0.4 * depth, 0.3 * G, L, 0.5, 0) +
          blob(x0 - 0.05 * w, y1 + 0.18 * depth, 0.2 * G, L, 0.28, 1) +
          blob(x1 - 0.08 * w, y1 + 0.15 * depth, 0.2 * G, R, 0.36, 2) +
          blob(cx + 0.1 * w, y1 + 0.6 * depth, 0.28 * G, M, 0.32, 3) +
          blob(cx, y1 + 0.04 * depth, 0.14 * G, K, 0.16, 4)
      : "";

  var meta = { W: W, H: H, ysoft: ysoft, y0: y0, y1: y1, x0: x0, x1: x1 };
  return (
    '<div class="ea" data-ea=\'' +
    JSON.stringify(meta) +
    "' style=\"position:relative;width:" +
    f(W * k) +
    "px;height:" +
    f(H * k) +
    "px;overflow:hidden;flex-shrink:0;" +
    (clear ? "" : "background:" + bg + ";") +
    (o.radius ? "border-radius:" + o.radius + "px;" : "") +
    '">' +
    '<div class="ea-stage" style="position:absolute;left:0;top:0;width:' +
    W +
    "px;height:" +
    H +
    "px;transform-origin:0 0;transform:scale(" +
    k.toFixed(5) +
    ')">' +
    '<div class="ea-col" style="position:absolute;inset:0;isolation:isolate;will-change:opacity,clip-path">' +
    col +
    "</div>" +
    '<div class="ea-wash" style="position:absolute;inset:0;will-change:opacity,transform">' +
    wash +
    "</div>" +
    '<div class="ea-top" style="position:absolute;inset:0;will-change:opacity,filter,transform">' +
    top +
    "</div></div></div>"
  );
}

/* ---------- motion ---------- */
function reduced() {
  return (
    typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function controller(node) {
  var meta = JSON.parse(node.getAttribute("data-ea")),
    top = node.querySelector(".ea-top"),
    col = node.querySelector(".ea-col"),
    wash = node.querySelector(".ea-wash"),
    blobs = node.querySelectorAll(".ea-blob"),
    loops = [];
  // light falls: a feathered mask slides down from the soft line to the bottom
  var Hh = meta.H,
    F = 0.22 * Hh,
    y0m = meta.ysoft - 0.04 * (meta.y1 - meta.y0);
  var grad =
    "linear-gradient(to bottom, #000 0px, #000 " +
    f(Hh) +
    "px, transparent " +
    f(Hh + F) +
    "px, transparent " +
    f(2 * Hh + F) +
    "px)";
  function maskFrame(p, op) {
    var pos = "0px " + f(p) + "px";
    return { maskPosition: pos, webkitMaskPosition: pos, opacity: op };
  }
  function setColumnMask() {
    ["maskImage", "webkitMaskImage"].forEach(function (k) {
      col.style[k] = grad;
    });
    ["maskSize", "webkitMaskSize"].forEach(function (k) {
      col.style[k] = "100% " + f(2 * Hh + F) + "px";
    });
    ["maskRepeat", "webkitMaskRepeat"].forEach(function (k) {
      col.style[k] = "no-repeat";
    });
  }
  function settle() {
    setColumnMask();
    Object.assign(col.style, maskFrame(0, 1));
  }
  // enter: the form surfaces (0–700 ms) · light falls from the soft line (250–1500) · the wash blooms (550–1800)
  function enter(o) {
    o = o || {};
    var d = o.duration || 1800,
      sp = d / 1800;
    if (reduced())
      return node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, fill: "both" })
        .finished;
    setColumnMask();
    var a = [
      top.animate(
        [
          { opacity: 0, filter: "blur(10px)", transform: "translateY(10px)" },
          { opacity: 1, filter: "blur(0px)", transform: "translateY(0)" },
        ],
        { duration: 700 * sp, easing: EASE, fill: "both" },
      ),
      col.animate([maskFrame(y0m - Hh - F, 0), maskFrame(y0m - Hh - F * 0.4, 1), maskFrame(0, 1)], {
        duration: 1250 * sp,
        delay: 250 * sp,
        easing: EASE,
        fill: "both",
      }),
      wash.animate(
        [
          { opacity: 0, transform: "translateY(-4%) scale(.92)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        { duration: 1250 * sp, delay: 550 * sp, easing: EASE, fill: "both" },
      ),
    ];
    return Promise.all(
      a.map(function (x) {
        return x.finished;
      }),
    );
  }
  // live: the column breathes (4 s), each patch of the wash drifts on its own slow orbit (7–11 s)
  function live() {
    if (reduced()) return api;
    if (loops.length) {
      loops.forEach(function (animation) {
        if (animation.playState === "paused") animation.play();
      });
      return api;
    }
    loops.push(
      // Sample only the ambient motion at 30 Hz, keeping the original easing and duration.
      col.animate([{ opacity: 1, easing: EASE_IO }, { opacity: 0.72 }], {
        duration: 4000,
        direction: "alternate",
        iterations: Infinity,
        easing: "steps(120)",
      }),
    );
    var orbit = [
      [7, 4, 1.12, 9000],
      [-6, 3, 1.16, 7000],
      [6, -3, 1.1, 8000],
      [-5, 5, 1.14, 11000],
      [0, 3, 1.25, 6000],
      [2, 2, 1.06, 13000],
    ];
    Array.prototype.forEach.call(blobs, function (el) {
      var p = orbit[+el.getAttribute("data-i")];
      if (!p) return;
      loops.push(
        el.animate(
          [
            { transform: "translate(0,0) scale(1)", easing: EASE_IO },
            { transform: "translate(" + p[0] + "%," + p[1] + "%) scale(" + p[2] + ")" },
          ],
          {
            duration: p[3],
            direction: "alternate",
            iterations: Infinity,
            easing: "steps(" + (p[3] / 1000) * 30 + ")",
            delay: 1200 * ((+el.getAttribute("data-i") * 0.37) % 1),
          },
        ),
      );
    });
    return api;
  }
  function pause() {
    loops.forEach(function (animation) {
      animation.pause();
    });
  }
  function stop() {
    loops.forEach(function (x) {
      x.cancel();
    });
    loops = [];
  }
  var api = { node: node, enter: enter, settle: settle, live: live, pause: pause, stop: stop };
  return api;
}

function mount(el, o) {
  el.innerHTML = html(o);
  var c = controller(el.firstElementChild);
  if (o.autoplay !== false) {
    c.node.querySelectorAll(".ea-top,.ea-col,.ea-wash").forEach(function (n) {
      n.style.opacity = 0;
    });
    var go = function () {
      c.node.querySelectorAll(".ea-top,.ea-col,.ea-wash").forEach(function (n) {
        n.style.opacity = "";
      });
      c.enter().then(c.live);
    };
    if (o.autoplay === "visible" && typeof IntersectionObserver !== "undefined") {
      var io = new IntersectionObserver(
        function (es) {
          if (es[0].isIntersecting) {
            io.disconnect();
            go();
          }
        },
        { threshold: 0.3 },
      );
      io.observe(c.node);
    } else go();
  }
  return c;
}

export { mount, stroke, text };
