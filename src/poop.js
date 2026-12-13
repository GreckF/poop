// 程序化大便几何体：沿螺旋盘绕的中心线扫掠变截面管道，
// 加入重力下垂、团块、分节褶皱、地面压扁，并烘焙顶点级环境遮蔽。
import * as THREE from 'three';

const TUBE_R = 0.205;
export const POOP_CIRC = 2 * Math.PI * TUBE_R;

// ---- 简单的 3D 值噪声（JS 端，用于几何形变）
function hash3(x, y, z) {
  let h = x * 374761393 + y * 668265263 + z * 2147483647;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}
const fade = (t) => t * t * (3 - 2 * t);
function vnoise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi);
  const l = (a, b, t) => a + (b - a) * t;
  const c = (i, j, k) => hash3(xi + i, yi + j, zi + k);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
    l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf) * 2 - 1;
}
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function buildPoopGeometry({ seg = 1100, rad = 160 } = {}) {
  const turns = 3.0;
  const M = seg + 1;

  // ---------- 1. 中心线
  const tubeR = new Float32Array(M), C = [];
  const radiusOf = (t) => {
    let r = TUBE_R * (1 - 0.38 * t);
    r *= 0.42 + 0.58 * smoothstep(0, 0.09, t);            // 起始的细尾巴
    r *= Math.sqrt(Math.min(1, t / 0.012));                // 圆头
    const s = smoothstep(0.72, 1.0, t);
    r *= 1 - 0.8 * s;                                      // 收尖
    r *= Math.sqrt(Math.min(1, (1 - t) / 0.035));
    r *= 1 + 0.06 * vnoise3(t * 26, 1.7, 3.1);             // 粗细不均
    return r;
  };
  const coilR = (t) => {
    let R = 0.52 * (1 - 0.72 * Math.pow(t, 1.15));
    R *= 1 - smoothstep(0.82, 1.0, t) * 0.92;
    return R * (1 + 0.05 * vnoise3(t * 9, 5.5, 0.3));
  };
  const P = Math.round((M - 1) / turns);
  const Y = new Float32Array(M), Rr = new Float32Array(M);
  for (let i = 0; i < M; i++) {
    const t = i / (M - 1);
    tubeR[i] = radiusOf(t);
    Rr[i] = coilR(t);
    if (i < P) {
      Y[i] = Math.max(tubeR[i] * 0.80, 0.02);
    } else {
      const j = i - P;
      const rA = tubeR[j], rB = tubeR[i];
      const dR = Rr[j] - Rr[i];
      const sep = Math.sqrt(Math.max(((rA + rB) * 0.86) ** 2 - dR * dR, 0.0004));
      Y[i] = Math.max(Y[j] + sep, tubeR[i] * 0.8);
    }
  }
  // 尖端部分只升不降
  for (let i = Math.floor(M * 0.74); i < M; i++) Y[i] = Math.max(Y[i], Y[i - 1]);
  // 平滑高度，避免折角
  const Ys = new Float32Array(M);
  for (let i = 0; i < M; i++) {
    let s = 0, w = 0;
    for (let k = -12; k <= 12; k++) { const j = Math.min(M - 1, Math.max(0, i + k)); const ww = 1 - Math.abs(k) / 13; s += Y[j] * ww; w += ww; }
    Ys[i] = s / w;
  }
  for (let i = 0; i < M; i++) {
    const t = i / (M - 1);
    const a = t * turns * Math.PI * 2 + 0.4 + 0.07 * Math.sin(t * 13);
    const tipLift = smoothstep(0.84, 1.0, t) * 0.16;
    const tipBend = smoothstep(0.9, 1.0, t) * 0.12;
    C.push(new THREE.Vector3(Rr[i] * Math.cos(a) + tipBend, Ys[i] + tipLift, Rr[i] * Math.sin(a)));
  }
  // 弧长
  const arc = new Float32Array(M);
  for (let i = 1; i < M; i++) arc[i] = arc[i - 1] + C[i].distanceTo(C[i - 1]);

  // ---------- 2. 扫掠截面
  const cols = rad + 1;
  const pos = new Float32Array(M * cols * 3);
  const uv = new Float32Array(M * cols * 2);
  const up = new THREE.Vector3(0, 1, 0);
  const T = new THREE.Vector3(), B = new THREE.Vector3(), N = new THREE.Vector3(), o = new THREE.Vector3(), q = new THREE.Vector3();
  const lastB = new THREE.Vector3(0, 1, 0);
  const tangents = [];
  for (let i = 0; i < M; i++) {
    const a = C[Math.max(0, i - 1)], b = C[Math.min(M - 1, i + 1)];
    T.subVectors(b, a).normalize();
    tangents.push(T.clone());
    // 平行传输标架（避免尖端竖直时截面退化），并缓慢回正到"向上"，保证下垂方向正确
    B.copy(lastB).addScaledVector(T, -lastB.dot(T)).normalize();
    o.copy(up).addScaledVector(T, -up.dot(T));
    const ul = o.length();
    if (ul > 0.35) B.lerp(o.divideScalar(ul), 0.2).addScaledVector(T, -B.dot(T)).normalize();
    lastB.copy(B);
    N.crossVectors(B, T).normalize();
    const r = tubeR[i];
    // 每一节之间的轻微褶皱
    const crease = 1 - 0.075 * Math.pow(0.5 + 0.5 * Math.sin(arc[i] * 7.8 + 2.0 * vnoise3(arc[i] * 1.5, 0, 0)), 12);
    for (let k = 0; k < cols; k++) {
      const phi = (k / rad) * Math.PI * 2;
      const cx = Math.cos(phi), sy = Math.sin(phi);
      // 重力下垂：截面横向更宽、纵向更扁，底部更平
      const sag = sy < 0 ? 0.80 : 0.92;
      o.copy(N).multiplyScalar(cx * 1.12).addScaledVector(B, sy * sag);
      q.copy(C[i]).addScaledVector(o, r);
      let rr = r * crease * (1 + 0.07 * vnoise3(q.x * 7, q.y * 7, q.z * 7) + 0.03 * vnoise3(q.x * 17 + 3, q.y * 17, q.z * 17));
      q.copy(C[i]).addScaledVector(o, rr);
      // 地面接触压扁
      const h0 = 0.035;
      if (q.y < h0) {
        const d = h0 - q.y;
        q.y = h0 - (h0 - 0.003) * (1 - Math.exp(-d / 0.03));
        const hx = o.x, hz = o.z, hl = Math.hypot(hx, hz) || 1;
        q.x += (hx / hl) * d * 0.45;
        q.z += (hz / hl) * d * 0.45;
      }
      const idx = i * cols + k;
      pos[idx * 3] = q.x; pos[idx * 3 + 1] = q.y; pos[idx * 3 + 2] = q.z;
      uv[idx * 2] = arc[i] / POOP_CIRC;
      uv[idx * 2 + 1] = k / rad;
    }
  }
  const index = [];
  for (let i = 0; i < M - 1; i++) {
    for (let k = 0; k < rad; k++) {
      const a = i * cols + k, b = a + 1, c = a + cols, d = c + 1;
      index.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  // 截面接缝处法线平均；两端退化处使用切线方向
  const nrm = geo.attributes.normal.array;
  for (let i = 0; i < M; i++) {
    const a = i * cols * 3, b = (i * cols + rad) * 3;
    for (let c = 0; c < 3; c++) { const m = (nrm[a + c] + nrm[b + c]) * 0.5; nrm[a + c] = m; nrm[b + c] = m; }
  }
  for (const [i, s] of [[0, -1], [M - 1, 1]]) {
    for (let k = 0; k < cols; k++) {
      const id = (i * cols + k) * 3; const t = tangents[i];
      nrm[id] = t.x * s; nrm[id + 1] = t.y * s; nrm[id + 2] = t.z * s;
    }
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l;
  }

  // ---------- 3. 顶点环境遮蔽（解析球体遮挡 + 地面接触）
  const spheres = [];
  for (let i = 2; i < M - 2; i += 4) spheres.push([C[i].x, C[i].y, C[i].z, tubeR[i]]);
  const ao = new Float32Array(M * cols);
  for (let v = 0; v < M * cols; v++) {
    const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2];
    const nx = nrm[v * 3], ny = nrm[v * 3 + 1], nz = nrm[v * 3 + 2];
    let occ = 0;
    for (let s = 0; s < spheres.length; s++) {
      const sp = spheres[s];
      const dx = sp[0] - px, dy = sp[1] - py, dz = sp[2] - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 0.36) continue;
      const d = Math.sqrt(d2);
      if (d < sp[3] * 1.02) continue;
      const cosT = (dx * nx + dy * ny + dz * nz) / d;
      if (cosT <= 0) continue;
      occ += cosT * (sp[3] * sp[3]) / d2;
    }
    let a = Math.min(1, Math.max(0.12, 1 - occ * 0.55));
    a *= 1 - 0.55 * Math.exp(-py / 0.035) * Math.min(1, Math.max(0, 0.35 - ny));
    ao[v] = a;
  }
  geo.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));

  // ---------- 4. 苍蝇落脚点（顶面）
  const landing = [];
  for (let i = Math.floor(M * 0.06); i < Math.floor(M * 0.97); i += 3) {
    for (let k = 0; k < rad; k += 4) {
      const id = i * cols + k;
      if (nrm[id * 3 + 1] > 0.35 && ao[id] > 0.6) {
        landing.push({
          p: new THREE.Vector3(pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]),
          n: new THREE.Vector3(nrm[id * 3], nrm[id * 3 + 1], nrm[id * 3 + 2]),
        });
      }
    }
  }

  let maxY = 0;
  for (let i = 1; i < pos.length; i += 3) maxY = Math.max(maxY, pos[i]);
  geo.computeBoundingSphere();
  return { geometry: geo, landing, height: maxY, footprint: 0.56 + TUBE_R * 1.2 };
}

// 苍蝇避障用的近似距离场（圆锥体）
export function poopSDF(p, height) {
  const r = Math.hypot(p.x, p.z);
  const y = Math.max(0, p.y);
  const rr = 0.8 * Math.max(0, 1 - y / (height + 0.02));
  if (p.y > height) return Math.hypot(r, p.y - height);
  return r - rr;
}
