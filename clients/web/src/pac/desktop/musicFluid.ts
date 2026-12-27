const fluidVertex = `#version 300 es
void main(){
  vec2 corner=vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position=vec4(corner*4.-1.,0.,1.);
}`;

const fluidFragment = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform vec3 cursor;
uniform float seconds;
uniform float night;
uniform float bass;
uniform float treble;
uniform float advance;
out vec4 pixel;

vec2 eddy(vec2 p,vec2 center,float strength,float width){
  vec2 d=p-center;
  float turn=strength*exp(-dot(d,d)/(width*width));
  float c=cos(turn);
  float s=sin(turn);
  return center+mat2(c,s,-s,c)*d;
}

void main(){
  vec2 uv=gl_FragCoord.xy/resolution;
  uv.y=1.-uv.y;
  float aspect=resolution.x/resolution.y;
  vec2 span=vec2(aspect,1.22);
  vec2 p=(uv-.5)*span;
  float t=seconds;
  float flow=.068*t+advance;
  vec2 surface=eddy(p,(cursor.xy-.5)*span,5.7*cursor.z,.14);
  surface=eddy(surface,vec2(-.21*aspect+.08*sin(.22*t),.075+.077*sin(.29*t)),3.4+.39*sin(t*.44),.265);
  surface=eddy(surface,vec2(.19*aspect+.045*cos(t*.32),-.09+.065*cos(.26*t)),-3.9+.6*cos(.34*t),.32);
  surface=eddy(surface,vec2(.14*sin(t*.21),.38),2.4+.5*sin(.49*t),.18);
  float bank=surface.y+.105*sin(4.7*surface.x-.46*t)+.068*cos(8.1*surface.x+.38*t);
  float channel=exp(-bank*bank*12.);
  vec2 q=vec2(surface.x*.72-flow+.14*channel*sin(t*.41),bank*1.28);
  q.y+=.027*sin(8.*q.x-t*.55)+.013*cos(15.*q.x+t*.6);
  vec2 slope=vec2(0.);
  float curvature=0.;
  vec2 direction=vec2(.6,.8);
  for(int i=0;i<8;i++){
    float j=float(i);
    float k=7.3*exp(.42*j);
    float angle=k*dot(direction,q)+1.2*j+t*(.18+.19*j);
    float response=1.+smoothstep(4.,7.,j)*treble*2.;
    float band=1.-smoothstep(1.,3.1,k*2.3/resolution.y);
    slope+=direction*cos(angle)*(.045-.005*j)*response*band;
    curvature+=sin(angle)*.084*response*band;
    q+=direction*sin(angle)*.27/k;
    direction=mat2(-.64,.768,-.768,-.64)*direction;
  }
  float wave=bank*24.+2.1*sin(3.6*surface.x-2.*flow)+.57*sin(16.*q.x-1.8*t);
  vec2 grad=vec2(.49*cos(4.7*surface.x-.46*t)-.55*sin(8.1*surface.x+.38*t),1.);
  slope+=normalize(grad)*(.065+.105*bass)*cos(wave);
  slope+=vec2(.012,.039)*sin(2.7*wave+q.y*14.-t);
  float depth=clamp(.23+.54*uv.y+.23*sin(q.x*4.+q.y*5.)+.44*slope.x+.52*slope.y,.0,1.);
  vec3 shallow=mix(vec3(.84,.945,.965),vec3(.012,.205,.274),night);
  vec3 deep=mix(vec3(.29,.65,.81),vec3(.002,.042,.092),night);
  vec3 water=mix(shallow,deep,depth);
  vec3 normal=normalize(vec3(slope,1.));
  vec3 eye=normalize(vec3(-.18*p.x,.7-.36*p.y,1.));
  vec3 ray=reflect(-eye,normal);
  vec2 sky=ray.xy+.26*p;
  float swathe=sky.x-.39*sky.y+.08*sin(11.*sky.y)-.03;
  float windowLight=exp(-24.*swathe*swathe);
  float sheen=clamp(.51-1.8*slope.y+curvature*.34,0.,1.);
  vec3 light=mix(vec3(.87,.97,1.),vec3(.14,.76,.86),night);
  water=mix(water,light,windowLight*sheen*(.47+.16*bass));
  float spread=1.+98.*pow(fwidth(swathe),2.);
  float sparkle=exp(-350.*swathe*swathe/spread)*smoothstep(.44,.86,sheen)/sqrt(spread);
  float caustic=pow(max(0.,.53+.47*sin(14.*q.y+11.*q.x+curvature*6.+slope.y*9.)),5.);
  water+=light*.073*caustic*(.68+.28*sin(9.*q.x+.52*t));
  water+=vec3(.43,.72,.85)*smoothstep(.78,1.,sheen)*exp(-39.*pow(abs(sky.x-.34),2.));
  water+=vec3(.67,.88,1.)*sparkle*(.7+.75*treble);
  water+=light*(.25*abs(slope.x)+.24*max(.0,slope.y));
  pixel=vec4(water,1.);
}`;

export function createMusicFluid(canvas: HTMLCanvasElement) {
  const output = canvas.getContext("2d");
  const buffer = document.createElement("canvas");
  const gl = buffer.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  const dispose = () => gl?.getExtension("WEBGL_lose_context")?.loseContext();
  const unavailable = { frameInterval: 1000 / 20, draw: () => false, dispose };
  if (!gl || !output) return unavailable;
  const program = gl.createProgram();
  if (!program) return unavailable;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, fluidVertex],
    [gl.FRAGMENT_SHADER, fluidFragment],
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
  const resolution = location("resolution");
  const cursor = location("cursor");
  const seconds = location("seconds");
  const nightLevel = location("night");
  const low = location("bass");
  const high = location("treble");
  const advance = location("advance");
  let last = 0;
  let offset = 0;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  return {
    frameInterval: 1000 / (software ? 12 : 30),
    draw(
      time: number,
      x: number,
      y: number,
      intensity: number,
      night: number,
      bass = 0,
      treble = 0,
    ) {
      if (gl.isContextLost() || !canvas.width || !canvas.height) return false;
      const ratio = Math.min(1, (software ? 720 : 1920) / Math.max(canvas.width, canvas.height));
      const w = Math.ceil(canvas.width * ratio);
      const h = Math.ceil(canvas.height * ratio);
      if (buffer.width !== w) buffer.width = w;
      if (buffer.height !== h) buffer.height = h;
      offset += Math.min(0.1, Math.max(0, time - last)) * bass * 0.13;
      last = time;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(resolution, w, h);
      gl.uniform3f(cursor, x, y, intensity);
      gl.uniform1f(seconds, time);
      gl.uniform1f(nightLevel, night);
      gl.uniform1f(low, bass);
      gl.uniform1f(high, treble);
      gl.uniform1f(advance, offset);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      output.drawImage(buffer, 0, 0, canvas.width, canvas.height);
      return true;
    },
    dispose,
  };
}
