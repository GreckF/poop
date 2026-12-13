// 程序化苍蝇 + 行为/运动模型
// 运动规律参考家蝇的真实飞行特征：
//  - 直线飞行段 + 突然的扫视式急转弯（saccade，约每 0.1~0.7 秒一次）
//  - 偶尔悬停、围绕食物源（大便）作不规则盘旋
//  - 转弯时机体倾斜（bank），高频微抖动
//  - 降落 → 停留（静止 / 搓腿清洁 / 爬行）→ 起飞；会去水迹处"喝水"
import * as THREE from 'three';
import { poopSDF } from './poop.js';

const rand = (a, b) => a + Math.random() * (b - a);
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

function makeWingTexture() {
  // 翅脉纹理：用 Canvas 程序化绘制
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(235,238,240,0.55)';
  g.fillRect(0, 0, 256, 128);
  g.strokeStyle = 'rgba(40,30,25,0.9)';
  g.lineCap = 'round';
  const vein = (pts, w) => { g.lineWidth = w; g.beginPath(); g.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 4) g.quadraticCurveTo(pts[i], pts[i + 1], pts[i + 2], pts[i + 3]); g.stroke(); };
  vein([0, 64, 120, 40, 250, 48], 3.5);
  vein([0, 66, 120, 60, 248, 70], 2.5);
  vein([0, 68, 110, 80, 236, 92], 2.2);
  vein([0, 70, 90, 98, 200, 112], 2);
  vein([0, 72, 60, 108, 140, 120], 1.6);
  vein([120, 44, 128, 58, 132, 76], 1.4);
  vein([170, 54, 176, 70, 184, 98], 1.4);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 身体纹理（Canvas 程序化绘制）：sphere 已旋转为两极沿身体轴，v 沿身体方向
function makeBodyTexture(kind) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const u = x / 256, v = y / 256;
      let r, gg, b;
      const n = Math.random() * 0.12;
      if (kind === 'thorax') {
        // 家蝇胸部：灰色底 + 4 条深色纵纹（沿身体方向）
        const stripe = Math.cos(u * Math.PI * 2 * 4 + 0.6) > 0.55 && Math.abs(u - 0.25) < 0.22 ? 1 : 0;
        const base = 0.20 - stripe * 0.16 + n * 0.5;
        r = base; gg = base * 0.98; b = base * 0.92;
      } else {
        // 腹部：带金属感的暗色，前缘有横向深色环带 + 中线
        const band = Math.pow(0.5 + 0.5 * Math.cos(v * Math.PI * 2 * 4), 6);
        const mid = Math.abs(u - 0.25) < 0.02 ? 1 : 0;
        const base = 0.22 - band * 0.17 - mid * 0.1 + n * 0.5;
        r = base * 0.85; gg = base; b = base * 0.9;
      }
      const i = (y * 256 + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r * 255));
      img.data[i + 1] = Math.max(0, Math.min(255, gg * 255));
      img.data[i + 2] = Math.max(0, Math.min(255, b * 255));
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
// 复眼：六边形小眼的法线扰动
function makeEyeNormal() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(128,128,255)';
  g.fillRect(0, 0, 256, 256);
  const R = 5;
  for (let row = 0; row < 256 / (R * 1.5) + 1; row++) {
    for (let col = 0; col < 256 / (R * 1.732) + 1; col++) {
      const cx = col * R * 1.732 + (row % 2 ? R * 0.866 : 0), cy = row * R * 1.5;
      const grd = g.createRadialGradient(cx, cy, 0, cx, cy, R);
      grd.addColorStop(0, 'rgb(128,128,255)');
      grd.addColorStop(1, 'rgb(100,100,230)');
      g.fillStyle = grd;
      g.beginPath(); g.arc(cx, cy, R * 0.92, 0, Math.PI * 2); g.fill();
    }
  }
  return new THREE.CanvasTexture(c);
}

function wingGeometry(L, W) {
  const s = new THREE.Shape();
  const n = 28;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    const x = L * (0.5 - 0.5 * Math.cos(t));
    const k = x / L;
    const y = W * Math.sin(t) * (0.55 + 0.45 * Math.sin(Math.min(1, k * 1.25) * Math.PI * 0.5)) * (t > Math.PI ? 1.15 : 0.55);
    if (i === 0) s.moveTo(x, y); else s.lineTo(x, y);
  }
  const g = new THREE.ShapeGeometry(s);
  // UV 按包围盒归一
  g.computeBoundingBox();
  const bb = g.boundingBox, uv = g.attributes.uv, p = g.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (p.getX(i) - bb.min.x) / (bb.max.x - bb.min.x), (p.getY(i) - bb.min.y) / (bb.max.y - bb.min.y));
  g.rotateX(-Math.PI / 2); // 位于 XZ 平面，宽度方向朝 -Z（身后）
  g.scale(1, 1, -1);
  return g;
}

class Fly {
  constructor(shared, swarm) {
    this.swarm = swarm;
    const root = new THREE.Group();
    this.root = root;
    const body = new THREE.Group();
    root.add(body);
    this.body = body;
    const S = shared;
    const add = (geo, mat, x, y, z, sx, sy, sz, parent = body) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.scale.set(sx, sy, sz);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    // 身体（前方 = +Z）
    add(S.sphere, S.thorax, 0, 0.0, 0.004, 0.0105, 0.0098, 0.0135);
    add(S.sphere, S.abdomen, 0, -0.0015, -0.019, 0.0115, 0.0088, 0.0175);
    add(S.sphere, S.thorax, 0, -0.0005, 0.0215, 0.0085, 0.0082, 0.0062);
    add(S.sphere, S.eye, 0.0062, 0.0012, 0.0225, 0.0058, 0.0072, 0.0062);
    add(S.sphere, S.eye, -0.0062, 0.0012, 0.0225, 0.0058, 0.0072, 0.0062);

    // 翅膀
    this.wings = [];
    for (const side of [1, -1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.0045, 0.0075, 0.009);
      pivot.rotation.order = 'YZX';
      body.add(pivot);
      const main = new THREE.Mesh(S.wingGeo, S.wingMat);
      main.scale.x = side;
      main.userData.gbuffer = false;
      pivot.add(main);
      const ghosts = [];
      for (let g = 0; g < 4; g++) {
        const gp = new THREE.Group();
        gp.position.copy(pivot.position);
        gp.rotation.order = 'YZX';
        body.add(gp);
        const gm = new THREE.Mesh(S.wingGeo, S.ghostMat);
        gm.scale.x = side;
        gm.userData.gbuffer = false;
        gp.add(gm);
        ghosts.push(gp);
      }
      this.wings.push({ side, pivot, ghosts });
    }
    // 腿：每条两节
    this.legs = [];
    const legDefs = [[0.018, 0.9], [0.006, 1.57], [-0.004, 2.3]];
    for (const side of [1, -1]) {
      legDefs.forEach(([z], i) => {
        const hip = new THREE.Group();
        hip.position.set(side * 0.004, -0.006, z);
        body.add(hip);
        const femur = new THREE.Mesh(S.leg, S.legMat);
        femur.scale.set(1, 1, 1);
        femur.position.y = -0.0065;
        femur.castShadow = true;
        hip.add(femur);
        const knee = new THREE.Group();
        knee.position.y = -0.013;
        hip.add(knee);
        const tibia = new THREE.Mesh(S.leg, S.legMat);
        tibia.position.y = -0.0065;
        knee.add(tibia);
        this.legs.push({ side, i, hip, knee });
      });
    }
    root.scale.setScalar(1.25);

    // 运动状态
    this.pos = new THREE.Vector3(rand(-1.5, 1.5), rand(0.4, 1.4), rand(-1.5, 1.5));
    this.vel = new THREE.Vector3(rand(-1, 1), 0, rand(-1, 1));
    this.dir = this.vel.clone().normalize();
    this.speed = 1.2;
    this.sacc = 0;
    this.hover = 0;
    this.anchorA = rand(0, Math.PI * 2);
    this.anchorW = rand(0.5, 1.4) * (Math.random() < 0.5 ? -1 : 1);
    this.anchorR = rand(0.6, 1.5);
    this.anchorH = rand(0.35, 1.2);
    this.state = 'fly';
    this.flyTime = 0;
    this.nextLand = rand(2, 9);
    this.forward = new THREE.Vector3(0, 0, 1);
    this.up = UP.clone();
    this.roll = 0;
    this.wingPhase = Math.random() * 10;
    this.groomPhase = 0;
    this.sub = 'idle';
    this.subTime = 0;
    this.walkT = 0;
  }

  _orient(forward, up, k, dt) {
    const f = _v1.copy(forward).normalize();
    const r = _v2.crossVectors(up, f).normalize();
    const u = _v3.crossVectors(f, r).normalize();
    _m.makeBasis(r, u, f);
    _q.setFromRotationMatrix(_m);
    this.root.quaternion.slerp(_q, 1 - Math.exp(-k * dt));
  }

  pickLanding() {
    const sw = this.swarm;
    if (Math.random() < 0.55 && sw.landing.length) {
      const s = sw.landing[(Math.random() * sw.landing.length) | 0];
      this.target = { p: s.p.clone().addScaledVector(s.n, 0.026), n: s.n.clone(), onPoop: true };
    } else {
      // 地面：优先选择水迹
      let best = null;
      for (let i = 0; i < 40; i++) {
        const a = rand(0, Math.PI * 2), r = rand(sw.footprint + 0.08, 2.4);
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        const w = sw.waterAt(x, z);
        if (!best || w > best.w) best = { x, z, w };
        if (w > 0.3 && Math.random() < 0.6) break;
      }
      this.target = { p: new THREE.Vector3(best.x, 0.026, best.z), n: UP.clone(), onPoop: false };
    }
    this.state = 'approach';
  }

  update(dt, time, others) {
    this.wingPhase += dt * 37;
    if (this.state === 'fly') this.updateFly(dt, others);
    else if (this.state === 'approach') this.updateApproach(dt);
    else if (this.state === 'descend') this.updateDescend(dt);
    else if (this.state === 'landed') this.updateLanded(dt, time);
    this.root.position.copy(this.pos);
    this.animateWings(time);
    this.animateLegs(time);
  }

  updateFly(dt, others) {
    const sw = this.swarm;
    this.flyTime += dt;
    this.anchorA += this.anchorW * dt;
    const anchor = _v1.set(Math.cos(this.anchorA) * this.anchorR, this.anchorH + Math.sin(this.anchorA * 1.7) * 0.25, Math.sin(this.anchorA) * this.anchorR);
    this.sacc -= dt;
    if (this.sacc <= 0) {
      // 扫视式急转：新方向 = 随机方向与盘旋目标方向的混合
      const toA = _v2.subVectors(anchor, this.pos);
      const dist = toA.length();
      toA.normalize();
      const rnd = _v3.set(rand(-1, 1), rand(-0.45, 0.45), rand(-1, 1)).normalize();
      const w = Math.min(0.85, 0.35 + dist * 0.3);
      this.dir.copy(toA).multiplyScalar(w).addScaledVector(rnd, 1 - w).normalize();
      this.speed = rand(0.9, 2.3);
      if (Math.random() < 0.14) { this.hover = rand(0.3, 1.1); }
      this.sacc = rand(0.1, 0.7);
      if (Math.random() < 0.08) { this.anchorR = rand(0.55, 1.6); this.anchorH = rand(0.3, 1.3); this.anchorW *= -1; }
    }
    let target = this.speed;
    if (this.hover > 0) { this.hover -= dt; target = 0.06; }
    const acc = _v2.copy(this.dir).multiplyScalar(target).sub(this.vel).multiplyScalar(this.hover > 0 ? 6 : 10);
    // 高频随机抖动
    acc.x += rand(-1, 1) * 4.5; acc.y += rand(-1, 1) * 3.5; acc.z += rand(-1, 1) * 4.5;
    // 避开大便
    const d = poopSDF(this.pos, sw.poopHeight);
    if (d < 0.2) {
      const e = 0.01;
      const gx = poopSDF(_v3.copy(this.pos).setX(this.pos.x + e), sw.poopHeight) - d;
      const gy = poopSDF(_v3.copy(this.pos).setY(this.pos.y + e), sw.poopHeight) - d;
      const gz = poopSDF(_v3.copy(this.pos).setZ(this.pos.z + e), sw.poopHeight) - d;
      const g = _v3.set(gx, gy, gz).normalize();
      acc.addScaledVector(g, (0.2 - d) * 90);
    }
    if (this.pos.y < 0.18) acc.y += (0.18 - this.pos.y) * 90;
    if (this.pos.y > 2.0) acc.y -= (this.pos.y - 2.0) * 20;
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > 2.6) { acc.x -= this.pos.x / r * (r - 2.6) * 20; acc.z -= this.pos.z / r * (r - 2.6) * 20; }
    // 彼此分离 / 偶尔追逐
    for (const o of others) {
      if (o === this || o.state !== 'fly') continue;
      const dd = this.pos.distanceTo(o.pos);
      if (dd < 0.12 && dd > 1e-4) acc.addScaledVector(_v3.subVectors(this.pos, o.pos).normalize(), (0.12 - dd) * 120);
    }
    this.vel.addScaledVector(acc, dt);
    const sp = this.vel.length();
    if (sp > 3.0) this.vel.multiplyScalar(3.0 / sp);
    this.pos.addScaledVector(this.vel, dt);

    // 姿态：机头朝向速度，按侧向加速度倾斜
    if (sp > 0.25) this.forward.lerp(_v3.copy(this.vel).normalize(), 1 - Math.exp(-14 * dt)).normalize();
    const right = _v1.crossVectors(UP, this.forward).normalize();
    const lat = acc.dot(right);
    this.roll += (THREE.MathUtils.clamp(-lat * 0.035, -0.9, 0.9) - this.roll) * (1 - Math.exp(-10 * dt));
    const fwd = _v2.copy(this.forward);
    fwd.y = THREE.MathUtils.clamp(fwd.y, -0.5, 0.5) - 0.08 * Math.min(1, sp);
    const up = _v3.copy(UP).applyAxisAngle(this.forward, this.roll);
    this._orient(fwd, up, 18, dt);

    if (this.flyTime > this.nextLand) this.pickLanding();
  }

  updateApproach(dt) {
    const above = _v1.copy(this.target.p).addScaledVector(this.target.n, 0.14);
    const to = _v2.subVectors(above, this.pos);
    const dist = to.length();
    const desired = to.normalize().multiplyScalar(Math.min(1.6, dist * 3.2 + 0.1));
    const acc = _v3.subVectors(desired, this.vel).multiplyScalar(8);
    acc.x += rand(-1, 1) * 2; acc.y += rand(-1, 1) * 1.5; acc.z += rand(-1, 1) * 2;
    this.vel.addScaledVector(acc, dt);
    this.pos.addScaledVector(this.vel, dt);
    if (this.vel.lengthSq() > 0.04) this.forward.lerp(_v1.copy(this.vel).normalize(), 1 - Math.exp(-10 * dt)).normalize();
    const f = _v1.copy(this.forward); f.y *= 0.3;
    this._orient(f, UP, 10, dt);
    if (dist < 0.03) { this.state = 'descend'; this.vel.set(0, 0, 0); }
  }

  updateDescend(dt) {
    const to = _v1.subVectors(this.target.p, this.pos);
    const dist = to.length();
    const step = Math.min(dist, dt * 0.45);
    if (dist > 1e-4) this.pos.addScaledVector(to.normalize(), step);
    this.pos.x += rand(-1, 1) * 0.0008; this.pos.z += rand(-1, 1) * 0.0008;
    const f = _v2.copy(this.forward).addScaledVector(this.target.n, -this.forward.dot(this.target.n)).normalize();
    this._orient(f, this.target.n, 8, dt);
    if (dist < 0.002) {
      this.state = 'landed';
      this.landTime = rand(2.5, 10);
      this.sub = 'idle';
      this.subTime = rand(0.5, 2);
      this.surfN = this.target.n.clone();
    }
  }

  updateLanded(dt, time) {
    const sw = this.swarm;
    this.landTime -= dt;
    this.subTime -= dt;
    if (this.subTime <= 0) {
      const r = Math.random();
      this.sub = r < 0.35 ? 'groom' : r < 0.75 ? 'walk' : 'idle';
      this.subTime = this.sub === 'walk' ? rand(0.6, 2.2) : rand(0.8, 2.5);
      if (this.sub === 'walk') {
        if (this.target.onPoop) {
          let best = null, bd = 1e9;
          for (let i = 0; i < 60; i++) {
            const s = sw.landing[(Math.random() * sw.landing.length) | 0];
            const dd = s.p.distanceTo(this.pos);
            if (dd > 0.015 && dd < 0.09 && dd < bd) { best = s; bd = dd; }
          }
          if (best) this.walkTo = { p: best.p.clone().addScaledVector(best.n, 0.026), n: best.n.clone() };
          else this.sub = 'idle';
        } else {
          const a = rand(0, Math.PI * 2);
          const p = this.pos.clone().add(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(rand(0.03, 0.1)));
          if (Math.hypot(p.x, p.z) < sw.footprint + 0.05) p.multiplyScalar((sw.footprint + 0.08) / Math.hypot(p.x, p.z));
          p.y = 0.026;
          this.walkTo = { p, n: UP.clone() };
        }
      }
    }
    if (this.sub === 'walk' && this.walkTo) {
      const to = _v1.subVectors(this.walkTo.p, this.pos);
      const dist = to.length();
      // 走走停停
      const gait = 0.5 + 0.5 * Math.sin(time * 9 + this.wingPhase);
      const step = Math.min(dist, dt * 0.085 * (0.35 + gait));
      if (dist > 1e-4) {
        to.normalize();
        this.pos.addScaledVector(to, step);
        this.surfN.lerp(this.walkTo.n, 1 - Math.exp(-4 * dt)).normalize();
        const f = _v2.copy(to).addScaledVector(this.surfN, -to.dot(this.surfN)).normalize();
        this.forward.lerp(f, 1 - Math.exp(-6 * dt)).normalize();
      }
      if (dist < 0.002) this.sub = 'idle';
    }
    const f = _v2.copy(this.forward).addScaledVector(this.surfN, -this.forward.dot(this.surfN));
    if (f.lengthSq() < 1e-6) f.set(1, 0, 0);
    if (this.sub === 'idle' && Math.random() < dt * 0.8) this.forward.applyAxisAngle(this.surfN, rand(-0.6, 0.6)); // 原地转向
    this._orient(f.normalize(), this.surfN, 12, dt);

    if (this.landTime <= 0) {
      // 起飞：向上弹射
      this.state = 'fly';
      this.flyTime = 0;
      this.nextLand = rand(3, 12);
      this.vel.copy(this.surfN).multiplyScalar(rand(1.0, 1.6)).add(new THREE.Vector3(rand(-0.6, 0.6), 0, rand(-0.6, 0.6)));
      this.dir.copy(this.vel).normalize();
      this.sacc = rand(0.1, 0.3);
      this.hover = 0;
      this.pos.addScaledVector(this.surfN, 0.01);
    }
  }

  animateWings(time) {
    const flying = this.state !== 'landed';
    for (const w of this.wings) {
      if (flying) {
        w.pivot.visible = false;
        // 运动模糊效果：多片半透明残影分布在拍打行程上，并随机抖动
        const base = Math.sin(this.wingPhase * 7.3) * 0.15;
        w.ghosts.forEach((g, i) => {
          g.visible = true;
          const a = -0.85 + i * 0.62 + base + rand(-0.12, 0.12);
          g.rotation.set(0, w.side * (Math.PI / 2 - 0.25), w.side * a);
        });
      } else {
        w.pivot.visible = true;
        w.ghosts.forEach((g) => (g.visible = false));
        // 停落：翅膀向后折叠成 V 形；偶尔微颤
        const tw = this.sub === 'groom' ? Math.sin(time * 30) * 0.03 : 0;
        w.pivot.rotation.set(0, w.side * (0.32 + tw), w.side * -0.08);
      }
    }
  }

  animateLegs(time) {
    const flying = this.state !== 'landed';
    for (const L of this.legs) {
      // splay：股节外展角（绕 Z），swing：前后摆动（绕 X），knee：胫节弯曲
      let splay = 1.25, knee = -1.15, swing = (L.i - 1) * 0.55;
      if (flying) {
        // 飞行时腿向后收拢下垂
        splay = 0.45; knee = -0.35; swing = 0.5 + L.i * 0.2;
      } else if (this.sub === 'walk') {
        // 三足步态：两组腿交替
        const grp = (L.i + (L.side > 0 ? 0 : 1)) % 2;
        const ph = time * 24 + grp * Math.PI;
        swing += Math.sin(ph) * 0.35;
        splay -= Math.max(0, Math.cos(ph)) * 0.25;
      } else if (this.sub === 'groom' && L.i === 0) {
        // 搓前腿
        const ph = Math.sin(time * 18);
        splay = 0.35 + ph * 0.18; swing = -1.1; knee = -1.7 + ph * 0.2;
      }
      L.hip.rotation.set(0, 0, 0);
      L.hip.rotateX(swing);
      L.hip.rotateZ(L.side * splay);
      L.knee.rotation.set(0, 0, L.side * knee);
    }
  }
}

export class FlySwarm {
  constructor(scene, { landing, waterAt, poopHeight, footprint, count = 7 }) {
    this.scene = scene;
    this.landing = landing;
    this.waterAt = waterAt;
    this.poopHeight = poopHeight;
    this.footprint = footprint;
    const wingTex = makeWingTexture();
    this.shared = {
      sphere: new THREE.SphereGeometry(1, 24, 16).rotateX(Math.PI / 2),
      leg: new THREE.CylinderGeometry(0.00048, 0.00034, 0.013, 5),
      wingGeo: wingGeometry(0.036, 0.0105),
      thorax: new THREE.MeshPhysicalMaterial({ map: makeBodyTexture('thorax'), roughness: 0.6, metalness: 0.05, clearcoat: 0.25, clearcoatRoughness: 0.45, sheen: 0.4, sheenRoughness: 0.6, sheenColor: new THREE.Color(0x26261f) }),
      abdomen: new THREE.MeshPhysicalMaterial({ map: makeBodyTexture('abdomen'), color: 0x2c5a3c, roughness: 0.32, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.15, iridescence: 0.45, iridescenceIOR: 1.6, iridescenceThicknessMinimum: 200, iridescenceThicknessMaximum: 600 }),
      stripe: new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.6 }),
      eye: new THREE.MeshPhysicalMaterial({ color: 0x2a0704, roughness: 0.4, metalness: 0.05, normalMap: makeEyeNormal(), normalScale: new THREE.Vector2(0.6, 0.6), clearcoat: 0.8, clearcoatRoughness: 0.2, sheen: 0.15, sheenColor: new THREE.Color(0x601810) }),
      legMat: new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.55 }),
      wingMat: new THREE.MeshPhysicalMaterial({ map: wingTex, transparent: true, opacity: 0.6, roughness: 0.12, metalness: 0, iridescence: 1, iridescenceIOR: 1.35, side: THREE.DoubleSide, depthWrite: false }),
      ghostMat: new THREE.MeshPhysicalMaterial({ map: wingTex, transparent: true, opacity: 0.13, roughness: 0.2, iridescence: 1, iridescenceIOR: 1.35, side: THREE.DoubleSide, depthWrite: false }),
    };
    this.flies = [];
    this.setCount(count);
  }

  setCount(n) {
    while (this.flies.length < n) {
      const f = new Fly(this.shared, this);
      this.flies.push(f);
      this.scene.add(f.root);
    }
    while (this.flies.length > n) {
      const f = this.flies.pop();
      this.scene.remove(f.root);
    }
  }

  update(dt, time) {
    dt = Math.min(dt, 1 / 30);
    // 子步进，保证高速转弯时的稳定性
    const sub = 2;
    for (let s = 0; s < sub; s++) for (const f of this.flies) f.update(dt / sub, time, this.flies);
  }

  // 返回距离给定点最近的飞行中苍蝇的距离（用于嗡嗡声音量）
  nearestFlying(p) {
    let d = Infinity, speed = 0;
    for (const f of this.flies) if (f.state !== 'landed') { const dd = f.pos.distanceTo(p); if (dd < d) { d = dd; speed = f.vel.length(); } }
    return { d, speed };
  }
}
