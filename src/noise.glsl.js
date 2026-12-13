// 共享 GLSL 噪声库（全部为程序化生成，无外部素材）
// p* 前缀的函数是"周期性"的，用于生成可无缝平铺的贴图
export const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2  hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec3  hash32(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }

vec2 pgrad(vec2 c, vec2 per){ c = mod(c, per); float a = hash12(c + 0.5) * 6.2831853; return vec2(cos(a), sin(a)); }

// 周期性梯度噪声 (Perlin 型)，输出约 [-1,1]
float pnoise(vec2 p, vec2 per){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6. - 15.) + 10.);
  float a = dot(pgrad(i, per), f);
  float b = dot(pgrad(i + vec2(1, 0), per), f - vec2(1, 0));
  float c = dot(pgrad(i + vec2(0, 1), per), f - vec2(0, 1));
  float d = dot(pgrad(i + vec2(1, 1), per), f - vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.414;
}
float pfbm(vec2 p, vec2 per, int oct){
  float s = 0., a = .5;
  for (int i = 0; i < 9; i++) { if (i >= oct) break; s += a * pnoise(p, per); p *= 2.; per *= 2.; a *= .5; }
  return s;
}
// 周期性 Voronoi：返回 (F1, F2, 细胞随机ID)
vec3 pvoronoi(vec2 p, vec2 per){
  vec2 i = floor(p), f = fract(p);
  float F1 = 8., F2 = 8., id = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y);
    vec2 c = mod(i + g, per);
    vec2 r = g + hash22(c + 0.37) - f;
    float d = dot(r, r);
    if (d < F1) { F2 = F1; F1 = d; id = hash12(c + 11.1); } else if (d < F2) { F2 = d; }
  }
  return vec3(sqrt(F1), sqrt(F2), id);
}
// 非周期版本
float gnoise(vec2 p){ return pnoise(p, vec2(8192.)); }
float fbm(vec2 p, int oct){ return pfbm(p, vec2(8192.), oct); }
`;
