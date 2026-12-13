// 自定义后期管线：
//   1. G-Buffer 预渲染（视空间法线 + 反射率 + 深度）
//   2. 主场景渲染（HDR, MSAA）
//   3. SSR 屏幕空间反射
//   4. SSAO 屏幕空间环境遮蔽
//   5. 体积光线步进：臭气体积云 + 顶光丁达尔光柱（带光源空间阴影）
//   6. 合成：反射/遮蔽/体积/纯白背景/色调映射
import * as THREE from 'three';

const VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0., 1.); }`;

const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler3D;
in vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 proj, invProj;
uniform float near, far;
float viewZ(float d){ return (near * far) / ((far - near) * d - far); }
vec3 viewPos(vec2 uv, float d){ vec4 v = invProj * vec4(uv * 2. - 1., d * 2. - 1., 1.); return v.xyz / v.w; }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

// ------------------------------------------------------------------ SSR
const SSR_FRAG = COMMON + /* glsl */ `
uniform sampler2D tColor, tNormal;
uniform vec2 res;
uniform float maxDist, thickness, frame;
out vec4 fragColor;
void main(){
  vec4 nr = texture(tNormal, vUv);
  float refl = nr.a;
  float d = texture(tDepth, vUv).r;
  if (refl < 0.005 || d >= 1.0) { fragColor = vec4(0.); return; }
  vec3 P = viewPos(vUv, d);
  vec3 N = normalize(nr.xyz);
  vec3 V = normalize(P);
  vec3 R = normalize(reflect(V, N));
  float len = maxDist;
  if (P.z + R.z * len > -near) len = (-near * 1.01 - P.z) / R.z;
  vec3 P0 = P + N * 0.004;
  vec3 E = P0 + R * len;
  vec4 H0 = proj * vec4(P0, 1.), H1 = proj * vec4(E, 1.);
  float k0 = 1. / H0.w, k1 = 1. / H1.w;
  vec2 S0 = H0.xy * k0 * 0.5 + 0.5, S1 = H1.xy * k1 * 0.5 + 0.5;
  // 将终点裁剪到屏幕内
  vec2 dS = S1 - S0;
  float tc = 1.;
  if (S1.x > 1.) tc = min(tc, (1. - S0.x) / dS.x);
  if (S1.x < 0.) tc = min(tc, (0. - S0.x) / dS.x);
  if (S1.y > 1.) tc = min(tc, (1. - S0.y) / dS.y);
  if (S1.y < 0.) tc = min(tc, (0. - S0.y) / dS.y);
  tc = clamp(tc, 0., 1.);
  float pixLen = length(dS * res) * tc;
  const int STEPS = 96;
  float jitter = ign(gl_FragCoord.xy + frame * 7.13);
  float prevT = 0.;
  float prevDz = -1.;
  float hitT = -1.;
  for (int i = 1; i <= STEPS; i++) {
    float t = ((float(i) - 1. + jitter) / float(STEPS));
    t = t * tc;
    vec2 S = mix(S0, S1, t);
    float k = mix(k0, k1, t);
    float rayZ = mix(P0.z * k0, E.z * k1, t) / k;
    float sd = texture(tDepth, S).r;
    if (sd >= 1.0) { prevT = t; prevDz = -1.; continue; }
    float sceneZ = viewZ(sd);
    float dz = sceneZ - rayZ;
    // 命中点必须位于反射面"上方"，否则是反射面自身（地面自相交）
    float above = dot(viewPos(S, sd) - P, N);
    // 命中条件：射线在两步之间从表面前方穿到后方（穿越检测），或落在薄厚度内
    bool crossed = prevDz <= 0. && dz < 0.6;
    if (dz > 0. && (crossed || dz < thickness + abs(rayZ) * 0.006) && above > 0.012) {
      // 二分细化
      float a = prevT, b = t;
      for (int j = 0; j < 6; j++) {
        float m = 0.5 * (a + b);
        vec2 Sm = mix(S0, S1, m);
        float km = mix(k0, k1, m);
        float rz = mix(P0.z * k0, E.z * k1, m) / km;
        if (viewZ(texture(tDepth, Sm).r) - rz > 0.) b = m; else a = m;
      }
      hitT = b;
      break;
    }
    prevT = t;
    prevDz = above > 0.012 ? dz : -1.;
  }
  if (hitT < 0.) { fragColor = vec4(0.); return; }
  // 把命中点沿射线再推进约 2.5 像素，避免落在轮廓边缘（MSAA 解析后的颜色是物体与背景的混合）
  float tIn = min(hitT + 2.5 / max(pixLen, 1.) * tc, tc);
  vec2 hs = mix(S0, S1, tIn);
  vec3 col = texture(tColor, hs).rgb;
  float sdh = texture(tDepth, hs).r;
  if (sdh >= 1.0) { hs = mix(S0, S1, hitT); col = texture(tColor, hs).rgb; }
  // 射线从物体背后穿过（屏幕上看不到的底面）时，底面处于阴影中
  float kh = mix(P0.z * k0, E.z * k1, hitT) / mix(k0, k1, hitT);
  float behind = viewZ(texture(tDepth, mix(S0, S1, hitT)).r) - kh;
  col *= mix(1., 0.35, smoothstep(0.02, 0.15, behind));
  vec2 e = smoothstep(0., 0.08, hs) * (1. - smoothstep(0.92, 1., hs));
  float conf = e.x * e.y * (1. - smoothstep(0.5, 1.0, hitT / max(tc, 1e-4)));
  // 反射到朝向相机背面的命中点无效
  vec3 hn = texture(tNormal, hs).xyz;
  if (dot(hn, R) > 0.3) conf *= 0.;
  fragColor = vec4(col, conf * refl);
}`;

// ------------------------------------------------------------------ SSAO
const AO_FRAG = COMMON + /* glsl */ `
uniform sampler2D tNormal;
uniform vec3 kernel[16];
uniform float radius, frame;
out vec4 fragColor;
void main(){
  float d = texture(tDepth, vUv).r;
  vec3 N = texture(tNormal, vUv).xyz;
  if (d >= 1. || dot(N, N) < 0.1) { fragColor = vec4(1.); return; }
  N = normalize(N);
  vec3 P = viewPos(vUv, d);
  float a = ign(gl_FragCoord.xy + frame * 3.7) * 6.2831853;
  vec3 rv = vec3(cos(a), sin(a), 0.);
  vec3 T = normalize(rv - N * dot(rv, N));
  vec3 B = cross(N, T);
  mat3 TBN = mat3(T, B, N);
  float occ = 0.;
  for (int i = 0; i < 16; i++) {
    vec3 sp = P + TBN * kernel[i] * radius;
    vec4 c = proj * vec4(sp, 1.);
    vec2 suv = c.xy / c.w * 0.5 + 0.5;
    float sd = texture(tDepth, suv).r;
    float sz = viewZ(sd);
    float range = smoothstep(0., 1., radius / abs(P.z - sz));
    occ += (sz >= sp.z + 0.008 ? 1. : 0.) * range;
  }
  float ao = 1. - occ / 16.;
  fragColor = vec4(vec3(ao), 1.);
}`;

// ------------------------------------------------------------------ 体积
const VOL_FRAG = COMMON + /* glsl */ `
uniform mat4 camWorld;
uniform vec3 camPos;
uniform float time, frame;
uniform vec3 lightPos, lightDir, lightColor;
uniform float cosOuter, cosInner;
uniform mat4 lightVP;
uniform sampler2D tLightDepth;
uniform sampler3D tNoise;
uniform vec3 boxMin, boxMax;
uniform float hazeDensity, stinkDensity, poopTop, ambient;
uniform vec3 stinkScatter, stinkAbsorb;
uniform int steps;
layout(location = 0) out vec4 oScatter;
layout(location = 1) out vec4 oTrans;

vec2 box(vec3 ro, vec3 rd){
  vec3 inv = 1. / rd;
  vec3 t0 = (boxMin - ro) * inv, t1 = (boxMax - ro) * inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  return vec2(max(max(tmin.x, tmin.y), tmin.z), min(min(tmax.x, tmax.y), tmax.z));
}
float shadowAt(vec3 p){
  vec4 c = lightVP * vec4(p, 1.);
  vec3 n = c.xyz / c.w;
  vec2 uv = n.xy * 0.5 + 0.5;
  if (any(lessThan(uv, vec2(0.))) || any(greaterThan(uv, vec2(1.)))) return 1.;
  float z = n.z * 0.5 + 0.5;
  float s = 0.;
  vec2 tx = vec2(1. / 1024.);
  s += step(z - 0.0004, texture(tLightDepth, uv + tx * vec2(-1.5, -0.5)).r);
  s += step(z - 0.0004, texture(tLightDepth, uv + tx * vec2( 0.5, -1.5)).r);
  s += step(z - 0.0004, texture(tLightDepth, uv + tx * vec2(-0.5,  1.5)).r);
  s += step(z - 0.0004, texture(tLightDepth, uv + tx * vec2( 1.5,  0.5)).r);
  return s * 0.25;
}
float stink(vec3 p){
  float y = p.y;
  if (y < 0. || y > 3.4) return 0.;
  // 羽流中心线随高度摆动漂移
  vec2 drift = vec2(sin(y * 1.4 - time * 0.27) + 0.5 * sin(y * 3.1 - time * 0.5), cos(y * 1.1 - time * 0.21)) * 0.10 * y;
  vec2 xz = p.xz - drift;
  float r = length(xz);
  float w = 0.20 + 0.22 * y;
  float plume = exp(-r * r / (w * w)) * smoothstep(poopTop * 0.95, poopTop * 1.5, y) * (1. - smoothstep(1.5, 3.3, y));
  float ground = exp(-r * r / 0.9) * exp(-y * 6.) * 0.15;           // 贴着大便表面的一层
  float env = plume + ground;
  if (env < 0.02) return 0.;
  float ang = y * 2.2 - time * 0.4;
  float ca = cos(ang), sa = sin(ang);
  vec3 q = vec3(mat2(ca, -sa, sa, ca) * xz, y - time * 0.24);
  float n1 = texture(tNoise, q * vec3(0.55, 0.55, 0.28) + vec3(0.0, 0.0, -time * 0.03)).r;
  float n2 = texture(tNoise, q * 1.4 + vec3(time * 0.05, -time * 0.07, 0.)).g;
  float n = n1 * 0.8 + n2 * 0.36;
  float dens = smoothstep(0.46, 0.78, n);
  return dens * env;
}
float haze(vec3 p){
  return texture(tNoise, p * 0.32 + vec3(time * 0.006, time * 0.004, 0.)).r;
}
float hg(float c, float g){ float g2 = g * g; return (1. - g2) / (12.566371 * pow(1. + g2 - 2. * g * c, 1.5)); }

void main(){
  float d = texture(tDepth, vUv).r;
  vec3 vp = viewPos(vUv, min(d, 0.999999));
  vec3 wp = (camWorld * vec4(vp, 1.)).xyz;
  vec3 ro = camPos;
  vec3 rd = normalize(wp - ro);
  float tScene = d >= 1. ? 1e5 : length(wp - ro);
  vec2 tb = box(ro, rd);
  float t0 = max(tb.x, 0.), t1 = min(tb.y, tScene);
  if (t1 <= t0) { oScatter = vec4(0.); oTrans = vec4(1.); return; }
  float dt = (t1 - t0) / float(steps);
  float jit = ign(gl_FragCoord.xy + mod(frame, 64.) * 5.588);
  vec3 T = vec3(1.), S = vec3(0.);
  for (int i = 0; i < 128; i++) {
    if (i >= steps) break;
    vec3 p = ro + rd * (t0 + (float(i) + jit) * dt);
    vec3 L = p - lightPos;
    float ld = length(L);
    L /= ld;
    float cone = smoothstep(cosOuter, cosInner, dot(L, lightDir));
    float ds = stink(p) * stinkDensity;
    float dh = cone > 0. ? smoothstep(0.25, 0.85, haze(p)) * hazeDensity * cone : 0.;
    if (ds + dh < 1e-5) continue;
    float vis = 0.;
    if (cone > 0.) {
      vis = shadowAt(p) * cone;
      if (ds > 0.002 && vis > 0.) {
        // 向光源方向少量步进：体积云自阴影
        float od = 0.;
        for (int k = 1; k <= 3; k++) od += stink(p - L * 0.12 * float(k));
        vis *= exp(-od * 0.12 * stinkDensity * 1.2);
      }
    }
    float cth = dot(L, -rd);
    vec3 Lsun = lightColor / (ld * ld) * vis;
    vec3 sigS = vec3(dh) + ds * stinkScatter;
    vec3 sigE = vec3(dh) + ds * (stinkScatter + stinkAbsorb);
    vec3 inHaze = Lsun * mix(hg(cth, 0.6), 0.0796, 0.4) * dh;
    // 白色影棚里各向同性的环境光：对相函数积分后约等于环境辐亮度本身
    vec3 inStink = (Lsun * mix(hg(cth, 0.55), hg(cth, -0.2), 0.3) + vec3(ambient) * 0.75) * ds * stinkScatter;
    vec3 Lin = inHaze + inStink;
    vec3 tr = exp(-sigE * dt);
    S += T * (Lin - Lin * tr) / max(sigE, vec3(1e-5));
    T *= tr;
  }
  oScatter = vec4(S, 1.);
  oTrans = vec4(T, 1.);
}`;

// ------------------------------------------------------------------ 合成
const COMP_FRAG = COMMON + /* glsl */ `
uniform sampler2D tColor, tNormal, tSSR, tAO, tScatter, tTrans;
uniform mat4 camWorld;
uniform vec2 res, halfTexel;
uniform float debugView;
uniform float exposure, ssrStrength, aoStrength, bgLevel, envLevel, fogStart, fogEnd, useSSR, useAO, useVol, shoulder;
out vec4 fragColor;
vec3 aces(vec3 x){ return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0., 1.); }
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
void main(){
  float d = texture(tDepth, vUv).r;
  vec3 bg = vec3(bgLevel);
  vec3 col;
  float lz = 0.;
  if (d >= 1.) {
    col = bg;
  } else {
    col = texture(tColor, vUv).rgb * exposure;
    vec3 P = viewPos(vUv, d);
    lz = P.z;
    vec3 N = normalize(texture(tNormal, vUv).xyz);
    // 双边模糊 AO
    if (useAO > 0.5) {
      float s = 0., w = 0.;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 o = vec2(x, y) * halfTexel * 1.5;
        float z = viewZ(texture(tDepth, vUv + o).r);
        float ww = exp(-abs(z - P.z) * 30.) * (x == 0 && y == 0 ? 2. : 1.);
        s += texture(tAO, vUv + o).r * ww; w += ww;
      }
      float ao = s / max(w, 1e-4);
      col *= mix(1., ao, aoStrength);
    }
    // SSR：用屏幕空间命中结果替换环境反射中的白色部分（Fresnel 加权）
    if (useSSR > 0.5) {
      vec4 r = texture(tSSR, vUv);
      vec4 r1 = texture(tSSR, vUv + vec2(1.5, 0.) / res), r2 = texture(tSSR, vUv - vec2(1.5, 0.) / res);
      vec4 r3 = texture(tSSR, vUv + vec2(0., 1.5) / res), r4 = texture(tSSR, vUv - vec2(0., 1.5) / res);
      vec4 rs = (r * 2. + r1 + r2 + r3 + r4) / 6.;
      vec3 V = normalize(-P);
      float F = 0.03 + 0.97 * pow(1. - clamp(dot(N, V), 0., 1.), 5.);
      float k = clamp(rs.a * F * ssrStrength, 0., 1.);
      vec3 rc = (r.a > 1e-4 ? r.rgb * 2. : vec3(0.)) + (r1.a > 1e-4 ? r1.rgb : vec3(0.)) + (r2.a > 1e-4 ? r2.rgb : vec3(0.)) + (r3.a > 1e-4 ? r3.rgb : vec3(0.)) + (r4.a > 1e-4 ? r4.rgb : vec3(0.));
      float cnt = (r.a > 1e-4 ? 2. : 0.) + (r1.a > 1e-4 ? 1. : 0.) + (r2.a > 1e-4 ? 1. : 0.) + (r3.a > 1e-4 ? 1. : 0.) + (r4.a > 1e-4 ? 1. : 0.);
      rc /= max(cnt, 1.);
      col = max(col + k * (rc * exposure - vec3(envLevel)), vec3(0.));
    }
    // 远处地面渐隐到纯白背景（无限影棚效果）
    vec3 W = (camWorld * vec4(P, 1.)).xyz;
    float fr = length(W.xz);
    col = mix(col, bg, smoothstep(fogStart, fogEnd, fr));
  }
  // 体积（半分辨率 → 深度感知上采样）
  if (useVol > 0.5) {
    vec3 S = vec3(0.), Tt = vec3(0.);
    float wsum = 0.;
    float cz = d >= 1. ? -1e4 : lz;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(x, y) * halfTexel;
      float sd = texture(tDepth, vUv + o * 1.0).r;
      float z = sd >= 1. ? -1e4 : viewZ(sd);
      float ww = exp(-abs(z - cz) * 4.) * (1. / (1. + float(x * x + y * y)));
      S += texture(tScatter, vUv + o).rgb * ww;
      Tt += texture(tTrans, vUv + o).rgb * ww;
      wsum += ww;
    }
    S /= max(wsum, 1e-4); Tt /= max(wsum, 1e-4);
    if (wsum < 1e-3) { S = texture(tScatter, vUv).rgb; Tt = texture(tTrans, vUv).rgb; }
    col = col * Tt + S * exposure;
  }
  // 以背景亮度为白点的 ACES 色调映射：背景恰好映射为纯白
  vec3 m = aces(col * shoulder) / aces(bg * shoulder);
  m = clamp(m, 0., 1.);
  vec3 o = toSRGB(m);
  if (debugView > 0.5) { vec4 r = texture(tSSR, vUv); o = debugView < 1.5 ? vec3(r.a * 3.) : (debugView < 2.5 ? r.rgb : (debugView < 3.5 ? texture(tNormal, vUv).xyz * 0.5 + 0.5 : (debugView < 4.5 ? texture(tTrans, vUv).rgb : texture(tScatter, vUv).rgb * 4.))); }
  o += (ign(gl_FragCoord.xy) - 0.5) / 255.;
  fragColor = vec4(o, 1.);
}`;

function fsMat(frag, uniforms, extra = {}) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: frag, uniforms,
    depthTest: false, depthWrite: false, ...extra,
  });
}

// --------------------------------------------- 3D 平铺噪声（Perlin-Worley），CPU 生成
function makeNoise3D(N = 64) {
  const data = new Uint8Array(N * N * N * 4);
  const rnd = (x, y, z, s) => {
    let h = (x * 73856093) ^ (y * 19349663) ^ (z * 83492791) ^ (s * 2654435761);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const value = (x, y, z, per, s) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const f = (t) => t * t * (3 - 2 * t);
    const xf = f(x - xi), yf = f(y - yi), zf = f(z - zi);
    const m = (v) => ((v % per) + per) % per;
    const c = (i, j, k) => rnd(m(xi + i), m(yi + j), m(zi + k), s);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
      l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf), zf);
  };
  const worley = (x, y, z, per, s) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let best = 9;
    const m = (v) => ((v % per) + per) % per;
    for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = xi + i, cy = yi + j, cz = zi + k;
      const ox = rnd(m(cx), m(cy), m(cz), s), oy = rnd(m(cx), m(cy), m(cz), s + 7), oz = rnd(m(cx), m(cy), m(cz), s + 13);
      const dx = cx + ox - x, dy = cy + oy - y, dz = cz + oz - z;
      best = Math.min(best, dx * dx + dy * dy + dz * dz);
    }
    return Math.min(1, Math.sqrt(best));
  };
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N, w = z / N;
    let pv = 0, a = 0.5, f = 4;
    for (let o = 0; o < 4; o++) { pv += a * value(u * f, v * f, w * f, f, o); a *= 0.5; f *= 2; }
    const w1 = 1 - worley(u * 4, v * 4, w * 4, 4, 11);
    const w2 = 1 - worley(u * 8, v * 8, w * 8, 8, 23);
    const w3 = 1 - worley(u * 16, v * 16, w * 16, 16, 37);
    const wf = w1 * 0.625 + w2 * 0.25 + w3 * 0.125;
    const pw = Math.min(1, Math.max(0, pv / 0.9375 * 0.55 + wf * 0.6 - 0.1));
    const i = ((z * N + y) * N + x) * 4;
    data[i] = pw * 255;
    data[i + 1] = (w2 * 0.6 + w3 * 0.4) * 255;
    data[i + 2] = pv / 0.9375 * 255;
    data[i + 3] = 255;
  }
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RGBAFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export class PostPipeline {
  constructor(renderer, scene, camera, { spot, poopTop }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.spot = spot;
    this.frame = 0;
    this.params = {
      exposure: 0.6, ssr: true, ssrStrength: 2.2, ao: true, aoStrength: 0.85, volumetric: true,
      stinkDensity: 5.0, hazeDensity: 0.14, bgLevel: 1.0, volSteps: 48,
    };

    const quadGeo = new THREE.BufferGeometry();
    quadGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(quadGeo);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const hf = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.gbuffer = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
    });
    this.colorRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.ssrRT = new THREE.WebGLRenderTarget(1, 1, hf);
    this.aoRT = new THREE.WebGLRenderTarget(1, 1, { ...hf, type: THREE.UnsignedByteType });
    this.volRT = new THREE.WebGLRenderTarget(1, 1, { ...hf, count: 2 });

    // 光源深度图（用于体积光阴影）
    this.lightCam = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(spot.angle) * 2 + 4, 1, 1, 16);
    this.lightRT = new THREE.WebGLRenderTarget(1024, 1024, { depthTexture: new THREE.DepthTexture(1024, 1024, THREE.FloatType), depthBuffer: true });
    this.lightRT.depthTexture.minFilter = this.lightRT.depthTexture.magFilter = THREE.NearestFilter;

    const kernel = [];
    for (let i = 0; i < 16; i++) {
      const v = new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 0.85 + 0.15).normalize();
      let s = i / 16; s = 0.1 + 0.9 * s * s;
      kernel.push(v.multiplyScalar(s * (0.4 + 0.6 * Math.random())));
    }

    const cam = camera;
    const common = () => ({
      tDepth: { value: this.gbuffer.depthTexture },
      proj: { value: cam.projectionMatrix }, invProj: { value: cam.projectionMatrixInverse },
      near: { value: cam.near }, far: { value: cam.far },
    });
    this.ssrMat = fsMat(SSR_FRAG, {
      ...common(), tColor: { value: this.colorRT.texture }, tNormal: { value: this.gbuffer.texture },
      res: { value: new THREE.Vector2() }, maxDist: { value: 3.5 }, thickness: { value: 0.035 }, frame: { value: 0 },
    });
    this.aoMat = fsMat(AO_FRAG, {
      ...common(), tNormal: { value: this.gbuffer.texture }, kernel: { value: kernel }, radius: { value: 0.22 }, frame: { value: 0 },
    });
    this.noise3D = makeNoise3D(64);
    this.volMat = fsMat(VOL_FRAG, {
      ...common(), camWorld: { value: cam.matrixWorld }, camPos: { value: new THREE.Vector3() },
      time: { value: 0 }, frame: { value: 0 },
      lightPos: { value: new THREE.Vector3() }, lightDir: { value: new THREE.Vector3() }, lightColor: { value: new THREE.Vector3() },
      cosOuter: { value: 0 }, cosInner: { value: 0 },
      lightVP: { value: new THREE.Matrix4() }, tLightDepth: { value: this.lightRT.depthTexture },
      tNoise: { value: this.noise3D },
      boxMin: { value: new THREE.Vector3(-2.8, 0, -2.8) }, boxMax: { value: new THREE.Vector3(2.8, 4.0, 2.8) },
      hazeDensity: { value: 0 }, stinkDensity: { value: 0 }, poopTop: { value: poopTop }, ambient: { value: 1.0 },
      stinkScatter: { value: new THREE.Vector3(0.50, 0.56, 0.22) }, stinkAbsorb: { value: new THREE.Vector3(0.30, 0.24, 0.66) },
      steps: { value: 48 },
    });
    this.compMat = fsMat(COMP_FRAG, {
      ...common(), tColor: { value: this.colorRT.texture }, tNormal: { value: this.gbuffer.texture },
      tSSR: { value: this.ssrRT.texture }, tAO: { value: this.aoRT.texture },
      tScatter: { value: this.volRT.textures[0] }, tTrans: { value: this.volRT.textures[1] },
      camWorld: { value: cam.matrixWorld }, res: { value: new THREE.Vector2() }, halfTexel: { value: new THREE.Vector2() },
      exposure: { value: 1 }, ssrStrength: { value: 1 }, aoStrength: { value: 1 }, bgLevel: { value: 1 }, envLevel: { value: 1 },
      debugView: { value: 0 }, fogStart: { value: 5.5 }, fogEnd: { value: 14 }, useSSR: { value: 1 }, useAO: { value: 1 }, useVol: { value: 1 }, shoulder: { value: 1.6 },
    });
    this._gbHidden = [];
  }

  setSize(w, h) {
    this.w = w; this.h = h;
    this.gbuffer.setSize(w, h);
    this.colorRT.setSize(w, h);
    this.ssrRT.setSize(w, h);
    const hw = Math.max(1, Math.floor(w / 2)), hh = Math.max(1, Math.floor(h / 2));
    this.aoRT.setSize(hw, hh);
    this.volRT.setSize(hw, hh);
    this.ssrMat.uniforms.res.value.set(w, h);
    this.compMat.uniforms.res.value.set(w, h);
    this.compMat.uniforms.halfTexel.value.set(1 / hw, 1 / hh);
  }

  // 渲染光源空间深度（只渲染层 2：大便）
  renderLightDepth(depthMaterial) {
    const { renderer, scene, spot, lightCam } = this;
    lightCam.position.copy(spot.position);
    lightCam.lookAt(spot.target.position);
    lightCam.updateMatrixWorld();
    lightCam.layers.set(2);
    const prevOverride = scene.overrideMaterial, prevBg = scene.background;
    scene.overrideMaterial = depthMaterial;
    scene.background = null;
    renderer.setRenderTarget(this.lightRT);
    renderer.clear();
    renderer.render(scene, lightCam);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;
    renderer.setRenderTarget(null);
    this.volMat.uniforms.lightVP.value.multiplyMatrices(lightCam.projectionMatrix, lightCam.matrixWorldInverse);
  }

  _blit(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  render(time) {
    const { renderer, scene, camera, params } = this;
    this.frame++;
    camera.updateMatrixWorld();
    renderer.setClearColor(0x000000, 0);

    // 1. G-Buffer：替换为法线/反射率材质
    const swapped = [];
    scene.traverseVisible((o) => {
      if (o.isPoints || o.isSprite || o.userData.gbuffer === false) { o.visible = false; swapped.push([o, null]); return; }
      if (o.isMesh) { swapped.push([o, o.material]); o.material = o.userData.gbufMat || PostPipeline.defaultGB; }
    });
    renderer.setRenderTarget(this.gbuffer);
    renderer.clear();
    renderer.render(scene, camera);
    for (const [o, m] of swapped) { if (m === null) o.visible = true; else o.material = m; }

    // 2. 主渲染
    renderer.setRenderTarget(this.colorRT);
    renderer.clear();
    renderer.render(scene, camera);

    // 3. SSR
    if (params.ssr) {
      this.ssrMat.uniforms.frame.value = this.frame;
      this._blit(this.ssrMat, this.ssrRT);
    }
    // 4. SSAO
    if (params.ao) {
      this.aoMat.uniforms.frame.value = this.frame;
      this._blit(this.aoMat, this.aoRT);
    }
    // 5. 体积
    if (params.volumetric) {
      const u = this.volMat.uniforms;
      u.time.value = time; u.frame.value = this.frame;
      u.camPos.value.copy(camera.position);
      const sp = this.spot;
      u.lightPos.value.copy(sp.position);
      u.lightDir.value.subVectors(sp.target.position, sp.position).normalize();
      u.lightColor.value.set(sp.color.r, sp.color.g, sp.color.b).multiplyScalar(sp.intensity);
      u.cosOuter.value = Math.cos(sp.angle);
      u.cosInner.value = Math.cos(sp.angle * (1 - sp.penumbra));
      u.stinkDensity.value = params.stinkDensity;
      u.hazeDensity.value = params.hazeDensity;
      u.ambient.value = scene.environmentIntensity ?? 1;
      u.steps.value = params.volSteps;
      this._blit(this.volMat, this.volRT);
    }
    // 6. 合成
    const c = this.compMat.uniforms;
    c.exposure.value = params.exposure;
    c.ssrStrength.value = params.ssrStrength;
    c.aoStrength.value = params.aoStrength;
    c.bgLevel.value = params.bgLevel;
    c.envLevel.value = (scene.environmentIntensity ?? 1) * params.exposure;
    c.useSSR.value = params.ssr ? 1 : 0;
    c.useAO.value = params.ao ? 1 : 0;
    c.useVol.value = params.volumetric ? 1 : 0;
    this._blit(this.compMat, null);
  }
}

// G-Buffer 材质工厂：基于 MeshNormalMaterial（支持法线贴图与置换，保证与主渲染几何一致），
// 并把反射率写入 alpha 通道
export function makeGBufferMaterial({ normalMap = null, normalScale = new THREE.Vector2(1, 1), displacementMap = null, displacementScale = 0, displacementBias = 0, reflMap = null, reflScale = 0, side = THREE.FrontSide } = {}) {
  const m = new THREE.MeshNormalMaterial({ normalMap, normalScale, displacementMap, displacementScale, displacementBias, side });
  const useMap = !!(reflMap && normalMap);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.reflMap = { value: reflMap };
    sh.uniforms.reflScale = { value: reflScale };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <normalmap_pars_fragment>', '#include <normalmap_pars_fragment>\nuniform sampler2D reflMap;\nuniform float reflScale;')
      .replace('gl_FragColor = vec4( normalize( normal ) * 0.5 + 0.5, diffuseColor.a );',
        `float refl = reflScale;\n${useMap ? 'refl *= texture2D( reflMap, vNormalMapUv ).r;' : ''}\ngl_FragColor = vec4( normalize( normal ), refl );\nreturn;`);
  };
  m.customProgramCacheKey = () => `gb-${useMap ? 1 : 0}`;
  return m;
}
PostPipeline.defaultGB = makeGBufferMaterial();
