// Adapted from React Bits Galaxy (Stardust preset) by David Haz.
// https://github.com/DavidHDev/react-bits/tree/main/src/ts-default/Backgrounds/Galaxy
// Keep the notice in the shader so it survives bundling.
const stardustVertex = `#version 300 es
/*
MIT + Commons Clause License Condition v1.0

Copyright (c) 2026 David Haz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

## Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**

The same restriction covers the React Bits tools (Background Studio, Texture Lab, Shape Magic, Center Stage, Sound Lab and any tools added later) and the sounds in the sound library. **You may not sell, sublicense, or redistribute the tools or the sounds themselves, or offer the tools or a substantially similar copy of them as a hosted service-whether alone, in a bundle, or as a ported version.**

What you make with the tools is yours to use. You can use exported code, images, videos, and audio files in any personal or commercial application, website, or product, including paid ones. **You may not sell or redistribute the exports on their own, either individually or as the product itself, such as a sound, texture, background, or template pack.**

## No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
precision highp float;
uniform float aspect;
uniform float seconds;
uniform vec3 pointer;
uniform int columns;
uniform int rows;
uniform float layer;
uniform float depth;
uniform float scale;
uniform vec2 axis;
uniform float night;
out vec2 uv;
flat out float energy;
flat out float flare;
flat out vec3 tint;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float pulse(float x) {
  return 1.0 - smoothstep(0.0, 1.0, abs(2.0 * fract(x) - 1.0));
}

// One instanced quad per star. Evaluate drift, twinkle and pointer repulsion
// at the star's centre instead of searching adjacent cells for every pixel.
void main() {
  const float speed = .3;
  const float flight = .05;
  float offset = layer * 453.32;
  vec2 cell = vec2(gl_InstanceID % columns - columns/2, gl_InstanceID / columns - rows/2);
  cell += floor(offset);
  float seed = hash21(cell);
  float size = fract(seed * 345.32);
  vec2 drift = vec2(pulse(seed * 34. + seconds * speed/10.),
                    pulse(seed * 38. + seconds * speed/30.));
  mat2 rotation = mat2(axis.x, axis.y, -axis.y, axis.x);
  vec2 center = rotation * ((cell + drift - offset) / scale);

  vec2 away = center - (pointer.xy - .5) * vec2(aspect, -1.);
  float distanceToPointer = length(away);
  float cells = .025 * pointer.z * scale * exp(-dot(away, away) / (.18 * .18));
  float moved = cells * inversesqrt(1. + 2.78 * cells * cells);
  center += away * moved / (max(.0001, distanceToPointer) * scale);

  float gloss = abs(fract(seconds * flight / (3. * seed + 1.)) * 2. - 1.);
  flare = smoothstep(.9, 1., size) * gloss;
  float twinkle = 1. + .29 * (pulse(seconds * speed + seed * 6.2831) - .5);
  energy = twinkle * size * depth * (1. - smoothstep(.9, 1., depth));
  float pick = hash21(cell + 7.);
  vec3 star = pick < .33333 ? vec3(1.) :
              pick < .66667 ? vec3(1.,.851,.639) : vec3(.659,.784,1.);
  vec3 ink = pick < .33333 ? vec3(.36,.422,.59) :
             pick < .66667 ? vec3(.71,.516,.305) : vec3(.207,.413,.754);
  tint = mix(ink, star, night);

  // Bound the sprite to its visible halo. Only bright stars need long rays.
  float reach = min(1., .035 + .48 * energy + .42 * flare);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  uv = corner * reach;
  vec2 position = center + rotation * (uv * (1.-moved) / scale);
  gl_Position = vec4(position * vec2(2./aspect, 2.), 0., 1.);
}`;

const stardustFragment = `#version 300 es
precision highp float;
in vec2 uv;
flat in float energy;
flat in float flare;
flat in vec3 tint;
uniform float night;
out vec4 pixel;

float rays(vec2 p) {
  return 1. - smoothstep(0., 1., abs(p.x * p.y * 1000.));
}

void main() {
  float d = max(.0001, length(uv));
  vec2 diagonals = vec2(uv.x - uv.y, uv.x + uv.y) * .7071;
  float light = .012 / d + .24 * flare * (rays(uv) + .3 * rays(diagonals));
  float brightness = light * energy * (1. - smoothstep(.2, 1., d));
  float alpha = smoothstep(0., .3, brightness * 1.6);
  float coverage = min(1., brightness * 1.3) * alpha;
  vec3 pearl = mix(tint, vec3(1.), .96 * smoothstep(.8, 2.3, brightness));
  vec3 lit = mix(pearl, tint * brightness, night);
  pixel = vec4(lit, mix(coverage, alpha, night));
}`;

function prepareStardust() {
  const buffer = document.createElement("canvas");
  const gl = buffer.getContext("webgl2", { alpha: false, depth: false, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  if (!program) return null;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, stardustVertex],
    [gl.FRAGMENT_SHADER, stardustFragment],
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
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const aspect = gl.getUniformLocation(program, "aspect");
  const seconds = gl.getUniformLocation(program, "seconds");
  const pointer = gl.getUniformLocation(program, "pointer");
  const night = gl.getUniformLocation(program, "night");
  const columns = gl.getUniformLocation(program, "columns");
  const rows = gl.getUniformLocation(program, "rows");
  const layer = gl.getUniformLocation(program, "layer");
  const layerDepth = gl.getUniformLocation(program, "depth");
  const layerScale = gl.getUniformLocation(program, "scale");
  const axis = gl.getUniformLocation(program, "axis");
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    !!info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  return {
    software,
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
      if (buffer.width < width) buffer.width = width;
      if (buffer.height < height) buffer.height = height;
      const ratio = width / height;
      gl.viewport(0, 0, width, height);
      // Interpolate the clear colour from mist white to the preview's ink black.
      const channel = (day: number, night: number) => (day + (night - day) * dark) / 255;
      gl.clearColor(channel(236, 17), channel(241, 14), channel(251, 23), 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(aspect, ratio);
      gl.uniform1f(seconds, t);
      gl.uniform3f(pointer, x, y, intensity);
      gl.uniform1f(night, dark);

      // Cover the rotated viewport plus a margin for stars crossing an edge.
      const cos = Math.cos(t * 0.1);
      const sin = Math.sin(t * 0.1);
      gl.uniform2f(axis, cos, sin);
      const spanX = ratio * Math.abs(cos) + Math.abs(sin);
      const spanY = ratio * Math.abs(sin) + Math.abs(cos);
      const density = 1.4;
      const speed = 0.3;
      for (let i = 0; i < 4; i++) {
        const depth = (i / 4 + t * 0.05 * speed) % 1;
        const scale = (20 - 19.5 * depth) * density;
        const w = Math.ceil(spanX * scale) + 6;
        const h = Math.ceil(spanY * scale) + 6;
        gl.uniform1i(columns, w);
        gl.uniform1i(rows, h);
        gl.uniform1f(layer, i / 4);
        gl.uniform1f(layerDepth, depth);
        gl.uniform1f(layerScale, scale);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, w * h);
      }
      out.drawImage(buffer, 0, buffer.height - height, width, height, 0, 0, width, height);
      return true;
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

let starRenderer: ReturnType<typeof prepareStardust> | undefined;
let starUsers = 0;
export function createStardust(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  starUsers++;
  return {
    get frameInterval() {
      return starRenderer?.software ? 1000 / 12 : 1000 / 30;
    },
    draw(time: number, x: number, y: number, intensity: number, night: number) {
      if (!context) return false;
      if (starRenderer === undefined) starRenderer = prepareStardust();
      if (starRenderer?.draw(context, time, x, y, intensity, night)) return true;
      context.clearRect(0, 0, canvas.width, canvas.height);
      return false;
    },
    dispose() {
      if (--starUsers === 0) {
        queueMicrotask(() => {
          if (starUsers === 0) {
            starRenderer?.dispose();
            starRenderer = undefined;
          }
        });
      }
    },
  };
}
