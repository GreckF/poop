// 光柱中漂浮的微尘：只有落在顶光光锥里的颗粒才会被照亮（丁达尔效应的点缀）
import * as THREE from 'three';

export class Dust {
  constructor(spot, count = 900) {
    this.spot = spot;
    const pos = new Float32Array(count * 3), seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 1.4;
      pos[i * 3] = Math.cos(a) * r; pos[i * 3 + 1] = Math.random() * 3.2; pos[i * 3 + 2] = Math.sin(a) * r;
      seed[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {
        time: { value: 0 }, lightPos: { value: spot.position }, lightDir: { value: new THREE.Vector3() },
        cosO: { value: 0 }, cosI: { value: 0 }, intensity: { value: 1 }, pixel: { value: window.devicePixelRatio },
      },
      vertexShader: /* glsl */ `
        attribute float seed;
        uniform float time, cosO, cosI, pixel;
        uniform vec3 lightPos, lightDir;
        varying float vB;
        void main(){
          vec3 p = position;
          float t = time * (0.05 + seed * 0.05);
          // 布朗运动式漂移
          p += vec3(sin(t * 3.1 + seed * 40.), sin(t * 1.7 + seed * 13.) * 0.6 + time * 0.012, cos(t * 2.3 + seed * 27.)) * 0.18;
          p.y = mod(p.y, 3.2);
          vec3 L = normalize(p - lightPos);
          float cone = smoothstep(cosO, cosI, dot(L, lightDir));
          vec4 mv = modelViewMatrix * vec4(p, 1.);
          vec3 V = normalize(-mv.xyz);
          float tw = 0.5 + 0.5 * sin(time * (2. + seed * 5.) + seed * 50.);   // 不规则颗粒闪烁
          vB = cone * (0.35 + 0.65 * tw);
          gl_PointSize = (1.2 + seed * 2.2) * pixel * (2.2 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vB;
        void main(){
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(vec3(1.0, 0.97, 0.9) * vB * a * 0.6, 1.);
        }`,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
  }
  update(time) {
    const u = this.material.uniforms, s = this.spot;
    u.time.value = time;
    u.lightDir.value.subVectors(s.target.position, s.position).normalize();
    u.cosO.value = Math.cos(s.angle);
    u.cosI.value = Math.cos(s.angle * (1 - s.penumbra));
  }
}
