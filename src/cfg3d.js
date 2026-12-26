// 3D-перегляд у конструкторах: панелі-коробки з розкладки, крутити пальцем, двері можна сховати.
// three.js вантажиться лише при першому відкритті 3D (окремий шматок збірки).
// Частина: { x, y, w, h, z0, z1, mat: 'c'|'f'|'#hex'|'mirror'|'lacobel'|'back'|'metal'|'dark', front?: true, rod?: true }
// мм; X — ширина, Y — висота, Z — глибина (0 — зад, D — перед).

let L = null; // { THREE, OrbitControls }
let V = null; // стан в'ювера на сторінці
let frontsOn = true;

async function lib() {
  if (!L) {
    const [THREE, oc, re] = await Promise.all([import('three'), import('three/examples/jsm/controls/OrbitControls.js'), import('three/examples/jsm/environments/RoomEnvironment.js')]);
    L = { THREE, OrbitControls: oc.OrbitControls, RoomEnvironment: re.RoomEnvironment };
  }
  return L;
}

function init(host) {
  const { THREE, OrbitControls, RoomEnvironment } = L;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping; // ACES робив білий сірим
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const box = document.createElement('div');
  box.className = 'k-3d';
  box.append(renderer.domElement);
  const bar = document.createElement('div');
  bar.className = 'k-3d-bar';
  bar.innerHTML = '<button type="button" class="k-chip" data-a="fronts"></button><button type="button" class="k-chip" data-a="reset">↺ Вид</button>';
  box.append(bar);
  const tip = document.createElement('p');
  tip.className = 'k-3d-tip';
  tip.textContent = 'Крутіть пальцем · два пальці — наблизити';
  box.append(tip);
  host.after(box);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 100);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  pm.dispose();
  scene.add(new THREE.HemisphereLight(0xfffaf2, 0xd9c9ad, 0.6));
  const sun = new THREE.DirectionalLight(0xfff4e2, 2.3);
  sun.position.set(-2.5, 4, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(0xfff2e0, 0.35);
  fill.position.set(3, 2, -2);
  scene.add(fill);
  // Підлога невидима — лише тінь від меблів (фон дає CSS), без «диска»
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShadowMaterial({ color: 0x5c4c36, opacity: 0.22 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.enablePan = false;
  controls.rotateSpeed = 0.6; // на телефоні крутилось надто різко
  controls.maxPolarAngle = Math.PI * 0.49;
  const v = { host, box, bar, tip, renderer, scene, camera, controls, floor, sun, model: null, fronts: null, mats: new Map(), texs: new Map(), size: null, raf: 0, key: '' };
  const wp = new THREE.Vector3();
  const loop = () => {
    v.raf = 0;
    if (controls.update()) kick();
    for (const w of v.walls || []) { w.getWorldPosition(wp); w.visible = (camera.position.x - wp.x) * w.userData.n[0] + (camera.position.z - wp.z) * w.userData.n[1] > 0; }
    renderer.render(scene, camera);
  };
  const kick = () => { if (!v.raf) v.raf = requestAnimationFrame(loop); };
  v.kick = kick;
  controls.addEventListener('change', kick);
  controls.addEventListener('start', () => { tip.hidden = true; });
  new ResizeObserver(() => { resize(v); kick(); }).observe(box);
  bar.onclick = (e) => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'fronts') { frontsOn = !frontsOn; applyFronts(v); kick(); }
    if (a === 'reset') { fit(v, true); kick(); }
  };
  return v;
}

function resize(v) {
  const w = v.box.clientWidth, h = v.box.clientHeight;
  if (!w || !h) return;
  v.renderer.setSize(w, h, false);
  v.camera.aspect = w / h;
  v.camera.updateProjectionMatrix();
}

function applyFronts(v) {
  if (v.fronts) v.fronts.visible = frontsOn;
  const b = v.bar.querySelector('[data-a="fronts"]');
  b.hidden = !v.fronts || !v.fronts.children.length;
  b.textContent = frontsOn ? 'Сховати фасади' : 'Показати фасади';
  b.setAttribute('aria-checked', String(!frontsOn));
}

// Камера: трохи збоку й згори, щоб було видно глибину; при новому розмірі — підлаштувати
function fit(v, force) {
  const { THREE } = L;
  const s = v.size;
  const key = `${Math.round(s.x / 100)}:${Math.round(s.y / 100)}:${Math.round(s.z / 100)}`;
  if (!force && key === v.key) return;
  v.key = key;
  const r = Math.max(s.x, s.y, s.z * 1.4) / 1000;
  const target = new THREE.Vector3(0, s.y / 2000, 0);
  // Відстань — щоб влізло і по висоті, і по ширині (на вузькому телефоні ширина важливіша)
  const tanV = Math.tan((v.camera.fov * Math.PI) / 360);
  const dist = Math.max(s.y / 1000 / (2 * tanV), Math.hypot(s.x, s.z) / 1000 / (2 * tanV * v.camera.aspect)) * 1.12 + 0.3;
  v.camera.position.set(target.x - dist * 0.38, target.y + dist * 0.22, target.z + dist * 0.9);
  v.controls.target.copy(target);
  v.controls.minDistance = r * 0.5;
  v.controls.maxDistance = r * 5 + 1;
  v.floor.scale.setScalar(Math.max(s.x, s.z) / 1000 * 1.3 + 0.6);
  const R = Math.hypot(s.x, s.y, s.z) / 2000 + 0.3, sc = v.sun.shadow.camera;
  v.sun.position.set(-R * 0.9, R * 1.8, R * 1.6);
  v.sun.target.position.set(0, s.y / 2000, 0);
  sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.near = 0.05; sc.far = R * 5;
  sc.updateProjectionMatrix();
  v.controls.update();
}

function material(v, mat, deco) {
  const { THREE } = L;
  const key = typeof mat === 'string' ? mat : 'x';
  const d = mat === 'c' ? deco.c : mat === 'f' ? deco.f : mat === 'u' ? deco.u || deco.f : null;
  const k = d ? `${mat}:${d.k || d.c}` : key;
  if (v.mats.has(k)) return v.mats.get(k);
  let m;
  if (d) {
    m = new THREE.MeshStandardMaterial({ color: d.c || '#d9cfbf', roughness: 0.6 });
    if (d.img) {
      let t = v.texs.get(d.img);
      if (!t) {
        t = new THREE.TextureLoader().load(d.img, () => v.kick());
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        v.texs.set(d.img, t);
      }
      m.map = t;
      m.color.set('#ffffff');
    }
  } else if (mat === 'mirror') m = new THREE.MeshStandardMaterial({ color: '#eef4f6', roughness: 0.12, metalness: 0.15, envMapIntensity: 1.6, emissive: '#c4d6de', emissiveIntensity: 0.45 }); // світле дзеркало, не сіра пляма
  else if (mat === 'lacobel') m = new THREE.MeshStandardMaterial({ color: '#f3efe7', roughness: 0.15 });
  else if (mat === 'glass') m = new THREE.MeshStandardMaterial({ color: '#cfe3ea', roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.55 });
  else if (mat === 'wall') m = new THREE.MeshStandardMaterial({ color: '#ebe2d3', roughness: 1 }); // стіни трохи темніші за меблі, щоб читались
  else if (mat === 'back') m = new THREE.MeshStandardMaterial({ color: '#f1ebe1', roughness: 0.9 });
  else if (mat === 'metal') m = new THREE.MeshStandardMaterial({ color: '#b9bec3', roughness: 0.35, metalness: 0.7 });
  else if (mat === 'dark') m = new THREE.MeshStandardMaterial({ color: '#2b2b2b', roughness: 0.4, metalness: 0.5 });
  else m = new THREE.MeshStandardMaterial({ color: /^#/.test(mat) ? mat : '#d9cfbf', roughness: 0.6, metalness: /^#(b9|2f|f6)/i.test(mat) ? 0.5 : 0 });
  v.mats.set(k, m);
  return m;
}

// Текстура декору — 600 мм на повтор, однаково на всіх гранях (UV у міліметрах)
function uvScale(geo, w, h, d) {
  const uv = geo.attributes.uv;
  // BoxGeometry: грані +x,-x (d×h), +y,-y (w×d), +z,-z (w×h)
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) {
    const j = f * 4 + i;
    uv.setXY(j, uv.getX(j) * dims[f][0] / 600, uv.getY(j) * dims[f][1] / 600);
  }
  uv.needsUpdate = true;
}

/** Показати 3D замість схеми. host — svg схеми (ховається), parts — панелі, deco — { c, f } декори, size — { x, y, z } габарит у мм. */
export async function show3d(host, parts, deco, size) {
  await lib();
  const { THREE } = L;
  if (!V || V.host !== host) V = init(host);
  host.style.display = 'none';
  V.box.hidden = false;
  if (V.model) {
    V.scene.remove(V.model);
    V.model.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  const model = new THREE.Group();
  const fronts = new THREE.Group();
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x5c4c36, transparent: true, opacity: 0.4 });
  const walls = [];
  const ox = -(size.cx ?? size.x / 2), oz = -(size.cz ?? size.z / 2);
  for (const p of parts) {
    const w = Math.max(1, p.w), h = Math.max(1, p.h), d = Math.max(1, p.d ?? p.z1 - p.z0);
    let mesh;
    if (p.rod) {
      const g = new THREE.CylinderGeometry(12, 12, w, 16);
      g.rotateZ(Math.PI / 2);
      mesh = new THREE.Mesh(g, material(V, 'metal', deco));
    } else {
      const g = new THREE.BoxGeometry(w, h, d);
      if (p.mat === 'c' || p.mat === 'f' || p.mat === 'u') uvScale(g, w, h, d);
      mesh = new THREE.Mesh(g, material(V, p.mat || '#d9cfbf', deco));
      if (w > 30 && h > 30 && !['mirror', 'wall', 'glass'].includes(p.mat)) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), edgeMat));
    }
    // Кухня: центр у плані (cx, cz) і поворот уздовж стіни; інші — від лівого заднього кута
    if (p.cx !== undefined) { mesh.position.set(ox + p.cx, p.y + h / 2, oz + p.cz); mesh.rotation.y = p.rot || 0; }
    else mesh.position.set(ox + p.x + w / 2, p.y + h / 2, oz + p.z0 + d / 2);
    if (p.n) { mesh.userData.n = p.n; walls.push(mesh); } else { mesh.castShadow = true; mesh.receiveShadow = true; }
    (p.front ? fronts : model).add(mesh);
  }
  model.add(fronts);
  model.scale.setScalar(0.001);
  V.scene.add(model);
  V.model = model;
  V.fronts = fronts;
  V.walls = walls;
  V.size = size;
  applyFronts(V);
  resize(V);
  fit(V, false);
  V.kick();
}

/** Сховати 3D, повернути схему. */
export function hide3d() {
  if (!V) return;
  V.box.hidden = true;
  V.host.style.display = '';
}

/**
 * Прямокутники вигляду спереду (зі схеми) → 3D-панелі. D — глибина виробу.
 * inside — прямокутники виду «наповнення», front — виду «фасади/двері» (з нього беремо лише фасади, профілі, ручки).
 */
export function fromFront(inside, front, D) {
  const parts = [];
  const add = (r, z0, z1, mat, extra = {}) => parts.push({ x: r.x, y: r.y, w: r.w, h: r.h, z0, z1, mat, ...extra });
  for (const r of inside) {
    const c = r.cls;
    if (c === 'pan strip') add(r, D - 18, D, r.mat || 'c'); // планка спереду, товщина ДСП
    else if (c === 'pan') add(r, 0, D, r.mat || 'c');
    else if (c === 'back') add(r, 0, 4, 'back');
    else if (c === 'plinth') add(r, D - 78, D - 60, r.mat || 'c');
    else if (c === 'drw') add(r, D - 50, D - 32, r.mat || 'c');
    else if (c === 'hdl') add(r, D - 32, D - 22, 'dark');
    else if (c === 'leg') { add(r, D - 90, D - 50, 'dark'); add(r, 50, 90, 'dark'); }
    else if (c === 'wallN') { // стіни ніші: бокові й задня; ховаються, коли дивишся з-за них
      const L = r.x < 0;
      add(r, -60, D + 80, 'wall', { n: L ? [1, 0] : [-1, 0] });
      if (L) add({ x: r.x, y: r.y, w: 0, h: r.h }, -60, -20, 'wall', { wallBack: true, n: [0, 1] });
    }
    else if (c === 'rod') parts.push({ x: r.x, y: r.y - 12, w: r.w, h: 24, z0: D / 2 - 12, z1: D / 2 + 12, rod: true });
  }
  for (const r of front) {
    const c = r.cls;
    const dz = r.dz || 0;
    if (/^door/.test(c)) add(r, D + 2 + dz, D + 20 + dz, /mirror/.test(c) ? 'mirror' : /lacobel/.test(c) ? 'lacobel' : r.mat || 'f', { front: true });
    else if (c === 'prof') add(r, D + 1 + dz, D + 23 + dz, r.mat || 'metal', { front: true });
    else if (c === 'hdl') add(r, D + 20 + dz, D + 42 + dz, 'dark', { front: true });
  }
  const bw = parts.find((p) => p.wallBack), rw = parts.find((p) => p.mat === 'wall' && p.n && p.n[0] < 0);
  if (bw && rw) bw.w = rw.x + rw.w - bw.x;
  return parts;
}
