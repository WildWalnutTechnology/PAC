// Corolla Gleam — Originkit. Fixed glass fan preset for the Agent computer.
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { observeResize } from "~/lib/observeResize";

const BLADES = 27;
const LENGTH = 600;
const RADIUS = 141;
const THICKNESS = 26;
const INNER = (LENGTH * 0.22) / 0.78;
const DEG = Math.PI / 180;
const STEP = 360 / BLADES;

const colors = {
  W: [217, 112, 62],
  C: [91, 97, 207],
  P: [181, 31, 102],
  D: [51, 0, 204],
  L: [176, 168, 236],
  T: [0, 137, 137],
  H: [246, 221, 168],
  K: [0, 0, 0],
} as const;

const face = [0.1998, 0.3677, 0.5051, 0.6153, 0.7027, 0.7713];
const wall = [1, 0.9798, 0.9299, 0.8631, 0.7883, 0.7115, 0.6365, 0.56, 0.49, 0.4, 0.29, 0];

// The film changes with facing angle (rows) and distance from the root (columns).
// Each "AB t g" stop is mix(A, B, t) * g. Left and right reflect different colours.
const films = [
  {
    angles: face,
    rows: [
      "TK 0.85 0.95,WK 0.85 0.50,WP 0.15 0.25,WK 0.55 1.20,WK 0.55 1.20,WK 0.30 1.30,WK 0.30 1.30,WP 0.15 0.80,WP 0.35 0.85",
      "DT 0.10 0.20,DK 0.70 1.15,PD 0.95 0.45,DK 0.20 0.60,WD 0.95 0.60,PD 0.85 0.80,PD 0.80 0.60,PD 0.85 0.40,PD 0.75 0.55",
      "DT 0.40 0.70,DT 0.40 0.70,DT 0.50 0.95,DT 0.55 1.10,DT 0.50 1.10,CD 0.35 1.05,DL 0.20 1.05,DL 0.30 1.00,DL 0.50 1.05",
      "LT 0.55 0.65,LT 0.55 0.65,LT 0.55 0.65,DT 0.90 0.90,CT 0.45 1.00,CT 0.30 1.15,CL 0.45 0.95,CL 0.40 1.00,CL 0.65 1.05",
      "CT 0.60 0.90,CT 0.60 0.90,CT 0.60 0.90,CT 0.60 0.90,CT 0.45 1.00,CT 0.30 1.05,CL 0.30 0.95,CL 0.45 1.00,CL 0.75 1.00",
      "DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95,DL 0.70 0.95",
    ],
  },
  {
    angles: face,
    rows: [
      "CK 0.90 0.95,WK 0.70 0.40,WP 0.30 0.50,WK 0.35 1.20,WK 0.35 1.20,WL 0.35 0.95,WL 0.35 0.95,WK 0.15 1.10,WP 0.20 0.90",
      "DK 0.90 0.70,DK 0.85 1.30,DK 0.70 1.25,PD 0.85 0.55,PD 0.85 0.65,PD 0.80 0.60,DK 0.80 1.20,WD 0.90 0.20,PD 0.60 0.25",
      "DT 0.30 0.50,DT 0.30 0.50,DT 0.40 0.75,DT 0.45 0.95,DT 0.45 0.85,CD 0.50 0.90,CD 0.05 0.70,DL 0.55 0.55,DL 0.40 0.95",
      "DT 0.80 0.75,DT 0.80 0.75,DT 0.80 0.75,DT 0.90 0.80,CT 0.45 0.85,CT 0.15 1.05,CL 0.50 0.85,LT 0.15 0.75,DL 0.80 1.00",
      "CT 0.60 0.90,CT 0.60 0.90,CT 0.60 0.90,CT 0.60 0.90,CT 0.45 1.00,CT 0.30 1.05,CL 0.30 0.95,CL 0.45 1.00,CL 0.75 1.00",
      "CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05,CP 0.05 1.05",
    ],
  },
  {
    angles: wall,
    rows: [
      "CL 0.75 0.90,WP 0.20 1.00,WP 0.90 1.20,PD 0.20 1.30,PD 0.40 1.20,PD 0.25 0.95,PD 0.25 1.15,PD 0.25 1.30,WH 0.30 0.95",
      "LT 0.15 1.00,WP 0.30 1.00,WP 0.45 1.10,PD 0.10 1.20,PD 0.40 0.95,PK 0.50 1.25,WP 0.60 0.85,WP 0.25 1.00,WH 0.35 0.95",
      "CH 0.55 1.15,WP 0.30 1.00,WP 0.20 1.10,WH 0.05 1.00,WT 0.30 1.00,WT 0.20 0.60,WP 0.20 0.75,WK 0.15 1.15,LH 0.65 0.85",
      "WP 0.55 1.15,WP 0.55 1.15,WD 0.15 1.20,WL 0.20 1.10,LH 0.90 0.75,WT 0.60 1.15,WT 0.50 0.70,WP 0.05 0.70,PH 0.75 0.85",
      "PD 0.10 0.95,PD 0.10 0.95,PD 0.10 0.95,PD 0.10 0.95,PD 0.20 1.15,WD 0.40 1.15,LH 0.10 0.70,CT 0.35 0.85,WH 0.15 0.85",
      "WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WT 0.20 0.95,WT 0.20 0.95",
      "WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WP 0.20 0.85,WT 0.20 0.95,WT 0.20 0.95",
      "LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35",
      "DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40",
      "PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30",
      "WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80",
      "WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90",
    ],
  },
  {
    angles: wall,
    rows: [
      "CL 0.75 0.90,WP 0.20 1.00,WP 0.90 1.20,PD 0.20 1.30,PD 0.40 1.20,PD 0.25 0.95,PD 0.25 1.15,PD 0.25 1.30,WH 0.30 0.95",
      "DH 0.40 1.05,WT 0.20 1.15,PH 0.25 0.95,WP 0.90 1.15,WP 0.80 1.05,WP 0.80 1.00,WP 0.95 1.10,PD 0.15 1.25,WT 0.25 1.30",
      "LT 0.15 0.85,WT 0.20 1.15,WT 0.40 1.30,WT 0.20 1.10,WK 0.10 1.15,WP 0.10 1.00,WP 0.20 1.00,WP 0.15 1.00,CH 0.65 1.10",
      "WH 0.55 0.95,WH 0.55 0.95,TH 0.90 0.90,TH 0.75 0.90,CH 0.85 0.80,WH 0.75 0.90,WH 0.50 1.00,WT 0.15 1.20,WC 0.25 1.10",
      "WL 0.50 1.00,WL 0.50 1.00,WL 0.50 1.00,WL 0.50 1.00,CH 0.60 1.05,CH 0.40 1.10,PL 0.95 0.95,WL 0.80 1.05,DH 0.80 0.90",
      "LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,CL 0.65 0.95,CL 0.65 0.95",
      "LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,LT 0.20 1.00,CL 0.65 0.95,CL 0.65 0.95",
      "LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35,LH 0.50 0.35",
      "DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40,DT 0.80 0.40",
      "PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30,PD 0.60 0.30",
      "WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80,WT 0.20 0.80",
      "WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90,WL 0.80 0.90",
    ],
  },
];

function clamp(value: number, low = 0, high = 1) {
  return Math.min(high, Math.max(low, value));
}

function mix(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function filmStop(stop: string) {
  const [pair = "", t, gain] = stop.split(" ");
  const a = colors[pair[0] as keyof typeof colors];
  const b = colors[pair[1] as keyof typeof colors];
  return a.map((channel, i) => mix(channel, b[i]!, Number(t)) * Number(gain));
}

// A 32×32 lookup per side and surface, shared by all animation frames.
function bakeTables() {
  const pixels = new Uint8Array(32 * 128 * 4);
  for (const [table, { angles, rows }] of films.entries()) {
    const stops = rows.map((row) => row.split(",").map(filmStop));
    for (let y = 0; y < 32; y++) {
      const angle = mix(angles[0]!, angles.at(-1)!, y / 31);
      let row = 0;
      while (
        row < angles.length - 2 &&
        (angles[0]! < angles[1]! ? angle > angles[row + 1]! : angle < angles[row + 1]!)
      )
        row++;
      const t = clamp((angle - angles[row]!) / (angles[row + 1]! - angles[row]!));
      const line = stops[row]!.map((stop, k) =>
        stop.map((v, c) => mix(v, stops[row + 1]![k]![c]!, t)),
      );
      for (let x = 0; x < 32; x++) {
        const column = clamp((0.2 + (0.8 * x) / 31 - 0.26) / 0.08, 0, 8);
        const k = Math.min(7, Math.floor(column));
        const start = ((table * 32 + y) * 32 + x) * 4;
        for (let c = 0; c < 3; c++) {
          pixels[start + c] = Math.round(
            clamp(mix(line[k]![c]!, line[k + 1]![c]!, column - k), 0, 255),
          );
        }
        pixels[start + 3] = 255;
      }
    }
  }
  return pixels;
}

const filmPixels = bakeTables();

const vertex = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uSA[${BLADES}]; // axis, sin and cos of twist
uniform vec4 uSB[${BLADES}]; // side, width, film side, pointer glow
uniform float uOffset[${BLADES}];
uniform vec4 uGeo; // radius, length, thickness, inner radius
uniform vec4 uLean; // cos and sin of tilt, cos and sin of yaw
uniform vec2 uRes;
uniform float uScale;
out vec2 vP;
flat out vec4 vA;
flat out vec4 vB;
flat out float vOffset;
void main() {
    int id = gl_VertexID / 6;
    int c = gl_VertexID - id * 6;
    int corner = c < 3 ? c : (c == 3 ? 2 : (c == 4 ? 1 : 3));
    vA = uSA[id];
    vB = uSB[id];
    vOffset = uOffset[id];
    vec2 u = vA.xy;
    vec2 nO = vB.x * vec2(u.y, -u.x);
    float pad = 4.0 / uScale + 24.0;
    float r0 = uGeo.w + vOffset;
    float s = (corner >> 1) == 0 ? r0 - pad : r0 + uGeo.y + pad;
    float k = ((corner & 1) == 0 ? -1.0 : 1.0) * (vB.y + pad);
    vP = s * u + k * nO;
    vec2 rel = vP * uScale;
    float x = rel.x * uLean.z - rel.y * uLean.y * uLean.w;
    float y = rel.y * uLean.x;
    float w = max(1.0 + (rel.y * uLean.y * uLean.z + rel.x * uLean.w) / (3.0 * uRes.y), 0.05);
    vec2 scr = vec2(x, y) + vec2(0.5, -0.2) * uRes * w;
    gl_Position = vec4(scr / uRes * 2.0 - w, 0.0, w);
}`;

const fragment = `#version 300 es
precision highp float;
precision highp int;
in vec2 vP;
flat in vec4 vA;
flat in vec4 vB;
flat in float vOffset;
uniform vec4 uGeo;     // R, L (inner end to tip), T, inner radius
uniform sampler2D uTab;
uniform float uPhase;
uniform float uShift;
uniform vec3 uLight;
const vec3 uHot = vec3(246,221,168)/255.0;
const vec3 uPink = vec3(181,31,102)/255.0;
const vec3 uWarm = vec3(217,112,62)/255.0;
const vec4 uRing = vec4(0.65, 0.07, 0.65, 0.36);
const vec4 uRing2 = vec4(-0.3, 0.4, 0.28, 0.0);
out vec4 outColor;

const float PI = 3.14159265;

// Film table lookup: row0 picks the table, c the facing (0…1 across its
// stations), sl the length (0…1 across 0.2…1.0).
vec3 film(float row0, float c, float sl) {
    float u = (0.5 + clamp(sl, 0.0, 1.0) * 31.0) / 32.0;
    float v = (row0 + 0.5 + clamp(c, 0.0, 1.0) * 31.0) / 128.0;
    return textureLod(uTab, vec2(u, v), 0.0).rgb;
}

// Left table at row0, right at row0 + 32; both only near edge-on (top/bottom).
vec3 film2(float row0, float c, float sl, float side) {
    if (side <= 0.001) return film(row0, c, sl);
    if (side >= 0.999) return film(row0 + 32.0, c, sl);
    return mix(film(row0, c, sl), film(row0 + 32.0, c, sl), side);
}

// Exact signed distance to an ellipse (Quilez), with a circle fallback where
// the two radii meet and the closed form loses precision.
float sdEllipse(vec2 p, vec2 ab) {
    p = abs(p);
    if (abs(ab.x - ab.y) < 1e-3 * ab.y) return length(p) - ab.x;
    if (p.x > p.y) { p = p.yx; ab = ab.yx; }
    float l = ab.y * ab.y - ab.x * ab.x;
    float m = ab.x * p.x / l;
    float m2 = m * m;
    float n = ab.y * p.y / l;
    float n2 = n * n;
    float c = (m2 + n2 - 1.0) / 3.0;
    float c3 = c * c * c;
    float q = c3 + m2 * n2 * 2.0;
    float d = c3 + m2 * n2;
    float g = m + m * n2;
    float co;
    if (d < 0.0) {
        float h = acos(clamp(q / c3, -1.0, 1.0)) / 3.0;
        float s = cos(h);
        float t = sin(h) * sqrt(3.0);
        float rx = sqrt(max(-c * (s + t + 2.0) + m2, 0.0));
        float ry = sqrt(max(-c * (s - t + 2.0) + m2, 0.0));
        co = (ry + sign(l) * rx + abs(g) / max(rx * ry, 1e-12) - m) / 2.0;
    } else {
        float h = 2.0 * m * n * sqrt(d);
        float s = sign(q + h) * pow(abs(q + h), 1.0 / 3.0);
        float u = sign(q - h) * pow(abs(q - h), 1.0 / 3.0);
        float rx = -s - u - c * 4.0 + 2.0 * m2;
        float ry = (s - u) * sqrt(3.0);
        float rm = sqrt(rx * rx + ry * ry);
        co = (ry / sqrt(max(rm - rx, 1e-12)) + 2.0 * g / max(rm, 1e-12) - m) / 2.0;
    }
    co = clamp(co, 0.0, 1.0);
    vec2 r = ab * vec2(co, sqrt(1.0 - co * co));
    return length(r - p) * sign(p.y - r.y);
}

void main() {
    vec2 u = vA.xy;
    float st = vA.z;
    float ct = vA.w;
    vec2 nO = vB.x * vec2(u.y, -u.x);
    float s = dot(vP, u);
    float k = dot(vP, nO);
    // Stage units per buffer pixel (exact under Scale, Placement and Tilt).
    float px = max(sqrt(length(dFdx(vP)) * length(dFdy(vP))), 1e-4);

    float R = uGeo.x;
    float L = uGeo.y;
    float B = 0.5 * uGeo.z;
    // Fillet: never thinner than ~0.8 px, or the bevel lines alias.
    float rho = clamp(max(3.5, 0.8 * px), 1e-3, min(B, R) - 1e-3);
    // A stadium from the inner circle out: both ends rounded with radius R.
    float r0 = uGeo.w + vOffset;
    float dsg = s - (r0 + 0.5 * L);
    float capS = dsg < 0.0 ? -1.0 : 1.0;
    float dc = abs(dsg) - (0.5 * L - R);
    // The plate is a sharp slab shrunk by rho, rounded by a ball of rho.
    float Rp = R - rho;
    float Bp = B - rho;
    float dcc = min(dc, Rp);
    float Ap = dc > 0.0 ? sqrt(max(Rp * Rp - dcc * dcc, 0.0)) : Rp;

    // Silhouette: distance to the projected shrunk slab, minus rho. Projected,
    // the rounded end is an ellipse (Rp along the slab, Rp·sinτ across)
    // widened by the thickness, so measure against that ellipse.
    // A sub-pixel floor keeps the edge-on ellipse from degenerating; the
    // thickness segment gives the same amount back, so widths stay exact.
    float eps = min(0.25 * px, 0.5 * Bp * ct + 1e-4);
    float ea = Rp * st + eps;
    float xk = max(abs(k) - (Bp * ct - eps), 0.0);
    float dcore = xk - ea;
    // Within a hair of where an end starts, the straight-side distance is the
    // same to a fraction of a pixel, and the ellipse's closed form is not
    // numerically safe on its axis.
    if (dc > 0.5 * px) {
        vec2 ep = vec2(xk, dc);
        vec2 er = vec2(ea, Rp);
        float k0 = length(ep / er);
        float k1 = max(length(ep / (er * er)), 1e-6);
        dcore = k0 * (k0 - 1.0) / k1;
        // The quick estimate is good to a fraction of a pixel unless the
        // ellipse is thin; refine only where it decides an edge pixel.
        if (abs(dcore - rho) < 4.0 * px + 0.3 * abs(dcore) || ea < 6.0 * px) dcore = sdEllipse(ep, er);
    }
    float dist = dcore - rho;
    float cov = clamp(0.5 - dist / px, 0.0, 1.0);
    // A NaN from a degenerate input reads as "not covered", never as a block.
    if (!(cov >= 0.0 && cov <= 1.0)) cov = 0.0;
    if (cov <= 0.0) {
        // Just outside: a soft contact shadow on whatever lies behind (the
        // slabs drawn before this one), like the still's dark overlaps.
        float sh = 0.45 * pow(1.0 - clamp(dist / 24.0, 0.0, 1.0), 2.0);
        if (!(sh > 0.004)) discard;
        outColor = vec4(0.0, 0.0, 0.0, sh);
        return;
    }

    // Section frame: p (outward, picture plane), w (width), n (thickness).
    vec3 p3 = vec3(nO, 0.0);
    vec3 u3 = vec3(u, 0.0);
    vec3 w3 = st * p3 + vec3(0.0, 0.0, ct);
    vec3 n3 = ct * p3 - vec3(0.0, 0.0, st);
    float dcp = max(dc, 0.0);
    vec3 Wn = normalize(Ap * w3 + capS * dcp * u3 + 1e-4 * w3);
    vec3 Wi = normalize(-Ap * w3 + capS * dcp * u3 - 1e-4 * w3);
    float tau = atan(st, ct);

    float kF0 = -Ap * st - B * ct;
    float kF1 = Ap * st - B * ct;
    float kW0 = (Ap + rho) * st - Bp * ct;
    float kW1 = (Ap + rho) * st + Bp * ct;

    // Feature coordinates shared by both films.
    // Share of the length, scaled to the still's own: the inner end sits where
    // the fan left the bottom of its frame (0.2), the tip at 1.
    float sAl = clamp(0.2 + 0.8 * (s - r0) / L, 0.0, 1.0);
    float phase = uPhase * 2.0 * PI;

    float side = vB.z;   // 0 left of centre, 1 right (the still's light is not symmetric)
    // the film drifts up and down the slabs as the light circles
    float sF = sAl + 0.025 * sin(phase - sAl * 3.0);
    float sl = (sF - 0.2) / 0.8;

    // Which part of the section this pixel sees: 0 inner fillet, 1 face,
    // 2 face-to-wall fillet, 3 wall, 4 outer fillet. Only the films a part
    // shows are computed.
    int part = k < kF0 ? 0 : (k <= kF1 ? 1 : (k < kW0 ? 2 : (k <= kW1 ? 3 : 4)));
    float capIn = smoothstep(0.0, 0.6, dcp / R);
    vec3 face = vec3(0.0);
    vec3 wall = vec3(0.0);
    float cf = st;
    float lf = clamp((k - kF0) / max(kF1 - kF0, 1e-3), 0.0, 1.0);

    if (part <= 2) {
        // ---- face film ----
        float ci = (cf + uShift - 0.1998) / (0.7713 - 0.1998);
        face = film2(0.0, ci, sl, side);
        // near edge-on faces are bright on their inner half, dark toward the wall
        if (cf < 0.42) face *= mix(1.0, clamp(exp(1.6 * (0.5 - lf)), 0.45, 1.35), 1.0 - smoothstep(0.25, 0.42, cf));
        // thicker-film ring: a pastel rainbow on the near edge-on faces
        if (cf < uRing2.z + 0.06) {
            float rr = (sF - uRing.x - 0.02 * sin(phase)) / uRing.y;
            float g = exp(-rr * rr) * uRing.z * (1.0 - smoothstep(uRing2.z - 0.06, uRing2.z + 0.06, cf));
            vec3 rb = 0.5 + 0.5 * cos(2.0 * PI * (uRing.w + uRing2.x * rr + vec3(0.0, 1.0 / 3.0, 2.0 / 3.0)));
            rb = uRing2.y + (1.0 - uRing2.y) * 0.9 * rb;
            face = mix(face, rb, clamp(g, 0.0, 1.0));
        }
        // the dark slabs glow maroon on their inner side toward the tip
        if (abs(cf - 0.37) < 0.24) {
            float tint = (cf - 0.37) / 0.08;
            float dk = exp(-tint * tint) * pow(1.0 - lf, 5.0) * smoothstep(0.55, 0.8, sF);
            face = mix(face, uWarm * vec3(0.48, 0.03, 0.05), clamp(dk * 1.2, 0.0, 1.0));
        }
        // the roots darken toward the inner circle
        face *= mix(0.35, 1.0, smoothstep(0.0, 0.2, (s - r0) / L));
    }
    if (part >= 2 || capIn > 0.0) {
        // ---- wall film ----
        float wi = 1.0 - Wn.z - uShift;
        wall = film2(64.0, wi, sl, side);
    }

    vec3 N;
    vec3 col;
    float bev = 0.0;
    if (part == 0) {
        // inner fillet: the face rolls over to the hidden far wall and darkens
        float phi = max(tau - acos(clamp((-(Ap * st + Bp * ct) - k) / rho, -1.0, 1.0)), 0.0);
        N = cos(phi) * (-n3) + sin(phi) * Wi;
        float a = tau > 1e-3 ? phi / tau : 1.0;
        // over the rounded ends this fillet turns and catches the light like the rim
        col = mix(face * (1.0 - 0.55 * a), wall, a * capIn);
        bev = 0.35 * sin(PI * clamp(0.3 + 0.7 * a, 0.0, 1.0));
    } else if (part == 1) {
        N = -n3;
        col = face;
    } else if (part == 2) {
        // front fillet, face to wall: a cream line on the near-edge-on slabs,
        // a dark seam on the ones turned toward the viewer
        float phi = clamp(acos(clamp((Ap * st - Bp * ct - k) / rho, -1.0, 1.0)) - tau, 0.0, 0.5 * PI);
        N = cos(phi) * (-n3) + sin(phi) * Wn;
        float a = phi / (0.5 * PI);
        float m = sin(PI * a);
        float capT = smoothstep(0.2, 0.7, dcp / R);
        col = mix(face, wall, smoothstep(0.25, 0.75, a)) * (1.0 - 0.6 * m * m * smoothstep(0.25, 0.5, st) * (1.0 - capT));
        bev = m * mix(1.0 - smoothstep(0.2, 0.45, st), 0.6, capT);
    } else if (part == 3) {
        N = Wn;
        col = wall;
    } else {
        // outer fillet: the wall rolls over to the back face through magenta
        float phi = clamp(asin(clamp((k - (Ap * st + Bp * ct)) / rho, -1.0, 1.0)) - tau, 0.0, 0.5 * PI);
        N = cos(phi) * Wn + sin(phi) * n3;
        float a = phi / max(0.5 * PI - tau, 1e-3);
        float capT = smoothstep(0.3, 0.9, dcp / R);
        col = mix(wall, uPink, smoothstep(0.0, 0.5, a) * (1.0 - capT)) * (1.0 - 0.8 * (1.0 - capT) * smoothstep(0.45, 1.0, a));
        bev = 0.6 * sin(PI * clamp(a * 1.6, 0.0, 1.0)) * (1.0 - smoothstep(0.2, 0.45, st));
    }

    // ---- light ----
    float shin = 60.0;
    vec3 H = normalize(uLight + vec3(0.0, 0.0, 1.0));
    // Bevel lines glint where they face the light, so the glints travel round
    // the ring as it turns and follow the pointer.
    float glint = pow(max(dot(N, H), 0.0), 6.0);
    col += uHot * 0.7 * pow(max(bev, 0.0), 1.0 + shin * 0.05) * (0.35 + 0.75 * glint);
    col += uHot * 0.7 * 0.04 * pow(max(dot(N, H), 0.0), shin);
    // The slabs under the pointer catch the light: their bevels flare and the
    // glass lifts a little.
    col += uHot * 0.7 * vB.w * 0.8 * max(bev, 0.0) * (0.5 + 0.5 * glint);
    col *= 1.0 + 0.15 * vB.w;

    col = clamp(col, 0.0, 1.0);
    if (any(isnan(col))) col = vec3(0.0);
    outColor = vec4(col * cov, cov);
}`;

interface Spring {
  x: number;
  v: number;
}

function stepSpring(sp: Spring, target: number, dt: number, t: number) {
  const w = 5.8 / Math.max(t, 1e-3);
  // 4 ms substeps keep it stable at any frame rate.
  let left = dt;
  while (left > 1e-6) {
    const h = Math.min(left, 0.004);
    const a = w * w * (target - sp.x) - 2 * w * sp.v;
    sp.v += a * h;
    sp.x += sp.v * h;
    left -= h;
  }
  if (Math.abs(target - sp.x) < 1e-4 && Math.abs(sp.v) < 1e-3) {
    sp.x = target;
    sp.v = 0;
  }
}

function smooth(value: number) {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
}

function wrapDegrees(angle: number) {
  return ((angle + 540) % 360) - 180;
}

function prepare(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  const texture = gl.createTexture();
  if (!texture) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 32, 128, 0, gl.RGBA, gl.UNSIGNED_BYTE, filmPixels);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  gl.uniform4f(uniform("uGeo"), RADIUS, LENGTH, THICKNESS, INNER);
  const axes = uniform("uSA[0]");
  const faces = uniform("uSB[0]");
  const offsets = uniform("uOffset[0]");
  const res = uniform("uRes");
  const scale = uniform("uScale");
  const lean = uniform("uLean");
  const light = uniform("uLight");
  const shift = uniform("uShift");
  const phase = uniform("uPhase");

  const blades = Array.from({ length: BLADES }, (_, i) => ({ i, angle: 0, front: 0, glow: 0 }));
  const basis = new Float32Array(BLADES * 4);
  const surface = new Float32Array(BLADES * 4);
  const breath = new Float32Array(BLADES);
  const x = { x: 0, v: 0 },
    y = { x: 0, v: 0 },
    over = { x: 0, v: 0 },
    down = { x: 0, v: 0 };
  const u = { x: 0.5, v: 0 },
    v = { x: 0.5, v: 0 };

  return {
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
    },
    draw(
      time: number,
      dt: number,
      pointer: { u: number; v: number; over: boolean; down: boolean },
    ) {
      const width = gl.drawingBufferWidth;
      const height = gl.drawingBufferHeight;
      // Originkit's 194% scale and +70% vertical placement put the hub just below the screen.
      const unit = ((height / 800) * 1.94 * 352) / (INNER + LENGTH);
      if (pointer.over) {
        if (over.x < 0.02) {
          u.x = pointer.u;
          v.x = pointer.v;
          u.v = v.v = 0;
        }
        stepSpring(u, pointer.u, dt, 0.22);
        stepSpring(v, pointer.v, dt, 0.22);
      }
      stepSpring(x, pointer.over ? pointer.u * 2 - 1 : 0, dt, 0.14);
      stepSpring(y, pointer.over ? pointer.v * 2 - 1 : 0, dt, 0.14);
      stepSpring(over, pointer.over ? 1 : 0, dt, 0.12);
      stepSpring(down, pointer.down ? 1 : 0, dt, 0.12);
      const tilt = -5 * y.x * DEG;
      const yaw = 6 * x.x * DEG;
      const rx = (u.x - 0.5) * width;
      const ry = ((1.2 - v.x) * height) / Math.cos(tilt);
      const pointerAngle = Math.atan2(rx, ry) / DEG;
      const distance = Math.hypot(rx, ry) / unit;
      const intensity = over.x * 2;
      const bloom =
        intensity *
        smooth(distance / (INNER + 0.25 * LENGTH)) *
        (1 - smooth((distance - INNER - LENGTH) / (0.8 * LENGTH)));
      const rotation = ((time * 30) % 360) + 4 * x.x * intensity;
      for (const blade of blades) {
        const angle = wrapDegrees((blade.i - (BLADES - 1) / 2) * STEP + rotation);
        const delta = wrapDegrees(angle - pointerAngle) / (1.6 * STEP);
        const weight = Math.exp(-delta * delta);
        blade.glow = bloom * weight;
        blade.angle = wrapDegrees(angle + 1.2 * STEP * Math.min(bloom, 1.5) * delta * weight);
        blade.front = Math.cos(blade.angle * DEG);
      }
      // The facets turn edge-on at the top. Paint overlapping blades back to front.
      blades.sort((a, b) => a.front - b.front);
      for (const [index, blade] of blades.entries()) {
        const angle = Math.abs(blade.angle);
        const sin = Math.sin(blade.angle * DEG);
        const wave = 0.5 - 0.5 * Math.cos((2 * Math.PI * (time - blade.i * 0.08)) / 6);
        const folded = Math.min(angle, 180 - angle);
        const bend = folded - Math.max(0, folded - 75) ** 2 / 30;
        const twist =
          clamp(
            90 * (1 - Math.exp(-bend / 90)) -
              3 * wave +
              (30 * blade.glow + 24 * down.x) * smooth(Math.abs(sin) / 0.22),
            0,
            89,
          ) * DEG;
        const i = index * 4;
        basis[i] = sin;
        basis[i + 1] = blade.front;
        basis[i + 2] = Math.sin(twist);
        basis[i + 3] = Math.cos(twist);
        surface[i] = sin >= 0 ? 1 : -1;
        surface[i + 1] = RADIUS * Math.sin(twist) + (THICKNESS / 2) * Math.cos(twist);
        surface[i + 2] = smooth(sin / 0.1 + 0.5);
        surface[i + 3] = Math.min(blade.glow, 1.5) + 0.5 * down.x;
        breath[index] = (0.048 * wave + 0.06 * blade.glow + 0.07 * down.x) * LENGTH;
      }
      const cycle = (time / 6) % 1;
      const lx = -0.45 * Math.cos(cycle * 2 * Math.PI) + x.x * 0.5 * intensity;
      const ly = 0.75 + 0.1 * Math.sin(cycle * 2 * Math.PI) - y.x * 0.3 * intensity;
      const len = Math.hypot(lx, ly, 0.6);
      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(res, width, height);
      gl.uniform1f(scale, unit);
      gl.uniform4f(lean, Math.cos(tilt), Math.sin(tilt), Math.cos(yaw), Math.sin(yaw));
      gl.uniform3f(light, lx / len, ly / len, 0.6 / len);
      gl.uniform1f(shift, 0.03 * x.x * intensity);
      gl.uniform1f(phase, cycle);
      gl.uniform4fv(axes, basis);
      gl.uniform4fv(faces, surface);
      gl.uniform1fv(offsets, breath);
      gl.drawArrays(gl.TRIANGLES, 0, BLADES * 6);
    },
  };
}

export function animateCorollaGleam(canvas: HTMLCanvasElement) {
  const view = canvas.ownerDocument.defaultView;
  if (!view) return;
  const pointer = { u: 0.5, v: 0.5, over: false, down: false };
  const move = (event: PointerEvent) => {
    pointer.u = clamp(event.offsetX / Math.max(1, canvas.clientWidth));
    pointer.v = clamp(event.offsetY / Math.max(1, canvas.clientHeight));
    pointer.over = true;
    pointer.down = (event.buttons & 1) !== 0;
  };
  const leave = () => {
    pointer.over = false;
    pointer.down = false;
  };
  const up = (event: PointerEvent) => {
    pointer.down = false;
    if (event.pointerType === "touch") leave();
  };
  let visible = false;
  let frame = 0;
  let last = 0;
  let time = 0;
  let resize = true;
  let scene: ReturnType<typeof prepare>;
  let gl: WebGL2RenderingContext | null = null;
  const draw = (now: number) => {
    if (!scene) {
      gl = canvas.getContext("webgl2", {
        antialias: false,
        depth: false,
        powerPreference: "low-power",
      });
      if (!gl) return;
      scene = prepare(gl);
      if (!scene) return;
    }
    frame = view.requestAnimationFrame(draw);
    if (last && now - last < 1000 / 60 - 1) return;
    if (resize) {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const scale = Math.min(view.devicePixelRatio, 1.5, Math.sqrt(1_500_000 / Math.max(1, w * h)));
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      resize = false;
    }
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    time += dt;
    scene.draw(time, dt, pointer);
  };
  const pause = () => {
    view.cancelAnimationFrame(frame);
    last = 0;
    leave();
  };
  const sync = () => {
    pause();
    const activity = getDocumentActivity(view);
    if (visible && activity.visible && activity.focused && !gl?.isContextLost()) {
      frame = view.requestAnimationFrame(draw);
    }
  };
  const lost = (event: Event) => {
    event.preventDefault();
    pause();
    scene = undefined;
  };
  const observer = new IntersectionObserver((entries) => {
    visible = !!entries.at(-1)?.isIntersecting;
    sync();
  });
  observer.observe(canvas);
  const stopResize = observeResize(canvas, () => {
    resize = true;
  });
  const unsubscribe = subscribeDocumentActivity(sync, view);
  const events = new AbortController();
  const options = { signal: events.signal };
  canvas.addEventListener("webglcontextlost", lost, options);
  canvas.addEventListener("webglcontextrestored", sync, options);
  canvas.addEventListener("pointermove", move, options);
  canvas.addEventListener("pointerenter", move, options);
  canvas.addEventListener("pointerdown", move, options);
  canvas.addEventListener("pointerleave", leave, options);
  canvas.addEventListener("pointerup", up, options);
  canvas.addEventListener("pointercancel", leave, options);
  return () => {
    pause();
    observer.takeRecords();
    observer.disconnect();
    stopResize();
    unsubscribe();
    events.abort();
    scene?.dispose();
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  };
}
