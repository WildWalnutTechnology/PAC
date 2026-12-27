// PAC's cloud field lives in world coordinates. Light and camera can move without
// reseeding the volume, including when the desktop pauses or switches appearance.
const vertexSource = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(p, 0., 1.);
}`;

const common = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler3D field;
uniform vec2 size;
uniform vec2 look;
uniform float seconds;
uniform float night;
out vec4 pixel;

float grain(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(.1373,.1781,.1339));
  return fract(dot(a, a.yzx + 17.31) * (a.x + a.z));
}

float sampleField(vec3 p) {
  return textureLod(field, p / 64., 0.).r - .5;
}

// Portrait desktops have no gap between the search field and the first row.
float portrait() {
  return 1. - smoothstep(.82, 1.16, size.x / size.y);
}

vec2 viewDirection() {
  vec2 uv = (gl_FragCoord.xy - size * .5) / size.y;
  vec2 drift = vec2(look.x * min(.30,size.x/size.y*.44), -look.y * .062);
  return uv * 1.18 + vec2(0.,-.032) + drift * mix(1.,.22,portrait());
}
vec2 lightPosition() {
  return mix(vec2(.23 * min(size.x/size.y,1.65), .174),
             vec2(.35 * size.x/size.y, .468), portrait());
}
`;

const volumeSource = `${common}
// A billowing deck broken by taller towers. Each scale travels at its own wind speed.
float bank(vec3 p) {
  vec3 wind = vec3(-.072, .0, .029) * seconds;
  vec3 s = (p + wind) * vec3(.51, .42, .55) + vec3(4.1, 8.2, 2.8);
  float a = sampleField(s);
  float b = textureLod(field, (p + wind) * .061,0.).g;
  return .37 - p.y * .24 + a * .72 + (b-.42)*.90;
}

float cloud(vec3 p, float base) {
  vec3 s = (p + vec3(-.089, -.012, .033) * seconds) * 2.4;
  float folds = (textureLod(field,s.yzx * .108,0.).g - .41) * .33 + sampleField(s) * .14 + sampleField(s.yzx * 2.18) * .105;
  folds += sampleField(s.zxy * 4.97) * .065 + sampleField(s * 10.2) * .041 + sampleField(s.zyx * 20.3) * .019;
  return smoothstep(-.024, .217, base + folds);
}

void main() {
  vec3 ray = normalize(vec3(viewDirection(), 1.));
  vec3 eye = vec3(look.x * .64, 2.92 - look.y * .42, 0.);
  vec3 light = normalize(vec3(lightPosition(), 1.));
  vec3 color = vec3(0.);
  float visibility = 1.;
  float jitter = .47 + .06 * grain(gl_FragCoord.xy);
  vec3 sunRay = normalize(light + vec3(.0,.47,.0));
  float distanceAlong = 1.1;
  for (int i=0; i<68; ++i) {
    float stepSize = .055 + .050 * distanceAlong;
    vec3 p = eye + ray * (distanceAlong + jitter * stepSize);
    if (p.y > 4.7 || visibility < .012 || distanceAlong > 30.) break;
    float base = bank(p);
    if (base > -.28) {
      float density = cloud(p,base) * smoothstep(1.1,2.5,distanceAlong);
      if (density > .002) {
        vec3 probe = p + sunRay * .22;
        float nearby = cloud(probe,bank(probe));
        float shadow = max(0.,bank(p+sunRay*.64)) + .7*max(0.,bank(p+sunRay*1.41));
        float lit = exp(-nearby * 1.28 - shadow * 4.6);
        float height = smoothstep(.2, 3.4, p.y);
        float silver = pow(max(0.,dot(ray,light)),12.) * lit;
        vec3 day = mix(vec3(.175,.315,.54), vec3(.655,.778,.935),height);
        day += vec3(.46,.335,.182)*lit + vec3(.24,.075,.0) * silver;
        vec3 dusk = mix(vec3(.009,.016,.039),vec3(.085,.143,.295),height);
        dusk += vec3(.189,.252,.372)*lit + vec3(.52,.64,.74)*silver;
        vec3 fog = mix(vec3(.953,.901,.899),vec3(.184,.234,.42),night);
        day = mix(day, day * vec3(1.21,1.,.81), .64 * pow(max(0.,dot(ray,light)),9.));
        vec3 scatter = mix(mix(day,dusk,night), fog, 1.-exp(-distanceAlong*.043));
        float opacity = 1. - exp(-density * stepSize * 4.1);
        color += visibility * opacity * scatter;
        visibility *= 1.-opacity;
      }
    }
    distanceAlong += stepSize;
  }
  pixel = vec4(color, visibility);
}`;

// Composite the atmosphere at display resolution. The ray budget never softens
// the lunar silhouette or the point sources in the sky.
const skySource = `${common}
uniform sampler2D volume;
uniform vec2 volumeSize;
uniform vec2 used;
float stars(vec2 p) {
  vec2 grid = p * 51.;
  vec2 cell = floor(grid);
  float magnitude = grain(cell);
  vec2 offset = vec2(grain(cell+51.),grain(cell-13.)) * .7 + .15;
  float r = length(fract(grid) - offset);
  return smoothstep(.71,1.,magnitude) * (exp(-r*r*280.) + .10*exp(-r*r*22.));
}

vec4 volumeAt(vec2 p) {
  return texture(volume, min(p, used - .5 / volumeSize));
}

void main() {
  vec2 coord = gl_FragCoord.xy / size * used;
  vec4 layer = volumeAt(coord);
  vec2 stepUV = .94 / volumeSize;
  vec4 average = .25 * (volumeAt(coord+stepUV) + volumeAt(coord-stepUV)
    + volumeAt(coord+vec2(stepUV.x,-stepUV.y)) + volumeAt(coord-vec2(stepUV.x,-stepUV.y)));
  layer = clamp(layer + (layer-average)*.42, 0., 1.);
  if (layer.a < .016) {
    pixel = vec4(layer.rgb,1.);
    return;
  }
  vec2 direction = viewDirection();
  vec3 ray = normalize(vec3(direction,1.));
  vec2 disc = lightPosition();
  float radius = length(direction - disc);
  float air = clamp(ray.y * 1.85 + .09, 0., 1.);
  vec3 daySky = mix(vec3(1., .925, .826), vec3(.16, .592, .866), pow(air,.78));
  vec3 nightSky = mix(vec3(.38, .382, .589), vec3(.006, .026, .106), pow(air,.57));
  vec3 sky = mix(daySky, nightSky, night);
  sky += night * smoothstep(.02,.31,ray.y) * .75 * stars(direction);
  vec3 tint = mix(vec3(1., .395, .024), vec3(.45, .68, 1.), night);
  float halo = .56 * exp(-radius * 4.8) + .52 * exp(-radius*30.);
  sky += tint * halo * mix(1.,.76,night);
  float discRadius = mix(.04, .024, portrait());
  float discMask = 1. - smoothstep(discRadius - .92 / size.y, discRadius + .92 / size.y, radius);
  sky = min(sky, vec3(1.,.946,.855));
  vec3 moonRock = vec3((direction - disc) * 110., 18.);
  float relief = sampleField(moonRock) + .49 * sampleField(moonRock * 3.8) + .19 * sampleField(moonRock * 8.1);
  vec3 moon = vec3(.89,.962,1.) - .127 * smoothstep(-.04,.35,relief);
  sky = mix(sky, mix(vec3(1.,1.,.936),moon,night),discMask);

  pixel = vec4(layer.rgb + layer.a * sky,1.);
}`;

function linkPass(gl: WebGL2RenderingContext, fragment: string) {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return program;
}

function readPass(gl: WebGL2RenderingContext, program: WebGLProgram) {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  return {
    program,
    size: gl.getUniformLocation(program, "size"),
    look: gl.getUniformLocation(program, "look"),
    time: gl.getUniformLocation(program, "seconds"),
    night: gl.getUniformLocation(program, "night"),
  };
}

function prepareClouds() {
  const surface = document.createElement("canvas");
  const gl = surface.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  if (!gl) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    !!info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  const lost = () => gl.isContextLost();
  const dispose = () => {
    if (!lost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  const setup = preparePainter(gl, surface, software);
  let step: ReturnType<typeof setup.next> | undefined;

  return {
    lost,
    dispose,
    get frameInterval() {
      // Only throttle the expensive volume passes once the scene is ready.
      if (!step?.done) return 0;
      return software ? 180 : 1000 / 24;
    },
    paint(out: CanvasRenderingContext2D, time: number, x: number, y: number, dark: number) {
      if (lost()) return false;
      if (!step?.done) {
        step = setup.next();
        if (!step.done) return "pending" as const;
        if (!step.value) dispose();
      }
      return step.value?.(out, time, x, y, dark) ?? false;
    },
  };
}

function nextSeed(seed: number) {
  return Math.imul(22695477, seed) + 1;
}

function fillTurbulence(samples: Uint8Array) {
  let seed = 37139;
  for (let i = 0; i < samples.length; i += 2) {
    seed = nextSeed(seed);
    samples[i] = seed >>> 24;
  }
  return seed;
}

function fillCells(samples: Uint8Array, initialSeed: number) {
  let seed = initialSeed;
  const random = () => {
    seed = nextSeed(seed) >>> 0;
    return seed / 4294967296;
  };
  // Splat rounded cells into a periodic distance field alongside the turbulence.
  for (let cell = 0; cell < 570; ++cell) {
    const x = random() * 64,
      y = random() * 64,
      z = random() * 64;
    const radius = 4.5 + random() * 4.5;
    for (let k = Math.ceil(z - radius); k <= z + radius; k++)
      for (let j = Math.ceil(y - radius); j <= y + radius; j++)
        for (let i = Math.ceil(x - radius); i <= x + radius; i++) {
          const distance = (x - i) ** 2 + (y - j) ** 2 + (z - k) ** 2;
          const index = ((k & 63) * 4096 + (j & 63) * 64 + (i & 63)) * 2 + 1;
          const value = 255 * (1 - Math.sqrt(distance) / radius);
          if (value > samples[index]!) samples[index] = value;
        }
  }
}

// Advance setup only when a visible surface asks for a frame. Let the GPU
// compile both programs while the CPU builds the two noise channels.
function* preparePainter(
  gl: WebGL2RenderingContext,
  surface: HTMLCanvasElement,
  software: boolean,
) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const volumeProgram = linkPass(gl, volumeSource);
  const skyProgram = linkPass(gl, skySource);
  if (!volumeProgram || !skyProgram) return null;
  yield;

  const samples = new Uint8Array(64 ** 3 * 2);
  const seed = fillTurbulence(samples);
  yield;
  fillCells(samples, seed);
  yield;

  if (parallel) {
    while (
      gl.getProgramParameter(volumeProgram, parallel.COMPLETION_STATUS_KHR) === false ||
      gl.getProgramParameter(skyProgram, parallel.COMPLETION_STATUS_KHR) === false
    ) {
      yield;
    }
  }
  const volume = readPass(gl, volumeProgram);
  const sky = readPass(gl, skyProgram);
  if (!volume || !sky) return null;
  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_3D, texture);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, 64, 64, 64, 0, gl.RG, gl.UNSIGNED_BYTE, samples);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  const layer = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  if (!layer || !framebuffer) return null;
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, layer);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layer, 0);
  gl.useProgram(sky.program);
  gl.uniform1i(gl.getUniformLocation(sky.program, "volume"), 1);
  const volumeSize = gl.getUniformLocation(sky.program, "volumeSize");
  const used = gl.getUniformLocation(sky.program, "used");
  let allocatedWidth = 0,
    allocatedHeight = 0;

  const paint = (
    out: CanvasRenderingContext2D,
    time: number,
    x: number,
    y: number,
    dark: number,
  ) => {
    const { width, height } = out.canvas;
    const edge = Math.max(width, height);
    const limit = software ? Math.min(448, edge * 0.55) : 1920;
    const scale = Math.min(1, limit / edge);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    if (surface.width < width) surface.width = width;
    if (surface.height < height) surface.height = height;
    if (w > allocatedWidth || h > allocatedHeight) {
      allocatedWidth = Math.max(w, allocatedWidth);
      allocatedHeight = Math.max(h, allocatedHeight);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        allocatedWidth,
        allocatedHeight,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
    }
    const draw = (pass: typeof sky, w: number, h: number) => {
      gl.viewport(0, 0, w, h);
      gl.uniform2f(pass.size, w, h);
      gl.uniform2f(pass.look, x, y);
      gl.uniform1f(pass.time, time);
      gl.uniform1f(pass.night, dark);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.useProgram(volume.program);
    draw(volume, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(sky.program);
    gl.uniform2f(volumeSize, allocatedWidth, allocatedHeight);
    gl.uniform2f(used, w / allocatedWidth, h / allocatedHeight);
    draw(sky, width, height);
    out.drawImage(surface, 0, surface.height - height, width, height, 0, 0, width, height);
    return true;
  };
  return paint;
}

// One shared GPU buffer for the desktop and any visible settings previews.
// Paint into their ordinary 2D canvases so the Dock can sample the exact same frame.
let renderer: ReturnType<typeof prepareClouds> | undefined;
let users = 0;
let releaseTimer: number | undefined;

function releaseClouds() {
  releaseTimer = undefined;
  if (users !== 0) return;
  renderer?.dispose();
  renderer = undefined;
}

export function createCloudscape(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  window.clearTimeout(releaseTimer);
  releaseTimer = undefined;
  if (renderer?.lost()) renderer = undefined;
  users++;
  return {
    get frameInterval() {
      return renderer?.frameInterval ?? 1000 / 24;
    },
    draw(time: number, x: number, y: number, intensity: number, night: number) {
      if (!context) return false;
      if (renderer === undefined) renderer = prepareClouds();
      const result = renderer?.paint(
        context,
        time,
        (x - 0.5) * intensity,
        (y - 0.5) * intensity,
        night,
      );
      if (result) return result;
      context.clearRect(0, 0, canvas.width, canvas.height);
      return false;
    },
    dispose() {
      if (--users !== 0) return;
      // Stop painting immediately, but reuse the volume texture on quick page
      // switches. The timer retains only the shared renderer, never a view.
      if (!renderer || renderer.lost()) releaseClouds();
      else releaseTimer = window.setTimeout(releaseClouds, 3000);
    },
  };
}
