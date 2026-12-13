import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'lil-gui';
import { generateTextures, FLOOR_SIZE } from './textures.js';
import { buildPoopGeometry, POOP_CIRC } from './poop.js';
import { createStudioEnvironment } from './environment.js';
import { PostPipeline, makeGBufferMaterial } from './post.js';
import { FlySwarm } from './flies.js';
import { Dust } from './dust.js';
import { Buzz } from './buzz.js';

const params = new URLSearchParams(location.search);
const TEX = Math.min(8192, Math.max(256, parseInt(params.get('tex') || '4096', 10)));
const FLY_COUNT = parseInt(params.get('flies') || '7', 10);
const DISP = 0.035;

const loadingEl = document.getElementById('loading');
const barEl = document.getElementById('bar');
const labelEl = document.getElementById('label');

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('capture') });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, parseFloat(params.get('dpr') || '1.5')));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, window.innerWidth / window.innerHeight, 0.05, 60);
camera.position.set(2.75, 1.35, 3.05);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.38, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 0.45;
controls.maxDistance = 9;
controls.maxPolarAngle = Math.PI * 0.485;
controls.autoRotate = !params.has('still');
controls.autoRotateSpeed = 0.35;
controls.update();

async function init() {
  // ---------------- 1. 程序化 4K 贴图
  const t0 = performance.now();
  const tex = await generateTextures(renderer, {
    size: TEX, poopCirc: POOP_CIRC, poopDisp: DISP,
    onProgress: (p, label) => { barEl.style.width = `${(p * 100).toFixed(1)}%`; labelEl.textContent = `正在生成 ${TEX}×${TEX} 程序化贴图 · ${label} · ${(p * 100).toFixed(0)}%`; },
  });
  console.log(`textures ${TEX}px generated in ${((performance.now() - t0) / 1000).toFixed(2)}s`);
  labelEl.textContent = '构建几何体与光照…';
  await new Promise((r) => setTimeout(r, 30));

  // ---------------- 2. 环境
  scene.environment = createStudioEnvironment(renderer);
  scene.environmentIntensity = 1.0;

  // ---------------- 3. 大便
  const poop = buildPoopGeometry();
  const poopMat = new THREE.MeshPhysicalMaterial({
    map: tex.poop.albedo,
    normalMap: tex.poop.normal,
    normalScale: new THREE.Vector2(1, 1),
    roughnessMap: tex.poop.orm, roughness: 1,
    metalnessMap: tex.poop.orm, metalness: 1,
    aoMap: tex.poop.orm, aoMapIntensity: 1,
    displacementMap: tex.poop.data, displacementScale: DISP, displacementBias: -DISP * 0.5,
    clearcoat: 0.2, clearcoatRoughness: 0.38,
    sheen: 0.25, sheenRoughness: 0.6, sheenColor: new THREE.Color(0x5a3a1e),
  });
  // 顶点 AO（盘绕缝隙）参与间接光遮蔽
  poopMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aAO;\nvarying float vAO;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAO = aAO;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAO;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= vAO;
        reflectedLight.indirectSpecular *= mix(1.0, vAO, 0.85);
        #if defined( USE_CLEARCOAT )
          clearcoatSpecularIndirect *= vAO;
        #endif
        reflectedLight.directDiffuse *= mix(1.0, vAO, 0.35);`);
  };
  const poopMesh = new THREE.Mesh(poop.geometry, poopMat);
  poopMesh.castShadow = true;
  poopMesh.receiveShadow = true;
  poopMesh.layers.enable(2);
  poopMesh.userData.gbufMat = makeGBufferMaterial({
    normalMap: tex.poop.normal, displacementMap: tex.poop.data, displacementScale: DISP, displacementBias: -DISP * 0.5,
    reflMap: tex.poop.data, reflScale: 0.0,
  });
  scene.add(poopMesh);

  // ---------------- 4. 地面（带水迹）
  const floorGeo = new THREE.PlaneGeometry(60, 60, 1, 1);
  {
    const p = floorGeo.attributes.position, uv = floorGeo.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / FLOOR_SIZE + 0.5, p.getY(i) / FLOOR_SIZE + 0.5);
  }
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshPhysicalMaterial({
    map: tex.floor.albedo,
    normalMap: tex.floor.normal,
    roughnessMap: tex.floor.orm, roughness: 1,
    metalnessMap: tex.floor.orm, metalness: 1,
    clearcoat: 1, clearcoatMap: tex.floor.orm,           // R 通道 = 水膜
    clearcoatRoughness: 0.025, clearcoatNormalMap: tex.floor.normal,
    specularIntensity: 0.6,
  });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.receiveShadow = true;
  floor.userData.gbufMat = makeGBufferMaterial({ normalMap: tex.floor.normal, reflMap: tex.floor.orm, reflScale: 1.0 });
  scene.add(floor);

  // ---------------- 5. 顶光
  const spot = new THREE.SpotLight(0xfff3e2, 165, 0, Math.PI / 8.5, 0.55, 2);
  spot.position.set(-1.25, 6.3, -1.45);
  spot.target.position.set(0, 0.25, 0);
  spot.castShadow = true;
  spot.shadow.mapSize.set(2048, 2048);
  spot.shadow.bias = -0.00015;
  spot.shadow.normalBias = 0.012;
  spot.shadow.camera.near = 3;
  spot.shadow.camera.far = 10;
  spot.shadow.radius = 4;
  scene.add(spot, spot.target);

  // ---------------- 6. 苍蝇、尘埃
  const swarm = new FlySwarm(scene, { landing: poop.landing, waterAt: tex.waterAt, poopHeight: poop.height, footprint: poop.footprint, count: FLY_COUNT });
  const dust = new Dust(spot);
  scene.add(dust.points);

  // ---------------- 7. 后期
  const post = new PostPipeline(renderer, scene, camera, { spot, poopTop: poop.height });
  const resize = () => {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    const pr = renderer.getPixelRatio();
    post.setSize(Math.floor(w * pr), Math.floor(h * pr));
  };
  resize();
  window.addEventListener('resize', resize);
  post.renderLightDepth(new THREE.MeshDepthMaterial({ displacementMap: tex.poop.data, displacementScale: DISP, displacementBias: -DISP * 0.5 }));

  // ---------------- 8. GUI
  const buzz = new Buzz();
  const gui = new GUI({ title: '控制面板' });
  const P = post.params;
  const ui = { 苍蝇数量: FLY_COUNT, 自动旋转: controls.autoRotate, 顶光强度: spot.intensity, 环境光: scene.environmentIntensity, 嗡嗡声: false };
  const fl = gui.addFolder('光照');
  fl.add(P, 'exposure', 0.3, 2.5, 0.01).name('曝光');
  fl.add(ui, '顶光强度', 0, 400, 1).onChange((v) => (spot.intensity = v));
  fl.add(ui, '环境光', 0, 2, 0.01).onChange((v) => (scene.environmentIntensity = v));
  const fp = gui.addFolder('后期');
  fp.add(P, 'ssr').name('SSR 反射');
  fp.add(P, 'ssrStrength', 0, 6, 0.05).name('反射强度');
  fp.add(P, 'ao').name('SSAO');
  fp.add(P, 'aoStrength', 0, 1, 0.01).name('遮蔽强度');
  const fv = gui.addFolder('体积');
  fv.add(P, 'volumetric').name('体积云 / 丁达尔');
  fv.add(P, 'stinkDensity', 0, 8, 0.05).name('臭气浓度');
  fv.add(P, 'hazeDensity', 0, 0.4, 0.005).name('光柱粉尘');
  fv.add(P, 'volSteps', 16, 128, 1).name('步进次数');
  const fo = gui.addFolder('其它');
  fo.add(ui, '苍蝇数量', 0, 30, 1).onChange((v) => swarm.setCount(v));
  fo.add(ui, '自动旋转').onChange((v) => (controls.autoRotate = v));
  fo.add(ui, '嗡嗡声').onChange((v) => buzz.setEnabled(v));
  if (window.innerWidth < 700) gui.close();

  loadingEl.classList.add('done');
  setTimeout(() => loadingEl.remove(), 900);

  // ---------------- 9. 循环
  const timer = new THREE.Timer();
  let elapsed = 0;
  const fpsEl = document.getElementById('fps');
  let fpsAcc = 0, fpsN = 0;
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    elapsed += dt;
    controls.update(dt);
    swarm.update(dt, elapsed);
    dust.update(elapsed);
    post.render(elapsed);
    buzz.update(swarm, camera);
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { fpsEl.textContent = `${(fpsN / fpsAcc).toFixed(0)} FPS · 贴图 ${TEX}px`; fpsAcc = 0; fpsN = 0; }
  });
  window.__setCam = (x, y, z, tx, ty, tz) => { camera.position.set(x, y, z); controls.target.set(tx, ty, tz); controls.update(); };
  window.__post = post;
  window.__swarm = swarm;
  window.__ready = true;
}

init().catch((e) => {
  console.error(e);
  labelEl.textContent = `初始化失败：${e.message}`;
});
