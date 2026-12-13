// 程序化影棚环境光：纯白无缝影棚 + 柔光箱，经 PMREM 预过滤后用作 IBL
import * as THREE from 'three';

export function createStudioEnvironment(renderer) {
  const env = new THREE.Scene();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(50, 64, 32),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main(){
          float y = vDir.y;
          // 上半球纯白，地平线附近略暗，下方是被照亮的白色地面
          vec3 c = mix(vec3(0.86), vec3(1.0), smoothstep(-0.05, 0.5, y));
          c = mix(c, vec3(0.80), smoothstep(0.0, -0.25, y));
          gl_FragColor = vec4(c, 1.);
        }`,
    }),
  );
  env.add(dome);
  const panel = (w, h, intensity, pos, look) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(intensity, intensity, intensity), side: THREE.DoubleSide }));
    m.position.copy(pos);
    m.lookAt(look);
    env.add(m);
  };
  const O = new THREE.Vector3(0, 0, 0);
  panel(18, 18, 3.2, new THREE.Vector3(0, 30, 0), O);                 // 顶部大柔光箱
  panel(6, 22, 2.0, new THREE.Vector3(26, 10, 8), O);                 // 侧面条形灯
  panel(6, 22, 1.6, new THREE.Vector3(-24, 10, -12), O);
  panel(30, 6, 1.4, new THREE.Vector3(0, 6, -30), O);                 // 背景反光板
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(env, 0.02);
  pmrem.dispose();
  env.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  return rt.texture;
}
