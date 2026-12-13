// GPU 程序化贴图生成器：在 WebGL 渲染目标里逐块(tile)绘制 4K 贴图。
// 所有贴图（颜色/法线/粗糙度/金属度/AO/高度）都由下列着色器即时计算，不使用任何外部图片。
import * as THREE from 'three';
import { NOISE_GLSL } from './noise.glsl.js';

export const FLOOR_SIZE = 10; // 地面贴图覆盖的世界尺寸（以大便为中心 10x10）

const VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0., 1.); }`;

const HEAD = /* glsl */ `
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
${NOISE_GLSL}
`;

// ---------------------------------------------------------------- 大便表面
// data: R=高度  G=裂纹  B=纤维/颗粒  A=湿润度   （周期性、可无缝平铺）
const POOP_DATA = HEAD + /* glsl */ `
void main(){
  vec2 p = vUv;
  vec2 w = vec2(pfbm(p * 4., vec2(4.), 4), pfbm(p * 4. + vec2(5.2, 1.3), vec2(4.), 4));
  vec2 pw = p + w * 0.035;

  // 大尺度起伏、团块
  float lumps = pfbm(pw * 3., vec2(3.), 6);
  // 挤出时形成的纵向纹理（沿长度方向的条纹）
  float stri = pnoise(vec2(pw.x * 4., pw.y * 40.), vec2(4., 40.)) * 0.55
             + pnoise(vec2(pw.x * 8., pw.y * 90.), vec2(8., 90.)) * 0.25
             + pnoise(vec2(pw.x * 16., pw.y * 170.), vec2(16., 170.)) * 0.12;
  // 表面干裂
  vec3 v1 = pvoronoi(pw * 6. + w * 0.8, vec2(6.));
  vec3 v2 = pvoronoi(pw * 15. + w * 1.5, vec2(15.));
  float c1 = 1. - smoothstep(0.0, 0.055, v1.y - v1.x);
  float c2 = 1. - smoothstep(0.0, 0.07, v2.y - v2.x);
  float crackMask = smoothstep(0.02, 0.35, pfbm(p * 2. + vec2(0.31, 0.77), vec2(2.), 4));
  float crack = max(c1, c2 * 0.6) * crackMask;
  // 气孔：稀疏、大小不一
  vec3 pv = pvoronoi(p * 40. + w * 2., vec2(40.));
  float pit = (1. - smoothstep(0.02, 0.12 + 0.12 * fract(pv.z * 7.3), pv.x)) * step(0.93, pv.z);
  // 未消化的纤维 / 颗粒：沿随机方向拉长的细丝，稀疏分布
  vec3 sv = pvoronoi(p * 16. + w * 1.5, vec2(16.));
  vec2 cell = floor(p * 16. + w * 1.5);
  float ang = hash12(mod(cell, 16.) + 3.3) * 3.14159;
  vec2 lp = fract(p * 16. + w * 1.5) - 0.5;
  lp = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * lp;
  float fib = (1. - smoothstep(0.015, 0.045, abs(lp.y + 0.05 * sin(lp.x * 18.)))) * (1. - smoothstep(0.12, 0.3, abs(lp.x)));
  float seed = (1. - smoothstep(0.05, 0.1, sv.x)) * step(0.975, sv.z);
  float speck = max(fib * step(0.88, hash12(mod(cell, 16.) + 9.1)), seed);
  // 细颗粒
  float grain = pfbm(p * 96., vec2(96.), 3);

  float h = 0.5 + lumps * 0.24 + stri * 0.075 + grain * 0.03
          - c1 * crackMask * 0.2 - c2 * crackMask * 0.09 - pit * 0.06 + speck * 0.05;
  float wet = smoothstep(-0.15, 0.35, pfbm(p * 3. + vec2(0.37, 0.11), vec2(3.), 5)) * (1. - crackMask * 0.6);
  fragColor = vec4(h, crack, speck, wet);
}`;

const POOP_NORMAL = HEAD + /* glsl */ `
uniform sampler2D tData; uniform float texel; uniform float strength;
float H(vec2 uv){ return texture(tData, uv).r; }
void main(){
  float dx = H(vUv + vec2(texel, 0.)) - H(vUv - vec2(texel, 0.));
  float dy = H(vUv + vec2(0., texel)) - H(vUv - vec2(0., texel));
  vec3 n = normalize(vec3(-dx * strength, -dy * strength, 1.));
  fragColor = vec4(n * 0.5 + 0.5, 1.);
}`;

const POOP_ALBEDO = HEAD + /* glsl */ `
uniform sampler2D tData;
void main(){
  vec4 D = texture(tData, vUv);
  float h = D.r;
  float n1 = pfbm(vUv * 5., vec2(5.), 5);
  float n2 = pfbm(vUv * 18. + 3.1, vec2(18.), 3);
  vec3 dark  = vec3(0.016, 0.0075, 0.0032);
  vec3 mid   = vec3(0.050, 0.024, 0.009);
  vec3 light = vec3(0.105, 0.060, 0.026);
  vec3 col = mix(dark, mid, smoothstep(-0.45, 0.35, n1 + n2 * 0.3));
  col = mix(col, light, smoothstep(0.56, 0.78, h) * 0.65);           // 干燥凸起处偏浅
  col = mix(col, col * vec3(0.82, 0.95, 0.62), smoothstep(0.2, 0.6, pfbm(vUv * 2. + 7.7, vec2(2.), 3)) * 0.6); // 偏绿的胆汁色斑
  col *= mix(1., 0.32, D.g);                                         // 裂缝内部更暗
  col = mix(col, vec3(0.20, 0.13, 0.04), D.b * 0.75);                // 纤维颗粒（偏黄）
  col *= mix(1., 0.72, D.a);                                         // 湿润区域更暗更饱和
  fragColor = vec4(col, 1.);
}`;

// ORM：R=环境遮蔽 G=粗糙度 B=金属度
const POOP_ORM = HEAD + /* glsl */ `
uniform sampler2D tData; uniform float texel;
void main(){
  vec4 D = texture(tData, vUv);
  float h = D.r;
  float avg1 = 0., avg2 = 0.;
  for (int i = 0; i < 12; i++) {
    float a = float(i) / 12. * 6.2831853;
    vec2 o = vec2(cos(a), sin(a));
    avg1 += texture(tData, vUv + o * texel * 6.).r;
    avg2 += texture(tData, vUv + o * texel * 22.).r;
  }
  avg1 /= 12.; avg2 /= 12.;
  float cav = clamp((avg1 - h) * 6. + (avg2 - h) * 3., 0., 1.);
  float ao = clamp(1. - cav, 0., 1.) * (1. - D.g * 0.65);
  float rough = mix(0.72, 0.34, D.a);
  rough += smoothstep(0.58, 0.8, h) * 0.14;
  rough = mix(rough, 0.9, D.g);
  rough = mix(rough, 0.42, D.b);
  rough += pfbm(vUv * 40., vec2(40.), 3) * 0.06;
  float metal = clamp(D.a * 0.07 * (0.6 + 0.4 * pfbm(vUv * 8., vec2(8.), 3)) + D.b * 0.04, 0., 1.);
  fragColor = vec4(ao, clamp(rough, 0.05, 1.), metal, 1.);
}`;

// ---------------------------------------------------------------- 地面与水迹
// data: R=水层厚度  G=干燥地面微观高度  B=干涸水渍  A=接触阴影
const FLOOR_DATA = HEAD + /* glsl */ `
uniform float S;
float dropField(vec2 x, float cell, float density, inout float stain){
  vec2 gi = floor(x / cell);
  float best = 0.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = gi + vec2(i, j);
    vec3 h = hash32(g * 1.37 + cell * 17.3);
    vec2 c = (g + 0.12 + 0.76 * h.xy) * cell;
    float rr = length(c);
    float prob = density * (0.12 + 0.88 * exp(-max(rr - 0.8, 0.) / 1.5));
    if (h.z > prob || rr < 0.78) continue;
    float h2 = hash12(g + cell * 3.1), h3 = hash12(g * 2.3 + 7.);
    float rad = cell * mix(0.06, 0.34, h2 * h2 * h2);
    vec2 dir = c / max(rr, 1e-3);
    float el = 1. + 1.6 * h3 * exp(-rr / 2.2);                 // 飞溅液滴沿径向被拉长
    vec2 d = x - c;
    vec2 dl = vec2(dot(d, dir) / el, dot(d, vec2(-dir.y, dir.x)));
    float q = length(dl) / rad + gnoise(d / rad * 1.3 + h.xy * 31.) * 0.18;
    if (h3 < 0.3) stain = max(stain, exp(-pow((q - 0.92) / 0.08, 2.)) * 0.8 + (1. - smoothstep(0.7, 1., q)) * 0.15);
    else best = max(best, sqrt(max(0., 1. - q * q)));
  }
  return best;
}
void main(){
  vec2 x = (vUv - 0.5) * S;
  float r = length(x);
  // 地面的低频不平整：水会汇集在低洼处
  float H = fbm(x * 0.33 + 4.7, 5);
  vec2 wp = x + vec2(fbm(x * 0.9, 4), fbm(x * 0.9 + 9.1, 4)) * 0.45;
  float spill = 0.62 * exp(-dot(wp - vec2(0.25, 0.15), wp - vec2(0.25, 0.15)) / (2. * 1.45 * 1.45))
              + 0.50 * exp(-dot(wp - vec2(-1.9, 1.15), wp - vec2(-1.9, 1.15)) / (2. * 0.75 * 0.75))
              + 0.45 * exp(-dot(wp - vec2(1.65, -1.45), wp - vec2(1.65, -1.45)) / (2. * 0.62 * 0.62))
              + 0.38 * exp(-dot(wp - vec2(2.35, 1.55), wp - vec2(2.35, 1.55)) / (2. * 0.45 * 0.45))
              + 0.40 * exp(-dot(wp - vec2(-1.05, -2.25), wp - vec2(-1.05, -2.25)) / (2. * 0.55 * 0.55));
  float detail = fbm(wp * 2.2 + 1.3, 5);
  float w = spill - 0.33 - H * 0.22 + detail * 0.085;
  float thick = smoothstep(0.0, 0.07, w) * (0.55 + 0.45 * smoothstep(0.05, 0.4, w));
  // 干涸的水痕（边缘咖啡环效应）
  float stain = exp(-pow((w + 0.045) / 0.018, 2.)) * (0.55 + 0.45 * fbm(x * 7., 3));
  stain += exp(-pow((w + 0.11) / 0.03, 2.)) * 0.35 * smoothstep(-0.2, 0.4, fbm(x * 3., 3));
  // 飞溅水珠（三种尺度，幂律尺寸分布）
  float st2 = 0.;
  float drops = max(max(dropField(x, 0.32, 0.30, st2), dropField(x, 0.15, 0.40, st2)), dropField(x, 0.065, 0.42, st2));
  thick = max(thick, drops * 0.85);
  stain = max(stain, st2) * (1. - smoothstep(0.02, 0.2, thick));
  // 干燥地面的微观起伏（环氧地坪的橘皮纹）
  float micro = fbm(x * 9., 4) * 0.6 + fbm(x * 55., 3) * 0.4;
  // 边缘渐隐，便于与无限白色背景衔接
  float edge = 1. - smoothstep(S * 0.40, S * 0.48, max(abs(x.x), abs(x.y)));
  thick *= edge; stain *= edge; micro *= edge;
  // 大便底部接触阴影
  float ao = mix(0.12, 1., pow(smoothstep(0.6, 1.05, r + fbm(x * 3., 3) * 0.03), 0.8));
  fragColor = vec4(thick, micro, stain, ao);
}`;

const FLOOR_NORMAL = HEAD + /* glsl */ `
uniform sampler2D tData; uniform float texel; uniform float waterStrength; uniform float microStrength;
void main(){
  vec4 c = texture(tData, vUv);
  vec4 px = texture(tData, vUv + vec2(texel, 0.)), nx = texture(tData, vUv - vec2(texel, 0.));
  vec4 py = texture(tData, vUv + vec2(0., texel)), ny = texture(tData, vUv - vec2(0., texel));
  // 水面：内部平整，边缘有弯月面
  vec3 nw = normalize(vec3(-(px.r - nx.r) * waterStrength, -(py.r - ny.r) * waterStrength, 1.));
  vec3 nd = normalize(vec3(-(px.g - nx.g) * microStrength, -(py.g - ny.g) * microStrength, 1.));
  float wet = smoothstep(0.02, 0.25, c.r);
  vec3 n = normalize(mix(nd, nw, wet));
  fragColor = vec4(n * 0.5 + 0.5, 1.);
}`;

const FLOOR_ALBEDO = HEAD + /* glsl */ `
uniform sampler2D tData; uniform float S;
void main(){
  vec4 D = texture(tData, vUv);
  vec2 x = (vUv - 0.5) * S;
  float r = length(x);
  vec3 col = vec3(0.86, 0.855, 0.84) * (1. + fbm(x * 4., 3) * 0.015);
  float wet = smoothstep(0.0, 0.2, D.r);
  col *= mix(1., 0.70, wet);                                                     // 潮湿变暗
  col = mix(col, col * vec3(0.86, 0.80, 0.70), wet * exp(-r * r / (2. * 1.1 * 1.1)) * 0.8); // 靠近大便的水被染成淡褐色
  col = mix(col, col * vec3(0.84, 0.81, 0.74), clamp(D.b, 0., 1.));              // 干涸水渍
  col *= mix(0.35, 1., D.a);                                                     // 接触阴影
  fragColor = vec4(col, 1.);
}`;

// ORM（地面）：R=水膜(清漆层强度) G=粗糙度 B=金属度
const FLOOR_ORM = HEAD + /* glsl */ `
uniform sampler2D tData; uniform float S;
void main(){
  vec4 D = texture(tData, vUv);
  vec2 x = (vUv - 0.5) * S;
  float wet = smoothstep(0.0, 0.16, D.r);
  float rough = 0.42 + fbm(x * 6., 3) * 0.06 + D.g * 0.04;
  rough = mix(rough, 0.30, clamp(D.b, 0., 1.));
  rough = mix(rough, 0.12, wet);
  fragColor = vec4(wet, rough, 0.0, 1.);
}`;

function makeQuad() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(geo);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  return { scene, mesh, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
}

function makeMat(frag, uniforms = {}) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: frag, uniforms,
    depthTest: false, depthWrite: false,
  });
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

export async function generateTextures(renderer, { size = 4096, poopCirc = 1.3, poopDisp = 0.035, onProgress = () => {} } = {}) {
  const { scene, mesh, camera } = makeQuad();
  const tile = Math.min(1024, size);
  const tilesPerPass = (size / tile) ** 2;
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const passes = 8;
  let done = 0;

  const makeRT = ({ srgb = false, mip = true, half = false, wrap = THREE.RepeatWrapping, s = size } = {}) => {
    const rt = new THREE.WebGLRenderTarget(s, s, {
      type: half ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: false,
      generateMipmaps: mip,
      minFilter: mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
      wrapS: wrap, wrapT: wrap,
    });
    rt.texture.anisotropy = mip ? aniso : 1;
    return rt;
  };

  const prevTarget = renderer.getRenderTarget();
  const run = async (mat, rt, label) => {
    mesh.material = mat;
    const s = rt.width;
    const t = Math.min(tile, s);
    const n = s / t;
    // 分块渲染：避免单次绘制过久导致 GPU 超时，同时可以显示进度
    const genMip = rt.texture.generateMipmaps;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        rt.texture.generateMipmaps = genMip && x === n - 1 && y === n - 1;
        rt.scissor.set(x * t, y * t, t, t);
        rt.scissorTest = true;
        renderer.setRenderTarget(rt);
        renderer.render(scene, camera);
        if (s === size) onProgress((done + (y * n + x + 1) / tilesPerPass) / passes, label);
        await nextFrame();
      }
    }
    rt.scissorTest = false;
    rt.texture.generateMipmaps = genMip;
    if (s === size) done++;
    mat.dispose();
  };

  const texel = 1 / size;

  // ---- 大便
  const poopData = makeRT({ half: true, mip: false });
  await run(makeMat(POOP_DATA), poopData, '大便 · 高度/置换');
  const poopNormal = makeRT();
  // 法线强度与置换幅度在物理上一致：坡度 = Δh * 置换比例 / (2 * 一个像素的世界尺寸)
  await run(makeMat(POOP_NORMAL, { tData: { value: poopData.texture }, texel: { value: texel }, strength: { value: poopDisp / (2 * poopCirc / size) } }), poopNormal, '大便 · 法线');
  const poopAlbedo = makeRT({ srgb: true });
  await run(makeMat(POOP_ALBEDO, { tData: { value: poopData.texture } }), poopAlbedo, '大便 · 颜色');
  const poopORM = makeRT();
  await run(makeMat(POOP_ORM, { tData: { value: poopData.texture }, texel: { value: texel } }), poopORM, '大便 · 遮蔽/粗糙度/金属度');

  // ---- 地面
  const floorData = makeRT({ half: true, mip: false, wrap: THREE.ClampToEdgeWrapping });
  await run(makeMat(FLOOR_DATA, { S: { value: FLOOR_SIZE } }), floorData, '地面 · 水迹分布');
  const ftexel = 1 / size;
  const worldTexel = FLOOR_SIZE / size;
  const floorNormal = makeRT({ wrap: THREE.ClampToEdgeWrapping });
  await run(makeMat(FLOOR_NORMAL, {
    tData: { value: floorData.texture }, texel: { value: ftexel },
    waterStrength: { value: 0.018 / (2 * worldTexel) },   // 水层最大厚度 ~0.018 单位
    microStrength: { value: 0.0009 / (2 * worldTexel) },
  }), floorNormal, '地面 · 法线');
  const floorAlbedo = makeRT({ srgb: true, wrap: THREE.ClampToEdgeWrapping });
  await run(makeMat(FLOOR_ALBEDO, { tData: { value: floorData.texture }, S: { value: FLOOR_SIZE } }), floorAlbedo, '地面 · 颜色');
  const floorORM = makeRT({ wrap: THREE.ClampToEdgeWrapping });
  await run(makeMat(FLOOR_ORM, { tData: { value: floorData.texture }, S: { value: FLOOR_SIZE } }), floorORM, '地面 · 粗糙度/水膜');

  // 低分辨率水迹图回读到 CPU：苍蝇会去水迹处"喝水"
  const small = 128;
  const smallRT = makeRT({ mip: false, s: small, wrap: THREE.ClampToEdgeWrapping });
  mesh.material = makeMat(FLOOR_DATA, { S: { value: FLOOR_SIZE } });
  renderer.setRenderTarget(smallRT);
  renderer.render(scene, camera);
  const px = new Uint8Array(small * small * 4);
  renderer.readRenderTargetPixels(smallRT, 0, 0, small, small, px);
  const water = new Float32Array(small * small);
  for (let i = 0; i < small * small; i++) water[i] = px[i * 4] / 255;
  smallRT.dispose();
  mesh.material.dispose();

  renderer.setRenderTarget(prevTarget);
  floorData.dispose();
  mesh.geometry.dispose();

  const waterAt = (x, z) => {
    // 与地面 UV 一致：u = x/S+0.5, v = -z/S+0.5
    const u = x / FLOOR_SIZE + 0.5, v = -z / FLOOR_SIZE + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
    const ix = Math.min(small - 1, Math.floor(u * small)), iy = Math.min(small - 1, Math.floor(v * small));
    return water[iy * small + ix];
  };

  return {
    poop: { data: poopData.texture, normal: poopNormal.texture, albedo: poopAlbedo.texture, orm: poopORM.texture },
    floor: { normal: floorNormal.texture, albedo: floorAlbedo.texture, orm: floorORM.texture },
    waterAt,
  };
}
