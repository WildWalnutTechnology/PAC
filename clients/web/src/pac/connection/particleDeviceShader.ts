// These blocks only enter the vertex shader for a connection. Recovery uses
// the original cloud shader, without the two extra device texture lookups.
export const deviceUniforms = `
uniform highp sampler2D uLocal, uPac;
uniform float uPose, uNow, uWide, uFly;
uniform bool uPaper;
`;

export const devicePosition = `
    float salt = hash13(seed.xyz * 372.0);
    float side = step(0.0, uPose);
    vec4 target = side < 0.5 ? texelFetch(uLocal, tc, 0) : texelFetch(uPac, tc, 0);
    float lag = (salt - 0.5) * 0.15 + seed.x * 0.09 + target.x * 0.13;
    float form = smoothstep(0.28, 0.72, abs(uPose) + (side * 2.0 - 1.0) * lag);
    float yaw = 0.32 * sin(uNow * 0.62 + 0.9) * (1.0 - uFly);
    float pitch = mix(0.24, 0.12, side) * (1.0 - uFly);
    vec3 d = target.xyz;
    d.yz = mat2(cos(pitch), sin(pitch), -sin(pitch), cos(pitch)) * d.yz;
    d.xz = mat2(cos(yaw), -sin(yaw), sin(yaw), cos(yaw)) * d.xz;
    d.y += 0.023 * sin(uNow * 1.7);
    d.xy += vec2(0.255, -0.19) * uFly;
    float loose = smoothstep(0.94, 1.0, salt);
    d += seed.xyz * 0.007 + loose * (0.12 + 0.22 * abs(sin(uNow + seed.x * 7.0))) * normalize(seed.xyz);
    float wave = 4.0 * form * (1.0 - form);
    vec3 world = mix(uRot * p * 0.89, d, form);
    world += wave * (0.35 * vec3(-d.y, d.x, 0.5 * seed.y) + seed.xyz * 0.28);
    world += (1.0 - smoothstep(0.0, 0.34, uNow)) * seed.xyz * 0.8;
    world.xy *= uWide;
    gl_Position = uViewProj * vec4(world, 1.0);
`;

export const deviceSurface = `
    float solid = smoothstep(0.12, 0.98, form);
    float x = target.x + 0.255 * side, y = target.y - 0.18;
    vec3 blue = vec3(0.16, 0.46, 1.0);
    vec3 violet = vec3(0.55, 0.19, 1.0);
    vec3 ice = vec3(0.68, 0.88, 1.0);
    vec3 gold = vec3(1.0, 0.55, 0.13);
    vec3 ink = mix(blue, violet, smoothstep(-1.0, 1.0, x + 0.31 * sin(3.0 * y + uNow * 0.64)));
    float heat;
    if (target.w < 1.5) {
        ink = mix(ice, mix(violet, gold, smoothstep(0.4, 1.4, x-y)), 0.42 + 0.35 * sin(x*3.0+y*2.0+uNow*0.56));
        heat = 1.46;
    } else if (target.w < 2.5) heat = 0.7;
    else if (target.w < 3.5) heat = 0.25;
    else if (target.w < 4.5) { ink = ice; heat = 0.87; }
    else if (target.w < 5.5) { ink = vec3(0.84,0.95,1.0); heat = 1.85 + uFly; }
    else if (target.w < 6.5) { ink = vec3(0.04,1.0,0.74); heat = 1.9; }
    else {
        float trail = y - 0.22 * sin(x*2.1+0.6+uNow*0.47) - 0.095*x;
        float ribbon = exp(-pow(abs(trail)*8.0, 1.3));
        float curl = exp(-abs(y+0.24+0.17*sin(x*2.8+uNow*0.4))*12.0);
        ink = mix(mix(blue,ice,ribbon), side > 0.5 ? gold : violet, curl*0.9);
        heat = (0.23 + 1.06*ribbon + 0.9*curl) * (0.55 + seed.w*0.7);
        if (side > 0.5) heat *= 0.56 + uFly*0.5;
    }
    vec3 pigment = uPaper ? mix(vec3(0.97), ink * 0.56, min(heat, 1.0)) : ink * heat;
    vColor = mix(vColor, pigment, solid);
    vFocus = mix(vFocus, 0.92 - loose*0.32, solid);
    vAO = mix(vAO, 0.85, solid);
    vGlow = mix(vGlow, 1.2 + wave, solid);
    vForm = mix(vForm, 0.82, solid);
    gl_PointSize = mix(gl_PointSize, uPointScale/uCameraDistance * (0.65 + 0.43*seed.w), solid);
`;
