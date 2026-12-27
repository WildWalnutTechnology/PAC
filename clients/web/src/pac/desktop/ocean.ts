// Ocean Wave Simulation by David Li, adapted for WebGL 2 and PAC's playback clock.
// https://github.com/dli/waves/blob/master/simulation.js
// Keep the license in the shader so it also ships in minified and offline builds.
const oceanVertex = `#version 300 es
/*
The MIT License (MIT)

Copyright (c) 2014 David Li (http://david.li)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(corner, 0., 1.);
}`;

const oceanCommon = `#version 300 es
precision highp float;
precision highp sampler2D;
const float PI = 3.14159265359;
const float patchSize = 250.0;
uniform sampler2D source;
out vec4 pixel;
`;

// Evaluate the wind spectrum once. Store the seeded complex amplitude and
// angular frequency so a paused scene can be rebuilt at any size or time.
const oceanSeed = `
const float G = 9.81;
const float KM = 370.0;
const float CM = 0.23;
const float U10 = 5.0; // wind speed in m/s
const vec2 windDirection = vec2(0.70710678);

float square(float x) { return x*x; }
float omega(float k) { return sqrt(G*k*(1.0 + square(k/KM))); }

float amplitude(vec2 waveVector, float k) {
  float Omega = 0.84;
  float kp = G * square(Omega / U10);
  float c = omega(k) / k;
  float cp = omega(kp) / kp;
  float Lpm = exp(-1.25 * square(kp / k));
  float sigma = 0.08 * (1.0 + 4.0 * pow(Omega, -3.0));
  float Gamma = exp(-square(sqrt(k / kp) - 1.0) / 2.0 * square(sigma));
  float Jp = pow(1.7, Gamma);
  float Fp = Lpm * Jp * exp(-Omega / sqrt(10.0) * (sqrt(k / kp) - 1.0));
  float Bl = 0.5 * 0.006 * sqrt(Omega) * cp / c * Fp;

  float z0 = 0.000037 * square(U10) / G * pow(U10 / cp, 0.9);
  float uStar = 0.41 * U10 / log(10.0 / z0);
  float alpham = 0.01 * (1.0 + (uStar < CM ? 1.0 : 3.0) * log(uStar / CM));
  float Fm = exp(-0.25 * square(k / KM - 1.0));
  float Bh = 0.5 * alpham * CM / c * Fm * Lpm;

  float a0 = log(2.0) / 4.0;
  float am = 0.13 * uStar / CM;
  float delta = tanh(a0 + 4.0 * pow(c / cp, 2.5) + am * pow(CM / c, 2.5));
  float cosPhi = dot(windDirection, waveVector / k);
  float S = pow(k, -4.0) * (Bl + Bh) * (1.0 + delta * (2.0 * square(cosPhi) - 1.0)) / (2.0 * PI);
  return sqrt(S / 2.0) * (2.0 * PI / patchSize);
}

uniform float resolution;
void main() {
  vec2 index = gl_FragCoord.xy - 0.5;
  vec2 coord = index - resolution * step(vec2(resolution * 0.5), index);
  vec2 waveVector = (2.0 * PI / patchSize) * coord;
  float k = length(waveVector);
  if (k == 0.0) { pixel = vec4(0.0); return; }
  // Give common wavelengths the same phase on both grid sizes.
  uint seed = uint(coord.x + 512.0) + 1024u * uint(coord.y + 512.0);
  seed = (seed ^ (seed >> 16u)) * 0x7feb352du;
  seed = (seed ^ (seed >> 15u)) * 0x846ca68bu;
  float phase = float(seed ^ (seed >> 16u)) * (2.0 * PI / 4294967296.0);
  pixel = vec4(amplitude(waveVector,k) * vec2(cos(phase), sin(phase)), omega(k), 0.0);
}`;

const oceanComplex = `
vec2 multiplyComplex(vec2 a, vec2 b) {
  return vec2(a.x*b.x - a.y*b.y, a.y*b.x + a.x*b.y);
}
vec2 multiplyByI(vec2 z) { return vec2(-z.y, z.x); }
`;

const oceanSpectrum =
  oceanComplex +
  `
uniform float seconds;
const float choppiness = 0.6;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 n = textureSize(source, 0);
  vec3 seed = texelFetch(source, p, 0).xyz;
  if (seed.z == 0.0) { pixel = vec4(0.0); return; }
  vec2 opposite = texelFetch(source, (n - p) % n, 0).xy;
  float phase = seed.z * seconds;
  vec2 rotation = vec2(cos(phase), sin(phase));
  vec2 h = multiplyComplex(seed.xy, rotation) +
           multiplyComplex(opposite, rotation) * vec2(1., -1.);
  vec2 direction = normalize(vec2((p + n/2) % n - n/2));
  vec2 lateral = -multiplyByI(h) * choppiness;
  pixel = vec4(lateral * direction.x + multiplyByI(h), lateral * direction.y);
}`;

// Stockham FFT. Each pass transforms two complex sequences together, leaving
// X, height and Z displacement in RGB at the end of the second axis.
const oceanTransform =
  oceanComplex +
  `
uniform int span;
uniform bool horizontal;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int index = horizontal ? p.x : p.y;
  int first = (index / span) * (span / 2) + index % (span / 2);
  ivec2 base = horizontal ? ivec2(first, p.y) : ivec2(p.x, first);
  int halfSize = textureSize(source, 0).x / 2;
  ivec2 offset = horizontal ? ivec2(halfSize, 0) : ivec2(0, halfSize);
  vec4 a = texelFetch(source, base, 0);
  vec4 b = texelFetch(source, base + offset, 0);
  float angle = -2.0 * PI * float(index % span) / float(span);
  vec2 twiddle = vec2(cos(angle), sin(angle));
  pixel = a + vec4(multiplyComplex(twiddle, b.xy), multiplyComplex(twiddle, b.zw));
}`;

const oceanNormals = `
void main() {
  float texel = 1.0 / float(textureSize(source, 0).x);
  vec2 uv = gl_FragCoord.xy * texel;
  vec2 dx = vec2(texel, 0.0);
  float width = 2.0 * patchSize * texel;
  vec3 across = vec3(width,0.,0.) + texture(source,uv+dx).xyz - texture(source,uv-dx).xyz;
  vec3 along = vec3(0.,0.,width) + texture(source,uv+dx.yx).xyz - texture(source,uv-dx.yx).xyz;
  pixel = vec4(normalize(cross(along, across)), texture(source, uv).y);
}`;

// Look down across a continuous patch, projecting every screen pixel onto the
// water. Shorter ripples catch the light without moving the camera or the UI.
const oceanSurface = `
uniform vec2 size;
uniform float seconds;
uniform float night;
uniform vec3 pointer;
uniform sampler2D displacement;
void main() {
  vec2 uv = gl_FragCoord.xy / size;
  vec2 scale = size / size.y;
  vec2 screen = (uv - .5) * scale;
  vec3 view = normalize(vec3(-screen.x*.63, .56 - screen.y*.49, .85 + screen.y*.36));
  vec2 slope = view.xz / view.y;
  vec2 world = vec2(.52,.76) - .265 * slope;
  vec3 shift = texture(displacement, world).xyz;
  world += (shift.y * slope - shift.xz) / patchSize;
  vec3 normal = texture(source, world).xyz;
  normal.xz *= 1.22;
  normal.xz += .45 * texture(source, world * 3.73 + .29).xz;
  normal.xz += .20 * texture(source, world * 10.8 - .12).xz;

  vec2 offset = (uv - vec2(pointer.x,1.-pointer.y)) * scale * vec2(1.,1.45);
  float r = length(offset);
  normal.xz += .16 * pointer.z * exp(-17.*r) * sin(156.*r - 3.5*seconds) *
               offset * vec2(1.,-1.) / (r+.016);
  normal = normalize(normal);
  float facing = clamp(dot(normal, view),0.,1.);
  float fresnel = .02 + .98 * pow(1. - facing, 5.);
  float diffuse = max(0., dot(normal, normalize(vec3(-1.,1.,1.))));
  vec3 sky = mix(vec3(4.9,8.8,11.7),vec3(.78,2.05,3.55),night);
  vec3 water = mix(vec3(.020,.086,.147),vec3(.007,.064,.138),night);
  vec3 color = sky * (fresnel + (1.-fresnel)*water*diffuse);
  vec3 light = normalize(vec3(.35,.48,-1.));
  float glint = max(0.,dot(reflect(-view,normal),light));
  color += mix(vec3(1.,.98,.91),vec3(.16,.31,.51),night) *
           (1.05*pow(glint,27.) + 4.*pow(glint,510.));
  color = 1. - exp(-color * .64);
  color += vec3(.040,.055,.048)*(1.-night);
  pixel = vec4(pow(color, vec3(.74 + .18*night)),1.);
}`;

function oceanProgram(gl: WebGL2RenderingContext, fragment: string) {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, oceanVertex],
    [gl.FRAGMENT_SHADER, oceanCommon + fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  return program;
}

function prepareOcean() {
  const buffer = document.createElement("canvas");
  const gl = buffer.getContext("webgl2", { alpha: false, depth: false, antialias: false });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    !!info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  const resolution = software ? 256 : 512;
  const seed = oceanProgram(gl, oceanSeed);
  const spectrum = oceanProgram(gl, oceanSpectrum);
  const transform = oceanProgram(gl, oceanTransform);
  const normals = oceanProgram(gl, oceanNormals);
  const surface = oceanProgram(gl, oceanSurface);
  if (!seed || !spectrum || !transform || !normals || !surface) return null;

  const target = (initial = false) => {
    const texture = gl.createTexture();
    const frame = gl.createFramebuffer();
    if (!texture || !frame) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, initial ? gl.RGBA32F : gl.RGBA16F, resolution, resolution);
    const filter = initial ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    return { texture, frame };
  };
  const initial = target(true);
  const waves = target();
  const scratch = target();
  if (!initial || !waves || !scratch) return null;

  const pass = (input: WebGLTexture, output: WebGLFramebuffer | null) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, output);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  gl.viewport(0, 0, resolution, resolution);
  gl.useProgram(seed);
  gl.uniform1f(gl.getUniformLocation(seed, "resolution"), resolution);
  pass(scratch.texture, initial.frame);

  const phase = gl.getUniformLocation(spectrum, "seconds");
  const horizontal = gl.getUniformLocation(transform, "horizontal");
  const span = gl.getUniformLocation(transform, "span");
  const size = gl.getUniformLocation(surface, "size");
  const pointer = gl.getUniformLocation(surface, "pointer");
  const seconds = gl.getUniformLocation(surface, "seconds");
  const night = gl.getUniformLocation(surface, "night");
  gl.useProgram(surface);
  gl.uniform1i(gl.getUniformLocation(surface, "displacement"), 1);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, waves.texture);
  gl.activeTexture(gl.TEXTURE0);

  let lastTime = -1;
  return {
    software,
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
    draw(
      out: CanvasRenderingContext2D,
      t: number,
      x: number,
      y: number,
      intensity: number,
      dark: number,
    ) {
      if (gl.isContextLost()) return false;
      const { width, height } = out.canvas;
      const scale = software ? Math.min(1, 1024 / Math.max(width, height)) : 1;
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      if (buffer.width < w) buffer.width = w;
      if (buffer.height < h) buffer.height = h;
      if (t !== lastTime) {
        gl.viewport(0, 0, resolution, resolution);
        gl.useProgram(spectrum);
        gl.uniform1f(phase, t * 0.4);
        pass(initial.texture, waves.frame);

        gl.useProgram(transform);
        let input = waves;
        let output = scratch;
        for (const axis of [1, 0]) {
          gl.uniform1i(horizontal, axis);
          for (let step = 2; step <= resolution; step *= 2) {
            gl.uniform1i(span, step);
            pass(input.texture, output.frame);
            [input, output] = [output, input];
          }
        }
        // Two axes always give an even pass count. Reuse the other buffer for normals.
        gl.useProgram(normals);
        pass(waves.texture, scratch.frame);
        lastTime = t;
      }
      gl.viewport(0, 0, w, h);
      gl.useProgram(surface);
      gl.uniform2f(size, w, h);
      gl.uniform3f(pointer, x, y, intensity);
      gl.uniform1f(seconds, t);
      gl.uniform1f(night, dark);
      pass(scratch.texture, null);
      out.drawImage(buffer, 0, buffer.height - h, w, h, 0, 0, width, height);
      return true;
    },
  };
}

// Share the FFT buffers between the full desktop and the appearance preview.
// Defer cleanup through synchronous resizes and React effect restarts.
let oceanRenderer: ReturnType<typeof prepareOcean> | undefined;
let oceanUsers = 0;
export function createOcean(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  oceanUsers++;
  return {
    get frameInterval() {
      return oceanRenderer?.software ? 125 : 1000 / 24;
    },
    draw(time: number, x: number, y: number, intensity: number, night: number) {
      if (!context) return false;
      if (oceanRenderer === undefined) oceanRenderer = prepareOcean();
      if (oceanRenderer?.draw(context, time, x, y, intensity, night)) return true;
      context.clearRect(0, 0, canvas.width, canvas.height);
      return false;
    },
    dispose() {
      if (--oceanUsers === 0) {
        queueMicrotask(() => {
          if (oceanUsers === 0) {
            oceanRenderer?.dispose();
            oceanRenderer = undefined;
          }
        });
      }
    },
  };
}
