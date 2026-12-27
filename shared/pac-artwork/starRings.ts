// Project an eccentric disc onto the screen. Each orbit has its own angular
// velocity, so the beads slide past one another without changing lanes.
const ringsVertex = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(p, 0., 1.);
}`;

const ringsFragment = (wide: boolean) => `#version 300 es
precision highp float;
uniform vec2 size;
uniform vec3 focus;
uniform vec3 pointer;
uniform float time;
uniform float night;
const bool wide = ${wide};
out vec4 pixel;

float seed(vec2 v) {
  vec3 h = fract(v.xyx * vec3(.1031, .11369, .13787));
  h += dot(h, h.yzx + 19.19);
  return fract((h.x + h.y) * h.z);
}

float halo(float d) { return 1. / (1. + d*d); }

void main() {
  vec2 uv = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size;
  float aspect = size.x / size.y;
  vec2 delta = (uv - pointer.xy) * vec2(aspect, 1.);
  float wake = pointer.z * exp(-dot(delta,delta)*27.);
  // Intersect the view ray with a tilted orbital plane. Roll in camera
  // space so that changing the viewport never stretches a screen pixel.
  vec2 center = wide ? focus.xy : vec2(.15, .28);
  vec2 view = (uv - center) * vec2(aspect, 1.);
  view -= .1 * wake * vec2(-delta.y, delta.x);
  float roll = .136 + .009*sin(.113*time);
  vec2 ray = mat2(cos(roll),sin(roll),-sin(roll),cos(roll)) * view;
  float zoom = 1.175 / clamp(aspect,.76,1.97);
  float tilt = zoom / 2.47;
  float perspective = 1. + .71 * ray.y;
  if (wide) {
    // Align the projected inner ellipse with the controls. Perspective
    // displaces its centre toward the viewer along the tilted y axis.
    float span = max(max((.975 - center.x) * aspect, focus.z * 1.16), .66);
    float vertical = 3.24;
    float slope = 1.36;
    float eye = .69;
    float offset = eye * eye * slope / (vertical * vertical - eye * eye * slope * slope);
    ray.y += offset;
    zoom = 1.02 / span;
    tilt = zoom / vertical;
    perspective = max(.1, 1. + slope * ray.y);
  }
  vec2 p = zoom * vec2(ray.x, ray.y/tilt) / perspective;
  float r = length(p);
  float arc = atan(p.y, p.x) / 6.2831853;
  float front = smoothstep(-.28,.64,p.y);
  float outer = smoothstep(.29,1.07,r);
  float depth = (.15+.85*front) * (.075+.925*outer);
  float unit = 1. / size.y;
  vec3 ice = mix(vec3(.66,.44,.23),vec3(.48,.72,1.),night);
  vec3 pearl = mix(vec3(.74,.55,.35),vec3(.95,.965,1.),night);
  vec3 ember = mix(vec3(.16,.64,.63),vec3(1.,.235,.145),night);
  vec3 sky = mix(vec3(.932,.952,.978),vec3(.012,.019,.044),night);

  // A sparse, much slower layer behind the disc.
  vec2 star = (uv + .002*vec2(cos(.17*time), sin(.12*time))) * vec2(aspect,1.) * 37.;
  vec2 cell = floor(star);
  vec2 offset = fract(star)-.15-.7*vec2(seed(cell),seed(cell+23.));
  float d = length(offset);
  float noise = seed(cell+6.);
  float spark = pow(noise,4.) * (.55+.22*sin(time*.81+54.*noise));
  vec3 light = ice * spark * (halo(d*41.)+.08*halo(d*10.));

  vec3 skyLight = light;
  float rim = r - .935;
  float red = r - 1.071;
  float glow = .68+.26*cos(12.566*arc + .21*time)+wake;
  light += ice * depth * (.16*halo(rim*9.)+.07*halo((r-.76)*17.));
  light += glow * depth * (pearl*(.95*halo(rim*255.)+.38*halo(rim*50.))+
                            ice*(.44*halo((rim+.031)*112.)+.29*halo((rim-.013)*230.)));
  light += ember * depth * (.48*halo(red*185.)+.19*halo(red*38.));
  light += pearl * (.075+.19*front)*halo((r-.57)*360.);

  // Integer bead counts close every orbit across the atan seam. Filter the
  // lanes and the individual beads separately when zoomed out.
  float laneCount = wide ? 156. : 166.;
  float lanes = r*laneCount;
  float lane = floor(lanes);
  float v = seed(vec2(lane, 5.));
  float count = floor(470. + 670.*v);
  float speed = .0022 / pow(max(.4, lane/laneCount),1.48);
  float u = (arc + time*speed)*count + 23.*v;
  float id = mod(floor(u),count);
  float a = seed(vec2(lane,id));
  float b = seed(vec2(id,lane+18.));
  float dist = (fract(lanes)-.5)/laneCount;
  float along = (fract(u)-.5+.21*(a-.5))*r*6.2831853/count;
  float radius = (.00063+.00076*a*a);
  float aa = max(.48*fwidth(r),radius);
  float row = exp(-dist*dist/(aa*aa));
  float dotSize = max(.00108,unit*.64/perspective);
  float bead = exp(-along*along/(dotSize*dotSize));
  float gleam = .72+.28*cos(31.*b+time*(.41+v));
  float intensity = (.12+.86*pow(v,2.))*(.12+.98*pow(a,2.))*gleam;
  float mask = smoothstep(.22,.44,r)*(1.-smoothstep(1.06,1.24,r));
  vec3 tint = mix(ice,pearl,b);
  if (b>.957 || abs(red)<.012) tint = ember;
  light += tint * mask * (.15+.85*depth+1.1*wake) * row *
           (bead*intensity*2.12*radius/aa + .12*v*v + .33*halo(rim*26.));
  if (wide) {
    // Thin out receding tracks before they merge into a continuous stripe.
    float nearSide = smoothstep(-.82, .72, p.y);
    float opening = smoothstep(.55, .83, r);
    float distanceFade = (.035 + .965 * nearSide) * smoothstep(-1.08, -.38, p.y);
    light = skyLight + (light - skyLight) * opening * distanceFade;
  }
  vec3 day = sky - light*(.47+.29*outer);
  vec3 dark = sky + light;
  pixel = vec4(mix(day,dark,night),1.);
}`;

function prepareRings(wide: boolean) {
  const buffer = document.createElement("canvas");
  const gl = buffer.getContext("webgl2", { alpha: false, depth: false, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, ringsVertex],
    [gl.FRAGMENT_SHADER, ringsFragment(wide)],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const size = gl.getUniformLocation(program, "size");
  const focus = gl.getUniformLocation(program, "focus");
  const pointer = gl.getUniformLocation(program, "pointer");
  const clock = gl.getUniformLocation(program, "time");
  const dark = gl.getUniformLocation(program, "night");
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    !!info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  return {
    software,
    draw(
      out: CanvasRenderingContext2D,
      time: number,
      x: number,
      y: number,
      intensity: number,
      night: number,
      anchor?: RingAnchor,
    ) {
      if (gl.isContextLost()) return false;
      const { width, height } = out.canvas;
      const scale = software ? Math.min(1, 1280 / Math.max(width, height)) : 1;
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      if (buffer.width < w) buffer.width = w;
      if (buffer.height < h) buffer.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(size, w, h);
      if (focus && anchor) gl.uniform3f(focus, anchor.x, anchor.y, anchor.width);
      gl.uniform3f(pointer, x, y, intensity);
      gl.uniform1f(clock, time);
      gl.uniform1f(dark, night);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      out.drawImage(buffer, 0, buffer.height - h, w, h, 0, 0, width, height);
      return true;
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

// Position is normalized to the canvas. Width uses canvas height as its unit.
type RingAnchor = { x: number; y: number; width: number };

// Share GPU resources between surfaces with the same projection. Compile
// the projection as a constant so the default shader keeps its original math.
function ringsFactory(wide: boolean) {
  let renderer: ReturnType<typeof prepareRings> | undefined;
  let users = 0;
  return (canvas: HTMLCanvasElement) => {
    const out = canvas.getContext("2d");
    users++;
    return {
      get frameInterval() {
        return renderer?.software ? 1000 / 12 : 1000 / 30;
      },
      draw(
        time: number,
        x: number,
        y: number,
        intensity: number,
        night: number,
        anchor?: RingAnchor,
      ) {
        if (!out) return false;
        if (renderer === undefined) renderer = prepareRings(wide);
        if (renderer?.draw(out, time, x, y, intensity, night, anchor)) return true;
        out.clearRect(0, 0, canvas.width, canvas.height);
        return false;
      },
      dispose() {
        if (--users === 0)
          queueMicrotask(() => {
            if (!users) {
              renderer?.dispose();
              renderer = undefined;
            }
          });
      },
    };
  };
}
export const createStarRings = ringsFactory(false);
export const createWideStarRings = ringsFactory(true);
