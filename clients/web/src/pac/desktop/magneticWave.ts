// Two scene seconds at half speed span four seconds of music at up to four hits/s.
const musicSlots = 16;
const pointerSlots = 8;
const maxRipples = musicSlots + pointerSlots;

// Sample a sheet of particles in inverse depth so the distant crests stay
// dense without spending most of the vertex budget beyond the horizon.
const waveVertex = `#version 300 es
precision highp float;
uniform vec4 grid; // columns, rows, aspect ratio, point size
uniform vec3 cursor;
uniform float seconds;
uniform float musicPeak;
uniform float musicCenterX;
uniform float rebound;
uniform int tapCount;
uniform int musicCount;
// xy = pointer position or (music lift, 0), z = radius, w = foam intensity.
uniform vec4 taps[${maxRipples}];
out float light;
out float defocus;

vec3 grain(vec2 id) {
  vec3 p = fract(id.xyx * vec3(.1031, .1030, .0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.xxy + p.yzz) * p.zyx);
}

void main() {
  vec2 cell = vec2(gl_VertexID % int(grid.x), gl_VertexID / int(grid.x));
  vec3 seed = grain(cell);
  vec2 uv = (cell + .5 + (seed.xy - .5) * .27) / grid.xy;
  float invZ = .065 + 1.13 * uv.y * (.51 + .49 * uv.y);
  float z = 1. / invZ;
  float u = (uv.x - .5) * (1. + .19*invZ);
  float x = u * grid.z * z;
  float t = -seconds; // Positive playback moves the swells toward the viewer.

  // Long oblique swells crossed by shorter, steeper capillary waves.
  float wind = sin(1.7*x + 1.4*z - .33*t) + .45*sin(-3.6*x + 3.1*z + .41*t);
  float a = 1.26*x + 4.6*z - .78*t + .89*wind;
  float b = -1.91*x + 7.8*z - 1.03*t + .42*sin(a) - .74*wind;
  float c = 5.2*x + 14.3*z - 1.34*t + .85*sin(b);
  float d = 12.7*x - 23.4*z + 1.81*t + .84*sin(c);
  float small = sin(24.*x + 42.*z - 2.3*t + sin(d));
  float swell = .53*sin(a) + .39*sin(b) + .21*sin(c) + .096*sin(d);
  float wave = swell + .14*swell*swell + .052*small;

  // Project the pointer onto the same plane. Circular ripples then
  // foreshorten naturally, even when the desktop is very wide.
  float depth = 1. / max(.11, cursor.y - .07);
  vec2 center = vec2((cursor.x - .5)*grid.z, 1.) * depth;
  float r = length(vec2(x,z) - center);
  float pulse = sin(21.*r + 3.4*t);
  float ring = .32*cursor.z * exp(-1.95*r*r) * smoothstep(0., .14, r);
  float y = .07 + invZ - (.037*invZ + .005)*wave - .101*invZ*ring*pulse;
  // The fixed crest and its outgoing rings share one water-plane origin.
  // Fade the rings in at its foot so their troughs cannot flatten the peak.
  float axis = musicCenterX - .5;
  vec2 centerDelta = vec2(x,z) * .59 - vec2(axis*grid.z, 1.);
  float distanceToPeak = length(centerDelta);
  float skirt = smoothstep(.12, .245, distanceToPeak);
  float foam = 0.;
  float lift = 0.;
  for (int i = 0; i < tapCount; ++i) {
    vec4 tap = taps[i];
    bool musical = i < musicCount;
    float radius = musical ? distanceToPeak :
        length(vec2(x,z) * max(.28, tap.y - .07) - vec2((tap.x - .5)*grid.z, 1.));
    float offset = radius - tap.z;
    if (abs(offset) > .27) continue;
    float ripple = exp(-105.*offset*offset) * cos(41.*offset);
    if (musical) ripple *= skirt;
    lift += (musical ? tap.x : tap.w) * ripple;
    foam += .72 * tap.w * max(0.,ripple);
  }
  // Keep overlapping crests from throwing the particles out of the water.
  y -= .036 * invZ * lift * inversesqrt(1. + .12*lift*lift);
  float drift = (.036*cos(a) - .021*cos(b) + .004*cos(d)) * invZ;

  // Keep the crest anchored while the particles around it move.
  if (musicPeak > 0. && distanceToPeak < .59) {
    float shape = 30. * dot(centerDelta,centerDelta);
    float core = exp(-shape);
    // The center caves in briefly after the upstroke. Two crossing waves
    // break up the flanks without moving the origin of the crest.
    float hollow = rebound * exp(-5.4 * shape);
    float folds = sin(39.*centerDelta.x + 3.6*seconds + .6*wind)
                * sin(33.*centerDelta.y - 2.6*seconds + .25*small);
    float relief = folds * smoothstep(.0, .18, shape);
    float profile = core * (1. - shape - .89*hollow + .18*relief);
    float vibration = .95 + .05 * sin(9. * seconds);
    float height = musicPeak * vibration;
    // Stop lateral drift even on soft notes, without flattening the surrounding swells.
    float anchor = smoothstep(0., .12, musicPeak);
    drift *= 1. - (1. - smoothstep(.12, 2.4, shape)) * anchor;
    y += (.037*invZ + .005) * wave * core * anchor * .8;
    y -= .395 * invZ * height * profile;
    foam += height * core * (1.52 + .42*relief + .18*small) * (1. - .55*hollow);
  }
  gl_Position = vec4(2.*(u + drift/max(.75,grid.z)), 1. - 2.*y, 0., 1.);

  // A larger footprint softens distant particles. Conserve their energy
  // before fading the far field into the background, including bright peaks.
  defocus = 1. - smoothstep(.165, .485, invZ);
  float diameter = 1. + 6.2*defocus;
  gl_PointSize = grid.w * (.82 + .22*seed.z + .12*invZ) * diameter;

  float reflection = exp(-16.*(u-axis)*(u-axis)) * (1. - smoothstep(.44,.66,invZ));
  float crest = smoothstep(.41,1.25,swell + .23*small);
  float glint = reflection * (.028 + 1.65*crest) + ring * max(0.,pulse)*.9;
  float body = .04 + .104*smoothstep(.33,.86,invZ) + .057*crest;
  light = (body + glint + foam) * (.32 + seed.z*1.15)
        * smoothstep(.112,.41,invZ) / (diameter*diameter);
  // Skip wide, faded points whose peak alpha rounds to zero in RGBA8.
  if (2.2*light < .5/255.) gl_Position.x = 2.;
}`;

const waveFragment = `#version 300 es
precision highp float;
in float light;
in float defocus;
uniform float night;
out vec4 pixel;
void main() {
  vec2 p = gl_PointCoord - .5;
  float radius2 = dot(p,p);
  float opacity = mix(max(0.,1. - 3.85*radius2), 2.2*exp(-17.*radius2), defocus) * light;
  vec3 silver = mix(vec3(.65,.65,.79), vec3(1.), smoothstep(.13,.74,light));
  pixel = vec4(mix(vec3(.095,.108,.16), silver, night), min(1.,opacity));
}`;

// Follow the audio clock independently of the wallpaper playback speed.
// Track the attack quickly, then let the crest catch up without snapping.
export function createWaveEnvelope() {
  let previous: number | undefined;
  let energy = 0;
  let height = 0;
  return (now: number, bass: number, treble: number) => {
    const elapsed = previous === undefined ? 1000 / 60 : Math.max(0, now - previous);
    previous = now;
    const target = Math.max(0, Math.min(1, (bass + 0.52 * treble - 0.035) * 1.16));
    // Integrate the two linked low-pass filters over one frame. The second
    // stage carries velocity across a change of direction at any frame rate.
    const response = target > energy ? 30 : 185;
    const inertia = 68;
    const a = Math.exp(-elapsed / response);
    const b = Math.exp(-elapsed / inertia);
    const offset = energy - target;
    energy = target + offset * a;
    height = target + (height - target) * b + (offset * response * (a - b)) / (response - inertia);
    if (height < 0.001 && energy < 0.001) height = 0;
    return height;
  };
}

// Measure an attack against the level immediately before it. Keep sampling
// its first 65 ms so a frame on the leading edge won't understate the hit.
type WaveHit = { time: number; floor: number; strength: number };

function detectAttack(gain: number) {
  let baseline = 0;
  let peak = 0;
  let onset: WaveHit | undefined;
  return (now: number, level: number, elapsed: number) => {
    const floor = baseline;
    const rise = level - floor;
    baseline += rise * (1 - Math.exp(-elapsed / (rise > 0 ? 180 : 70)));
    let hit: WaveHit | undefined;
    if (peak > 0) {
      peak = Math.max(peak, level);
      if (level <= peak - 0.045) peak = 0;
    }
    if (!peak && level >= 0.13 && rise >= 0.046) {
      peak = baseline = level;
      onset = { time: now, floor, strength: 0 };
      hit = onset;
    }
    if (onset && now - onset.time <= 65) {
      const drive = Math.max(0, level - 0.54 * onset.floor);
      onset.strength = Math.max(onset.strength, gain * (0.055 + 0.945 * drive ** 1.8));
    }
    return hit;
  };
}

export function createWaveBeatDetector() {
  const low = detectAttack(1);
  const high = detectAttack(0.45);
  let previousTime = 0;
  let lastKick = -Infinity;
  let lastBeat = -Infinity;
  return (now: number, bass: number, treble: number) => {
    // Use wall time for the beat even when the wallpaper plays at half speed.
    const elapsed = Math.max(0, now - previousTime);
    previousTime = now;
    const kick = low(now, bass, elapsed);
    const accent = high(now, treble, elapsed);
    // Let the kick set the rhythm. A cymbal between kicks must not swallow
    // the next downbeat. Fall back to lighter accents in bass-free passages.
    if (kick) {
      if (now - lastKick < 250) return;
      lastKick = lastBeat = now;
      return kick;
    }
    if (!accent || now - lastKick < 850 || now - lastBeat < 500) return;
    lastBeat = now;
    return accent;
  };
}

// Compare each new hit with recent accents. The detector already debounces
// drum hits, so consecutive accents can launch overlapping rings.
export function createWaveRippleGate() {
  let lastRing = -Infinity;
  let lastHit = -Infinity;
  let recentPeak = 0;
  return (hit: WaveHit) => {
    if (hit.time < lastHit) return false;
    const elapsed = hit.time - lastHit;
    lastHit = hit.time;
    recentPeak = Math.max(hit.strength, recentPeak * Math.exp(-elapsed / 3600));
    if (hit.time === lastRing || hit.strength < Math.max(0.21, 0.48 * recentPeak)) return false;
    lastRing = hit.time;
    return true;
  };
}

export function createMagneticWave(canvas: HTMLCanvasElement, centerX = 0.5) {
  const output = canvas.getContext("2d");
  const buffer = document.createElement("canvas");
  const gl = buffer.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  const dispose = () => gl?.getExtension("WEBGL_lose_context")?.loseContext();
  const unavailable = { frameInterval: 1000 / 20, draw: () => false, dispose };
  if (!gl || !output) return unavailable;
  const program = gl.createProgram();
  if (!program) return unavailable;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, waveVertex],
    [gl.FRAGMENT_SHADER, waveFragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return unavailable;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return unavailable;
  gl.useProgram(program);
  const location = (name: string) => gl.getUniformLocation(program, name);
  const grid = location("grid");
  const cursor = location("cursor");
  const seconds = location("seconds");
  const taps = location("taps[0]");
  const tapCount = location("tapCount");
  const musicCount = location("musicCount");
  const beats = new Array<{ hit: WaveHit; rippleStart?: number }>(musicSlots);
  const allowRipple = createWaveRippleGate();
  const impacts = new Array<{ x: number; y: number; start: number }>(pointerSlots);
  const active = new Float32Array(maxRipples * 4);
  const detectBeat = createWaveBeatDetector();
  let beatIndex = 0;
  const musicPeak = location("musicPeak");
  const musicCenterX = location("musicCenterX");
  gl.uniform1f(musicCenterX, centerX);
  const rebound = location("rebound");
  const follow = createWaveEnvelope();
  let tapIndex = 0;
  let moving = false;
  function smooth(t: number) {
    const u = Math.min(1, Math.max(0, t));
    return u * u * (3 - 2 * u);
  }
  // Compute the rise and decay once per ripple, not per particle.
  const prepareRipples = (time: number, now: number) => {
    let count = 0;
    let dip = 0;
    for (const beat of beats) {
      if (!beat) continue;
      // Keep the rebound in time with the music even at half playback speed.
      const ms = now - beat.hit.time;
      if (ms < 510) {
        const release = smooth((ms - 105) / 175) * smooth((510 - ms) / 230);
        dip += (1 - dip) * Math.sqrt(beat.hit.strength) * release;
      }
      // The onset can still grow during its first few frames. Once admitted,
      // a ring keeps its own lifetime even when the next beat arrives.
      if (ms <= 65 && allowRipple(beat.hit)) beat.rippleStart = time;
      if (beat.rippleStart === undefined) continue;
      const age = time - beat.rippleStart;
      const strength = beat.hit.strength ** 1.6;
      const lifetime = 0.65 + 1.35 * strength;
      if (age < 0 || age >= lifetime) continue;
      const offset = count++ * 4;
      // A small ring still lifts the surface into a crest and trough.
      // Keep its highlights faint and let it subside closer to the center.
      const fade = smooth(age / 0.165) * smooth((lifetime - age) / (lifetime - 0.17));
      active[offset] = (0.58 + 0.58 * strength) * fade;
      active[offset + 1] = 0;
      active[offset + 2] = 0.18 + 0.4 * age;
      active[offset + 3] = (0.14 + 0.86 * strength) * fade;
    }
    gl.uniform1f(rebound, dip);
    gl.uniform1i(musicCount, count);
    for (const tap of impacts) {
      if (!tap) continue;
      const age = time - tap.start;
      if (age < 0 || age >= 2) continue;
      const amplitude = smooth(age / 0.08) * smooth((2 - age) / 1.9);
      const offset = count++ * 4;
      active[offset] = tap.x;
      active[offset + 1] = tap.y;
      active[offset + 2] = 0.31 * age;
      active[offset + 3] = amplitude;
    }
    return count;
  };
  const nightLevel = location("night");
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  return {
    get frameInterval() {
      const fps = software ? 30 : 60;
      return 1000 / (moving ? fps : fps / 2);
    },
    setCenterX(next: number) {
      gl.uniform1f(musicCenterX, next);
    },
    ripple(x: number, y: number, time: number) {
      moving = true;
      impacts[tapIndex++ % pointerSlots] = { x, y, start: time };
    },
    draw(
      time: number,
      x: number,
      y: number,
      intensity: number,
      night: number,
      bass = 0,
      treble = 0,
    ) {
      const ratio = software ? Math.min(1, 840 / Math.max(canvas.width, canvas.height)) : 1;
      const width = Math.ceil(canvas.width * ratio);
      const height = Math.ceil(canvas.height * ratio);
      if (gl.isContextLost() || !width || !height) return false;
      if (buffer.width !== width) buffer.width = width;
      if (buffer.height !== height) buffer.height = height;
      const scale = Math.max(0.72, Math.sqrt((width * height) / (software ? 420000 : 2400000)));
      const columns = Math.ceil((0.53 * width) / scale);
      const rows = Math.ceil((0.86 * height) / scale);
      const day = 1 - night;
      gl.viewport(0, 0, width, height);
      gl.clearColor((10 + 231 * day) / 255, (10 + 232 * day) / 255, (10 + 234 * day) / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform4f(grid, columns, rows, width / height, 1.71 * scale);
      gl.uniform3f(cursor, x, y, intensity);
      const now = performance.now();
      const peak = follow(now, bass, treble);
      const hit = detectBeat(now, bass, treble);
      if (hit) beats[beatIndex++ % musicSlots] = { hit };
      const count = prepareRipples(time, now);
      moving = count > 0 || intensity > 0.01 || peak > 0;
      gl.uniform1f(musicPeak, peak);
      gl.uniform1f(seconds, time);
      gl.uniform1i(tapCount, count);
      if (count) gl.uniform4fv(taps, active, 0, count * 4);
      gl.uniform1f(nightLevel, night);
      gl.drawArrays(gl.POINTS, 0, columns * rows);
      output.drawImage(buffer, 0, 0, canvas.width, canvas.height);
      return true;
    },
    dispose,
  };
}
