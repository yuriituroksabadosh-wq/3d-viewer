import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';

// Модель з БАЗИСу у форматі GLB (конвертується з .dae скриптом tools/convert-dae.mjs).
// Одиниці файлу — мм, вісь Y вгору (як і в JSON-моделях).
//
// БАЗИС ріже кожну деталь на кілька сіток (пласть, крайки, матеріали окремо),
// тому «деталь» тут — найближчий іменований вузол, а не окрема сітка.

// Розбирання дворівневе: блоки розходяться між собою (GROUP), деталі — всередині блоку (INNER)
const EXPLODE_FACTOR = 1;
const EXPLODE_GROUP = 0;    // блоки між собою — тепер розкладаються в ряд (див. «Розкладка блоків»)
const EXPLODE_BLOCK_GAP = 220; // проміжок між розібраними блоками, мм
const EXPLODE_LIFT = 180;      // на скільки стільниця й раковина піднімаються над розібраним блоком, мм
const EXPLODE_INNER = 0.3; // деталі всередині блоку: частка відстані до центру блоку
const EXPLODE_GAP = 90;      // мінімальний відступ кожної плити, мм
const HIGHLIGHT = new THREE.Color(0x2f6fd6);

// БАЗИС пише назву так: «Назва\rАртикул» (інколи ще дубль через табуляцію)
function splitName(raw) {
  const [head, ...rest] = String(raw || '').split('\r');
  let title = head.split('\t')[0].trim();
  // Хвости від assimp: «Фасад_4» (номер дубля), «Стиралка_Bosch_…» (пробіли замінені на _)
  title = title.replace(/_\d+$/, '');
  if (!title.includes(' ') && title.includes('_')) title = title.replace(/_/g, ' ').trim(); // «Замір_» → «Замір»
  return { title, article: rest.join(' ').trim() };
}

// Технічні назви вузлів, які не варто показувати замовнику
function isMeaningful(name) {
  const n = splitName(name).title;
  return n !== ''
    && !/^\d+$/.test(n)
    && !/^\d+x\d+$/i.test(n)
    && !/^(node|mesh)([ _][0-9]+)?( instance)?$/i.test(n)
    && !/^(model|модель)$/i.test(n);
}

// Найближчий іменований вузол (сам обʼєкт або предок)
function partNode(obj) {
  for (let o = obj; o; o = o.parent) if (isMeaningful(o.name)) return o;
  return obj;
}

// Чи є серед предків вузол, назва якого підходить під правило
function hasAncestor(obj, test) {
  for (let o = obj; o; o = o.parent) if (test(splitName(o.name).title.toLowerCase())) return true;
  return false;
}

// Атрибут у Float32 (meshopt-квантизовані Int16/Int8 не можна трансформувати й зливати як є)
function toFloat(attr) {
  const n = attr.count;
  const s = attr.itemSize;
  const out = new Float32Array(n * s);
  const get = [attr.getX, attr.getY, attr.getZ, attr.getW];
  for (let i = 0; i < n; i++) for (let k = 0; k < s; k++) out[i * s + k] = get[k].call(attr, i);
  return new THREE.BufferAttribute(out, s);
}

// Зливає кілька сіток в одну геометрію у світових координатах
function mergeWorld(list) {
  const withUv = list.some((m) => m.geometry.attributes.uv);
  const geoms = list.map((m) => {
    const src = m.geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', toFloat(src.attributes.position));
    if (src.attributes.normal) g.setAttribute('normal', toFloat(src.attributes.normal));
    else g.computeVertexNormals();
    if (withUv) {
      g.setAttribute('uv', src.attributes.uv ? toFloat(src.attributes.uv)
        : new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 2), 2));
    }
    const index = src.index
      ? Array.from(src.index.array)
      : Array.from({ length: src.attributes.position.count }, (_, i) => i);
    g.setIndex(index);
    g.applyMatrix4(m.matrixWorld);
    return g;
  });
  return geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
}

// Кріплення й обробки всередині деталей — у режимі «як бачить клієнт» ховаються
const TECHNICAL = /^(#[0-9]+ *)?(шкант|конфірмат|комформат|конфирмат|мініфікс|минификс|дюбель|отвір|отверстие|саморіз|саморез|шуруп|стяжк|полкотримач|ексцентрик|линия стыка|лінія стику)/i;

// «Фасад…», «двері», а також з префіксом модуля: «МН_1_Фасад_1», «Пенал 2 Фасад» (№30/2)
const isFacadeName = (n) => n.startsWith('фасад') || n === 'двері';
// Сама деталь з префіксом модуля: «МН_1_Фасад_1», «МВ_2_В1_Фасад_Л», «Пенал_2_Фасад_внут» (№30/2) —
// «Фасад» останнім словом (далі лише короткий хвіст). Модуль «МН - 2 Фасад + Шух» (№54) — ні; фальш-фасад нерухомий
const isOwnFacadeName = (n) => /(^|[\s_])фасад([\s_][a-zа-яіїєґ0-9]{1,5})?$/.test(n) && !/фальш/.test(n);
const isRoomName = (n) => n === 'стіна' || n === 'заміри' || n === 'замір';

// ---- Кріплення, яких немає в .dae: шканти, конфірмати, мініфікси, дюбелі ----
// shape: профіль (радіус, відстань від точки кріплення) для тіла обертання — як виглядає насправді
const V2 = (x, y) => new THREE.Vector2(x, y);
const FASTENER_TYPES = [
  // шкант: фаски на торцях
  { re: /шкант/i, color: 0xd9b98a, metal: 0, d: 8, l: 30,
    shape: (r, l) => [V2(0, 0), V2(r - 0.8, 0), V2(r, 0.8), V2(r, l - 0.8), V2(r - 0.8, l), V2(0, l)] },
  // конфірмат: потайний капелюшок Ø10 урівень з пластю, гладка шийка, різьба, гострий кінець
  { re: /конфірмат|конфирмат|комформат/i, color: 0x9aa0a6, metal: 0.8, d: 7, l: 50,
    shape: (r, l) => [V2(0, 0), V2(5, 0), V2(5, 1.2), V2(2.6, 3.5), V2(2.6, 10), V2(r, 11), V2(r, l - 3), V2(1, l), V2(0, l)] },
  { re: /мініфікс|минификс/i, color: 0xb7bcc2, metal: 0.8, d: 15, l: 13 },
  { re: /дюбель/i, color: 0xe6e2da, metal: 0, d: 8, l: 30 },
  // саморіз: напівпотайний капелюшок Ø2d, гострий кінець
  { re: /саморіз|саморез|шуруп/i, color: 0x8d9298, metal: 0.8, d: 4, l: 16,
    shape: (r, l) => [V2(0, 0), V2(2 * r, 0), V2(2 * r, 0.7), V2(r, 2.2), V2(r, l - 2), V2(0.4, l), V2(0, l)] },
];

// Мініфікс (Hettich Rastex + болт Twister): у БАЗИСі є лише болт; ексцентрик домальовуємо самі.
const MINIFIX_RE = /twister|rastex/i;

// Габарити плит. Плита в .dae — це кілька сіток-граней (пласті, крайки) під одним вузлом,
// тому коробку збираємо по вузлу-деталі, а не по окремій сітці.
function boardBoxes(root) {
  const byNode = new Map();
  root.traverse((o) => {
    if (!o.isMesh || !o.parent) return;
    const names = [].concat(o.material).map((m) => (m && m.name) || '').join(' ');
    if (!/дсп|хдф|мдф|двп|стільниц|столешн|крайка|kronospan|egger|swiss|cleaf/i.test(names)) return;
    const b = new THREE.Box3().setFromObject(o);
    const prev = byNode.get(o.parent);
    byNode.set(o.parent, prev ? prev.union(b) : b);
  });
  return [...byNode.values()].filter((b) => { const s = b.getSize(new THREE.Vector3()); return Math.min(s.x, s.y, s.z) >= 5; });
}

// Будова за кресленнями Hettich (viyar.ua):
//  • Twister DU 232 (9047644): 44 мм; різьба Ø6 × 11 — у боковину; фланець Ø7,3 × 1,5 на стику,
//    рифлений комірець до 4,5; шийка Ø3,5; рифлена втулка 11,5; голівка Ø6,3 × 2,8; від фланця до кінця голівки 33.
//  • Rastex 15/18 (9056599): Ø15, висота 13, урівень із пластю; вісь болта — 9 мм від пласті (середина 18 мм);
//    голівка входить за 7 мм від центру → центр ексцентрика 24 мм від стику.
// Перевірено на моделі: точка з БАЗИСу лежить на площині стику, на РЕБРІ полиці (а не на осі отвору);
// −X — у боковину. Тому вісь болта ставимо посередині товщини полиці, ексцентрик відкритий на пласті,
// протилежній тій, на якій лежить точка.
const TW_SHELF = 33, TW_SIDE = 11, CAM_DIST = 24, CAM_R = 7.5, CAM_H = 13;
const AXES = ['x', 'y', 'z'];
const thinAxis = (b) => { const s = b.getSize(new THREE.Vector3()); return s.x <= s.y && s.x <= s.z ? 'x' : s.y <= s.z ? 'y' : 'z'; };

function addMinifix(root, f, boxes, cache) {
  const ax = new THREE.Vector3(...f.ax).normalize(); // від стику в полицю; −ax — у боковину
  const p = new THREE.Vector3(...f.p);
  const up = new THREE.Vector3(0, 1, 0);
  const k = AXES[[Math.abs(ax.x), Math.abs(ax.y), Math.abs(ax.z)].indexOf(Math.max(Math.abs(ax.x), Math.abs(ax.y), Math.abs(ax.z)))];
  // Полиця: її торець лежить на площині стику, товщина — не вздовж болта, і вона поруч із точкою
  const probe = p.clone().addScaledVector(ax, 5);
  const shelf = boxes.find((b) => thinAxis(b) !== k
    && Math.abs((ax[k] > 0 ? b.min[k] : b.max[k]) - p[k]) < 0.6
    && b.clone().expandByScalar(0.6).containsPoint(probe));
  if (!cache.boltGeo) {
    // Twister за кресленням; y = 0 — кінець голівки, y = 33 — фланець на стику, далі різьба в боковині
    const F = TW_SHELF, E = F + TW_SIDE;
    cache.boltGeo = new THREE.LatheGeometry([
      V2(0, 0), V2(2.9, 0.3), V2(3.15, 1), V2(3.15, 2.5), V2(1.75, 2.8), // голівка Ø6,3
      V2(1.75, 14.3), V2(3.3, 14.5), V2(3.3, 25.6), V2(1.75, 25.8), // втулка 11,5
      V2(1.75, F - 4.5), V2(3.25, F - 4.5), V2(3.25, F - 1.5), V2(3.65, F - 1.5), V2(3.65, F), // комірець, фланець Ø7,3
      V2(3, F), V2(3, E - 1.5), V2(1.5, E), V2(0, E), // різьба Ø6 × 11
    ], 16);
    cache.camGeo = new THREE.CylinderGeometry(CAM_R, CAM_R, CAM_H, 24);
    cache.slotGeo = new THREE.BoxGeometry(6, 0.6, 1.8); // хрестовий шліц
    cache.slotGeo2 = new THREE.BoxGeometry(1.8, 0.6, 6);
    cache.metal = new THREE.MeshStandardMaterial({ color: 0xb7bcc2, metalness: 0.8, roughness: 0.4, name: 'Мініфікс' });
    cache.dark = new THREE.MeshStandardMaterial({ color: 0x55595e, metalness: 0.6, roughness: 0.5, name: 'Мініфікс (шліц)' });
  }
  // Вісь болта: посередині товщини полиці (якщо полицю знайдено)
  const q = p.clone();
  let camDir = null;
  if (shelf) {
    const t = thinAxis(shelf);
    const mid = (shelf.min[t] + shelf.max[t]) / 2;
    // точка лежить на одній пласті — ексцентрик відкритий на протилежній
    const sign = p[t] > mid ? -1 : 1;
    q[t] = mid;
    camDir = new THREE.Vector3(); camDir[t] = sign;
    var faceAt = sign > 0 ? shelf.max[t] : shelf.min[t];
    var tKey = t;
  }
  const bolt = new THREE.Object3D();
  bolt.name = f.name;
  const bm = new THREE.Mesh(cache.boltGeo, cache.metal);
  bm.quaternion.setFromUnitVectors(up, ax.clone().negate()); // від голівки до боковини
  bm.position.copy(q).addScaledVector(ax, TW_SHELF); // кінець голівки — 33 мм від стику
  bolt.add(bm);
  root.add(bolt);
  if (camDir) {
    const cam = new THREE.Object3D();
    cam.name = 'Мініфікс Rastex 15 (ексцентрик)';
    const c = q.clone().addScaledVector(ax, CAM_DIST);
    c[tKey] = faceAt - camDir[tKey] * (CAM_H / 2 + 0.1); // урівень із пластю
    const cm = new THREE.Mesh(cache.camGeo, cache.metal);
    cm.quaternion.setFromUnitVectors(up, camDir);
    cm.position.copy(c);
    cam.add(cm);
    for (const g of [cache.slotGeo, cache.slotGeo2]) { // хрестовий шліц на видимому торці
      const sm = new THREE.Mesh(g, cache.dark);
      sm.quaternion.copy(cm.quaternion);
      sm.position.copy(c).addScaledVector(camDir, CAM_H / 2);
      cam.add(sm);
    }
    root.add(cam);
  }
}

// Стяжка-полицетримач Muller Mfix (видно з нижньої пласті полиці, тому не «технічна»).
const SURFACE_TIE_RE = /mfix/i;
// Будова (viyar.ua, «Стяжка Mfix пластик 18мм», тип «полицетримач», глибина свердління 14 мм):
// пластиковий корпус Ø20 утоплений знизу в полицю біля стику, зверху (з пласті) видно металевий
// ексцентрик зі шліцом; у відкритий бік корпусу заходить металевий штир із боковини.
function addSurfaceTie(root, f, cache) {
  const R = 10, H = 14, X0 = R; // радіус корпусу, глибина, центр від стику
  if (!cache.tieGeo) {
    cache.tieGeo = {
      body: new THREE.CylinderGeometry(R, R, H, 24).translate(X0, -H / 2 + 0.2, 0), // y < 0 — усередину полиці
      cam: new THREE.CylinderGeometry(7, 7, 0.6, 24).translate(X0, 0.5, 0), // ексцентрик урівень із пластю
      slot: new THREE.BoxGeometry(9, 0.4, 1.6).translate(X0, 0.9, 0),
      pin: new THREE.CylinderGeometry(2.5, 2.5, 22, 12).rotateZ(Math.PI / 2).translate(1, -7, 0), // штир: 10 мм у боковині
    };
    cache.tieMetal = new THREE.MeshStandardMaterial({ color: 0xb7bcc2, metalness: 0.8, roughness: 0.35, name: 'Стяжка Mfix (метал)' });
    cache.tieDark = new THREE.MeshStandardMaterial({ color: 0x55595e, metalness: 0.6, roughness: 0.5, name: 'Стяжка Mfix (шліц)' });
    cache.tiePlastic = {};
  }
  const color = /біл|бел/i.test(f.name) ? 0xf1f0ec : /сір|сер/i.test(f.name) ? 0x9a9da1 : /беж/i.test(f.name) ? 0xe8dcc0
    : /горіх|корич/i.test(f.name) ? 0x5a4334 : 0x1d1f22;
  cache.tiePlastic[color] = cache.tiePlastic[color] || new THREE.MeshStandardMaterial({ color, metalness: 0, roughness: 0.6, name: 'Стяжка Mfix (пластик)' });
  // Локальні осі (перевірено на моделі): точка — на ребрі стику на нижній пласті полиці,
  // X — від стику вглиб полиці, Y — з пласті назовні (униз), Z — уздовж стику. Корпус — у бік −Y.
  const ax = new THREE.Vector3(...f.ax).normalize();
  const ay = new THREE.Vector3(...(f.ay || [0, -1, 0])).normalize();
  const az = new THREE.Vector3().crossVectors(ax, ay);
  const node = new THREE.Object3D();
  node.name = f.name;
  new THREE.Matrix4().makeBasis(ax, ay, az).setPosition(...f.p).decompose(node.position, node.quaternion, node.scale);
  const g = cache.tieGeo;
  node.add(new THREE.Mesh(g.body, cache.tiePlastic[color]), new THREE.Mesh(g.cam, cache.tieMetal),
    new THREE.Mesh(g.slot, cache.tieDark), new THREE.Mesh(g.pin, cache.tieMetal));
  root.add(node);
}

// Петля-кріплення (у .dae порожній вузол «Завіса …», точка — зі скрипта): чашка в фасаді + плече в корпусі.
// Осі з БАЗИСу (№49): точка на внутрішній пласті фасаду, 15 мм від краю з петлями; X — з фасаду вглиб корпусу,
// Y — від краю всередину фасаду. Назви «Чашка»/«Плече» — щоб findOpeners рухав чашку з дверима, а плече лишав.
const HINGE_FASTENER_RE = /завіс|петл/i;
function addHinge(root, f, cache) {
  if (!cache.hinge) {
    const metal = new THREE.MeshStandardMaterial({ color: 0xb7bcc2, metalness: 0.8, roughness: 0.35, name: 'Петля (метал)' });
    cache.hinge = {
      metal,
      cup: new THREE.CylinderGeometry(17.5, 17.5, 12, 24).rotateZ(Math.PI / 2).translate(-6, 7.5, 0), // у товщі фасаду
      arm: new THREE.BoxGeometry(12, 52, 16).translate(7, -14, 0), // від чашки до боковини
    };
  }
  const ax = new THREE.Vector3(...f.ax).normalize();
  const ay = new THREE.Vector3(...(f.ay || [0, 0, 1])).normalize();
  const az = new THREE.Vector3().crossVectors(ax, ay);
  const node = new THREE.Object3D();
  node.name = f.name;
  new THREE.Matrix4().makeBasis(ax, ay, az).setPosition(...f.p).decompose(node.position, node.quaternion, node.scale);
  for (const [name, geo] of [['Чашка', cache.hinge.cup], ['Плече', cache.hinge.arm]]) {
    const piece = new THREE.Object3D();
    piece.name = name;
    piece.add(new THREE.Mesh(geo, cache.hinge.metal));
    node.add(piece);
  }
  root.add(node);
}

function addFasteners(root, list) {
  const cache = new Map();
  const mfCache = {};
  let boxes = null;
  const up = new THREE.Vector3(0, 1, 0);
  for (const f of list) {
    if (HINGE_FASTENER_RE.test(f.name || '') && Array.isArray(f.p) && Array.isArray(f.ax)) {
      addHinge(root, f, mfCache);
      continue;
    }
    if (MINIFIX_RE.test(f.name || '') && Array.isArray(f.p) && Array.isArray(f.ax)) {
      boxes = boxes || boardBoxes(root);
      addMinifix(root, f, boxes, mfCache);
      continue;
    }
    if (SURFACE_TIE_RE.test(f.name || '') && Array.isArray(f.p) && Array.isArray(f.ax)) {
      addSurfaceTie(root, f, mfCache);
      continue;
    }
    const type = FASTENER_TYPES.find((t) => t.re.test(f.name || ''));
    if (!type || !Array.isArray(f.p) || !Array.isArray(f.ax)) continue; // решта (ручки, ніжки) вже має геометрію
    // Розмір з назви: «8х30 мм», «6,4х50 мм»
    const m = /([0-9]+(?:[.,][0-9]+)?) *[хx×] *([0-9]+(?:[.,][0-9]+)?)/i.exec(f.name);
    const d = m ? parseFloat(m[1].replace(',', '.')) : type.d;
    const l = m ? parseFloat(m[2].replace(',', '.')) : type.l;
    const key = `${type.color}|${d}|${l}`;
    if (!cache.has(key)) {
      cache.set(key, {
        // Тіло обертання від точки кріплення (y = 0) вздовж осі; без профілю — просто циліндр
        geo: type.shape
          ? new THREE.LatheGeometry(type.shape(d / 2, l), 16)
          : new THREE.CylinderGeometry(d / 2, d / 2, l, 14).translate(0, l / 2, 0),
        mat: new THREE.MeshStandardMaterial({ color: type.color, metalness: type.metal, roughness: 0.5, name: f.name }),
      });
    }
    const { geo, mat } = cache.get(key);
    // Вісь кріплення в БАЗИСі — локальна X (перевірено: так усі шканти й конфірмати перетинають стик плит)
    const axis = new THREE.Vector3(...f.ax).normalize();
    const node = new THREE.Object3D();
    node.name = f.name;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.quaternion.setFromUnitVectors(up, axis);
    mesh.position.set(...f.p); // від точки кріплення вздовж осі
    node.add(mesh);
    root.add(node);
  }
  root.updateMatrixWorld(true);
}

/** «ДСП лам. Kronospan 0101 PE Білий фасадний 18мм … 2800х2070х18 мм» → «ДСП лам. Kronospan 0101 PE Білий фасадний» */
function shortMaterial(name) {
  const cut = name.search(/ [0-9]+([.,][0-9]+)? ?мм| [0-9]{3,4} ?[хx×] ?[0-9]| [+] | (вологост|ВОЛОГОСТ)/);
  return (cut > 0 ? name.slice(0, cut) : name).trim();
}

/** Мініатюра для кнопки вибору матеріалу: шматок текстури (dataURL) або CSS-колір. */
function swatchOf(m) {
  try {
    const img = m.map && m.map.image;
    if (img && img.width) {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const side = Math.min(img.width, img.height, 512);
      c.getContext('2d').drawImage(img, 0, 0, side, side, 0, 0, 64, 64);
      return `center/cover url(${c.toDataURL('image/jpeg', 0.8)})`;
    }
  } catch { /* текстура недоступна — беремо колір */ }
  return m.color ? `#${m.color.getHexString()}` : '#ccc';
}

/**
 * Шукає, що відкривається, — незалежно від повороту шафи (Г-, П-подібні кухні, кути).
 * Для кожного фасаду: вісь товщини = куди він дивиться; «назовні» — бік ручки,
 * а без ручки — бік, протилежний петлям (для шухляди — протилежний ящику).
 * Двері: вісь повороту — вздовж сторони з петлями; напрям повороту перевіряємо пробним поворотом
 * (вільний край має йти назовні). Шухляда: висувається назовні.
 */
function findOpeners(parts) {
  const by = (re) => parts.filter((p) => p.key !== 'room' && re.test(p.name.title));
  // Петля в БАЗИСі — збірка: плече, чашка («Объект 2»), планка. Частини часто без слова «петля» в назві,
  // тож беремо все, що лежить усередині збірки-петлі
  // Вузол із фасадами всередині — це блок (буває, що блок названо «Петля…»), а не збірка петлі
  const withFacade = new Set();
  for (const p of parts) if (p.key === 'facade') for (let o = p.node; o; o = o.parent) withFacade.add(o);
  const hingeRoot = (p) => {
    let root = null;
    for (let o = p.node; o && !withFacade.has(o); o = o.parent) if (/петл|завіс/i.test(splitName(o.name).title)) root = o;
    return root;
  };
  const hinges = parts.filter((p) => p.key !== 'room' && p.key !== 'facade' && hingeRoot(p));
  const handles = by(/ручк/i);
  // Профільна ручка (U 9, Gola на фасаді), що лежить у шарі «Заміри»: у .dae вона без назви («Профиль_19»).
  // Тонкий профіль із «Замірів» на самій пласті фасаду — теж ручка (№30/2)
  const roomProfiles = parts.filter((p) => {
    // лише безіменний «Профиль» (так .dae пише еластичну ручку); Gola, лінзи, LED у «Замірах» — ні (вітрина №54)
    if (p.key !== 'room' || !/^(профиль|профіль)$/i.test(p.name.title.trim())) return false;
    const d = [p.size.x, p.size.y, p.size.z].sort((a, b) => a - b);
    return d[0] <= 40 && d[1] <= 60 && d[2] >= 80 && d[2] <= 3000;
  });
  // Вбудована посудомийна машина (фасад на ній без петель відкидається донизу)
  const APPL = /посуд|dishwash|пмм|посудомий/i;
  const appliances = parts.filter((p) => p.key !== 'room' && p.key !== 'facade' && (APPL.test(p.name.title) || hasAncestor(p.node, (n) => APPL.test(n))));
  // Вбудований холодильник: його петлі в модель не входять — двері пенала відчиняємо на петлях холодильника
  const FRIDGE = /холодильн|fridge|морозильн/i;
  const fridges = parts.filter((p) => p.key !== 'room' && p.key !== 'facade' && (FRIDGE.test(p.name.title) || hasAncestor(p.node, (n) => FRIDGE.test(n))));
  const allFurn = new THREE.Box3();
  for (const p of parts) if (p.key !== 'room') allFurn.union(p.box);
  const furnMid = allFurn.getCenter(new THREE.Vector3());
  // Шухляда: деталі з «ящик» у назві і вся система висування (TANDEMBOX, LEGRABOX…) — крім напрямних, вони в корпусі
  const DRAWER_SYS = /ящик|яшик|шухляд|tandembox|legrabox|merivobox|metabox|antaro|intivo|innotech|arcitech|atira|modern ?box|модерн ?бокс/i;
  const RAIL = /направля|runner|movento|tandem.*направ|quadro/i;
  // Вирішує найближчий предок: «Шухляда…» всередині вузла «Направляючі…» (№49) — це ящик, а деталі самих
  // напрямних — ні. «Шухляда під телескопічні направляющі» — ящик, хоч і має «направля» в назві.
  const sysOf = (node) => {
    for (let o = node; o; o = o.parent) {
      const t = splitName(o.name).title.toLowerCase();
      if (DRAWER_SYS.test(t) && (!RAIL.test(t) || /^(шухляд|ящик|яшик)/.test(t))) return 'box';
      if (RAIL.test(t)) return 'rail';
    }
    return null;
  };
  const boxBits = parts.filter((p) => p.key !== 'facade' && p.key !== 'room' && sysOf(p.node) === 'box');
  // Шухляда — ціла група (найвищий вузол системи без фасадів усередині): дно верхньої шухляди не дістанеться нижній
  const drawerRoot = (p) => {
    let root = p.node;
    for (let o = p.node; o && !withFacade.has(o); o = o.parent) if (DRAWER_SYS.test(o.name || '')) root = o;
    return root;
  };
  const drawerGroups = new Map();
  for (const p of boxBits) {
    const r = drawerRoot(p);
    if (!drawerGroups.has(r)) drawerGroups.set(r, { parts: [], box: new THREE.Box3() });
    const g = drawerGroups.get(r);
    g.parts.push(p);
    g.box.union(p.box);
  }
  // Куди їде шухляда — уздовж боковин ящика (найдовший горизонтальний вимір «Бок…»). Інакше сусідній фасад,
  // повернутий боком (планка біля столу на №49), забирав собі шухляду, що стоїть поруч
  for (const g of drawerGroups.values()) {
    const side = g.parts.find((p) => /^бок/i.test(p.name.title.trim()));
    g.slide = side ? (side.size.x > side.size.z ? 0 : 2) : null;
  }
  const used = new Set();
  const openers = [];
  const AX = ['x', 'y', 'z'];
  const unit = (i, s = 1) => new THREE.Vector3(i === 0 ? s : 0, i === 1 ? s : 0, i === 2 ? s : 0);

  // Кожна петля (вся збірка) належить одному фасаду — тому, в якому сидить її чашка: найбільший перетин
  // габаритів частин петлі з фасадом. Найближчий фасад тут помиляється: у кутових шафах поруч стоїть
  // нерухома фальшпанель, і петля «під фальшпанель» до неї ближча, ніж до дверей.
  const facadesList = parts.filter((p) => p.key === 'facade');
  const assemblies = new Map();
  for (const hg of hinges) {
    const r = hingeRoot(hg);
    if (!assemblies.has(r)) assemblies.set(r, []);
    assemblies.get(r).push(hg);
  }
  const overlap = (a, b) => {
    const dx = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
    const dy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
    const dz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
    return dx > 0 && dy > 0 && dz > 0 ? dx * dy * dz : 0;
  };
  const hingeOwner = new Map();
  for (const pieces of assemblies.values()) {
    let best = null;
    let bestV = 0;
    for (const f of facadesList) {
      const fb = f.box.clone().expandByScalar(1);
      // Чашка («Объект 2») сидить у дверях; планка й плече — на корпусі/фальшпанелі, їх не рахуємо, якщо чашка є
      const cups = pieces.filter((p) => /^(объект|об'єкт|чашк)/i.test(p.name.title.trim()));
      const v = (cups.length ? cups : pieces).reduce((s, p) => s + overlap(p.box, fb), 0);
      if (v > bestV) { bestV = v; best = f; }
    }
    if (!best) {
      // Перетину немає — найближчий фасад (як раніше)
      const c = pieces.reduce((acc, p) => acc.add(p.center), new THREE.Vector3()).multiplyScalar(1 / pieces.length);
      let bestD = 160;
      for (const f of facadesList) {
        const d = f.box.distanceToPoint(c);
        if (d < bestD) { bestD = d; best = f; }
      }
    }
    if (best) for (const p of pieces) hingeOwner.set(p, best);
  }

  for (const f of facadesList) {
    const b = f.box;
    const s = f.size;
    // Вісь товщини фасаду (t) і горизонтальна вісь у його площині (u); вертикаль — y
    const t = s.x <= s.y && s.x <= s.z ? 0 : s.z <= s.y ? 2 : 1;
    if (t === 1) continue; // горизонтально лежачий «фасад» (кришка тощо) не відчиняємо
    const u = t === 0 ? 2 : 0;
    const T = AX[t];
    const U = AX[u];
    const inPlane = (c, pad) => c[U] > b.min[U] - pad && c[U] < b.max[U] + pad && c.y > b.min.y - pad && c.y < b.max.y + pad;

    const near = hinges.filter((h) => !used.has(h) && hingeOwner.get(h) === f);
    // Ручки: у площині фасаду, не далі ніж 80 мм від нього по товщині (з будь-якого боку)
    const hs = handles.filter((h) => !used.has(h) && inPlane(h.center, 10)
      && Math.abs(h.center[T] - f.center[T]) < s[T] / 2 + 80)
      .concat(roomProfiles.filter((h) => !used.has(h) && inPlane(h.center, 10) && h.box.min.y > b.min.y - 10 && h.box.max.y < b.max.y + 10
        && Math.abs(h.center[T] - f.center[T]) < s[T] / 2 + 40));
    // Шухляда: групи, що перекриваються з фасадом у площині, з центром по висоті в межах фасаду, стоять за ним
    // (група вища за фасад — це блок з кількома шухлядами, тоді по деталях, як раніше)
    const fits = (bx) => {
      const c = bx.getCenter(new THREE.Vector3());
      return bx.max[U] > b.min[U] + 10 && bx.min[U] < b.max[U] - 10
        && c.y > b.min.y - 20 && c.y < b.max.y + 20 && Math.abs(c[T] - f.center[T]) < 700;
    };
    const box = near.length ? [] : [...drawerGroups.values()].filter((g) => g.slide == null || g.slide === t).flatMap((g) =>
      g.box.max.y - g.box.min.y <= s.y + 40 ? (fits(g.box) ? g.parts : []) : g.parts.filter((p) => fits(p.box)))
      .filter((p) => !used.has(p));
    // Без петель і шухляди, а за фасадом — посудомийна машина: фасад відкидається донизу разом із її дверцятами
    const app = near.length || box.length ? [] : appliances.filter((p) => !used.has(p)
      && p.box.max[U] > b.min[U] + 10 && p.box.min[U] < b.max[U] - 10 && p.box.max.y > b.min.y + 20 && p.box.min.y < b.max.y - 20
      && Math.abs(p.center[T] - f.center[T]) < 700);
    const fr = near.length || box.length || app.length ? [] : fridges.filter((p) => p.box.max[U] > b.min[U] + 10 && p.box.min[U] < b.max[U] - 10
      && p.box.max.y > b.min.y + 20 && p.box.min.y < b.max.y - 20 && Math.abs(p.center[T] - f.center[T]) < 800);
    // Ніша під посудомийку без самої машини в моделі (№30/2): модуль без боковин, фасад від цоколя ≥ 600 мм —
    // відкидається донизу, як дверцята посудомийки
    let dwNiche = false;
    if (!near.length && !box.length && !app.length && !fr.length && t !== 1 && s.y >= 600 && b.min.y < 200 && f.node && f.node.parent) {
      const mod = f.node.parent;
      const inMod = (n) => { for (let o = n; o; o = o.parent) if (o === mod) return true; return false; };
      const sib = parts.filter((p) => p !== f && inMod(p.node));
      dwNiche = sib.length > 0 && !sib.some((p) => /(^|[\s_])бок/i.test(p.name.title));
    }
    if (!near.length && !box.length && !app.length && !fr.length && !dwNiche) continue;

    // Куди «назовні»: бік ручки; інакше — від петель / від ящика
    const avg = (list) => list.reduce((acc, p) => acc + p.center[T], 0) / list.length;
    let outSign;
    if (hs.length) outSign = Math.sign(avg(hs) - f.center[T]) || 1;
    else if (near.length) {
      // Чашка сидить у самому фасаді — напрям «назовні» рахуємо по частинах петлі поза ним (плече, планка)
      const behind = near.filter((h) => !f.box.containsPoint(h.center));
      outSign = -(Math.sign(avg(behind.length ? behind : near) - f.center[T]) || -1);
    }
    else if (dwNiche) outSign = Math.sign(f.center[T] - furnMid[T]) || 1;
    else outSign = -(Math.sign(avg(box.length ? box : app.length ? app : fr) - f.center[T]) || -1);
    const out = unit(t, outSign);
    const innerT = f.center[T] - outSign * (s[T] / 2); // внутрішня площина фасаду

    if (app.length || dwNiche) {
      // Посудомийка: вісь — нижній край фасаду, верх іде назовні й донизу
      const axis = unit(u);
      const pivot = new THREE.Vector3();
      pivot[T] = innerT;
      pivot.y = b.min.y;
      const free = f.center.clone();
      free.y = b.max.y;
      const moved = free.clone().sub(pivot).applyAxisAngle(axis, 0.3).add(pivot).sub(free);
      const sign = moved.dot(out) >= 0 ? 1 : -1;
      // Разом із фасадом — тонкі деталі машини, що прилягають до нього (її дверцята)
      const door = app.filter((p) => Math.min(p.size.x, p.size.y, p.size.z) <= 60 && Math.abs(p.center[T] - f.center[T]) < 80);
      openers.push({ kind: 'door', axis, pivot, sign, maxAngle: THREE.MathUtils.degToRad(85), dir: out, facade: f, parts: [f, ...hs, ...door] });
      door.concat(hs).forEach((p) => used.add(p));
      continue;
    }

    if (fr.length) {
      // Двері холодильника: петлі — з боку, протилежного ручці; без ручки — з краю ближчого до торця кухні
      const low = hs.length ? hs.reduce((acc, h) => acc + h.center[U], 0) / hs.length > f.center[U] : f.center[U] < furnMid[U];
      const axis = unit(1);
      const pivot = new THREE.Vector3();
      pivot[T] = innerT + outSign * s[T];
      pivot[U] = low ? b.min[U] : b.max[U];
      const free = f.center.clone();
      free[U] = low ? b.max[U] : b.min[U];
      const moved = free.clone().sub(pivot).applyAxisAngle(axis, 0.3).add(pivot).sub(free);
      const sign = moved.dot(out) >= 0 ? 1 : -1;
      openers.push({ kind: 'door', axis, pivot, sign, maxAngle: THREE.MathUtils.degToRad(95), dir: out, facade: f, parts: [f, ...hs] });
      hs.forEach((p) => used.add(p));
      continue;
    }

    if (near.length) {
      const avgU = near.reduce((acc, h) => acc + h.center[U], 0) / near.length;
      const avgY = near.reduce((acc, h) => acc + h.center.y, 0) / near.length;
      const us = near.map((h) => h.center[U]);
      const ys = near.map((h) => h.center.y);
      const spreadU = Math.max(...us) - Math.min(...us);
      const spreadY = Math.max(...ys) - Math.min(...ys);
      const toSide = Math.min(avgU - b.min[U], b.max[U] - avgU) / Math.max(1, s[U]);
      const toEdgeY = Math.min(avgY - b.min.y, b.max.y - avgY) / Math.max(1, s.y);
      const horizontal = near.length > 1 ? spreadU > spreadY : toEdgeY < toSide;

      const pivot = new THREE.Vector3();
      // Вісь — на ЗОВНІШНЬОМУ куті фасаду: як справжня накладна петля, двері йдуть уперед і не виходять
      // за край корпусу (з віссю на внутрішньому куті зовнішній кут заходив у сусідню стіну, №49)
      pivot[T] = innerT + outSign * s[T];
      let axis;
      let maxDeg;
      const free = f.center.clone(); // точка на вільному краї — для перевірки напрямку
      if (horizontal) {
        const bottom = avgY < f.center.y;
        axis = unit(u);
        pivot.y = bottom ? b.min.y : b.max.y;
        free.y = bottom ? b.max.y : b.min.y;
        maxDeg = bottom ? 88 : 95;
      } else {
        const low = avgU < f.center[U];
        axis = unit(1);
        pivot[U] = low ? b.min[U] : b.max[U];
        free[U] = low ? b.max[U] : b.min[U];
        maxDeg = 95;
      }
      // Пробний поворот на +0,3 рад: якщо вільний край пішов назовні — знак «+», інакше «−»
      const moved = free.clone().sub(pivot).applyAxisAngle(axis, 0.3).add(pivot).sub(free);
      const sign = moved.dot(out) >= 0 ? 1 : -1;
      // Разом із дверима повертається лише окрема чашка («Объект 2»); плече й планка лишаються на корпусі
      const cups = near.filter((h) => /^(объект|об'єкт|чашк)/i.test(h.name.title.trim()) && overlap(h.box, f.box) > 0);
      openers.push({ kind: 'door', axis, pivot, sign, maxAngle: THREE.MathUtils.degToRad(maxDeg), dir: out, facade: f, parts: [f, ...hs, ...cups] });
      near.concat(hs).forEach((p) => used.add(p));
      continue;
    }

    const depth = Math.max(...box.map((p) => p.size[T]));
    openers.push({ kind: 'drawer', dir: out, slide: Math.max(150, depth * 0.75), facade: f, parts: [f, ...box, ...hs] });
    box.concat(hs).forEach((p) => used.add(p));
  }
  // Профільний фасад у БАЗИСі — дві деталі: рамка-профіль («Траектория…», на ній петлі й ручка) і наповнення
  // («Выталкивание…» — дзеркало/скло). Наповнення без власних петель їде разом із рамкою, в якій сидить.
  const moving = new Set(openers.flatMap((op) => op.parts));
  for (const f of facadesList) {
    if (moving.has(f)) continue;
    let best = null;
    let bestV = 0;
    for (const op of openers) {
      const fb = op.facade.box;
      const fs = op.facade.size;
      const t = fs.x <= fs.y && fs.x <= fs.z ? 0 : fs.z <= fs.y ? 2 : 1;
      if (t === 1 || f.size[AX[t]] > fs[AX[t]]) continue; // наповнення не товще за рамку
      const U = AX[t === 0 ? 2 : 0], T = AX[t];
      const c = f.center;
      if (c[U] < fb.min[U] || c[U] > fb.max[U] || c.y < fb.min.y || c.y > fb.max.y) continue;
      if (Math.abs(c[T] - op.facade.center[T]) > fs[T] / 2 + 30) continue;
      const v = overlap(f.box, fb.clone().expandByScalar(30));
      if (v > bestV) { bestV = v; best = op; }
    }
    if (best) { best.parts.push(f); moving.add(f); }
  }
  // Внутрішні шухляди (за дверима, без власного фасаду): висуваються в бік дверей, відкриваючи їх
  for (const g of drawerGroups.values()) {
    const free = g.parts.filter((p) => !used.has(p));
    if (free.length < 2) continue;
    const gb = g.box;
    const gc = gb.getCenter(new THREE.Vector3());
    let door = null;
    let best = 800;
    for (const op of openers) {
      if (op.kind !== 'door') continue;
      const f = op.facade;
      const ft = f.size.x <= f.size.y && f.size.x <= f.size.z ? 0 : f.size.z <= f.size.y ? 2 : 1;
      if (ft === 1) continue;
      const FU = AX[ft === 0 ? 2 : 0], FT = AX[ft];
      const ov = Math.min(gb.max[FU], f.box.max[FU]) - Math.max(gb.min[FU], f.box.min[FU]);
      if (ov < 0.5 * (gb.max[FU] - gb.min[FU])) continue;
      if (gc.y < f.box.min.y - 20 || gc.y > f.box.max.y + 20) continue;
      const d = Math.abs(f.center[FT] - gc[FT]);
      if (d < best) { best = d; door = op; }
    }
    let dir;
    if (door) dir = door.dir.clone();
    else {
      // Без дверей попереду (кутова шафа): напрям — від задньої царги до передньої стінки ящика
      const frontP = free.find((p) => /фасад|пер/i.test(p.name.title));
      const backP = free.find((p) => /зад/i.test(p.name.title));
      if (!frontP || !backP) continue;
      const v = frontP.center.clone().sub(backP.center);
      v.y = 0;
      if (v.lengthSq() < 1) continue;
      dir = Math.abs(v.x) > Math.abs(v.z) ? new THREE.Vector3(Math.sign(v.x), 0, 0) : new THREE.Vector3(0, 0, Math.sign(v.z));
    }
    const ax = Math.abs(dir.x) > 0.5 ? 'x' : Math.abs(dir.z) > 0.5 ? 'z' : 'y';
    const depth = gb.max[ax] - gb.min[ax];
    const front = free.reduce((a, p) => (p.center.dot(dir) > a.center.dot(dir) ? p : a));
    openers.push({ kind: 'drawer', dir, slide: Math.max(150, depth * 0.75), facade: front, parts: free, door });
    free.forEach((p) => used.add(p));
  }
  limitDoors(openers, parts);
  return openers;
}

/**
 * Двері не заходять в інший фасад чи плиту корпусу (кутові шафи): кут відкривання — до першого дотику.
 * Перевіряємо сітку точок фасаду, повертаючи його з кроком 2°; перешкоди — фасади, плити (тонкі, ≥100 мм у двох вимірах) і стіни.
 */
function limitDoors(openers, parts) {
  const isSlab = (p) => {
    const d = [p.size.x, p.size.y, p.size.z].sort((a, b) => a - b);
    return d[0] <= 40 && d[1] >= 100;
  };
  // Стіни й підлога з «Замірів» — теж перешкода: двері біля стіни не заходять у неї (№49)
  const obstacles = parts.filter((p) => (p.key === 'room' ? p.wall : p.key === 'facade' || isSlab(p)));
  const N = 5;
  for (const op of openers) {
    if (op.kind !== 'door') continue;
    const b = op.facade.box;
    const pts = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      pts.push(new THREE.Vector3(
        b.min.x + (b.max.x - b.min.x) * i / (N - 1),
        b.min.y + (b.max.y - b.min.y) * j / (N - 1),
        b.min.z + (b.max.z - b.min.z) * k / (N - 1)));
    }
    // Біля самої осі не перевіряємо: вісь у нас спрощена (кут фасаду), справжня петля відводить цей край від сусіда
    const toAxis = (p) => p.clone().sub(op.pivot).projectOnPlane(op.axis).length();
    for (let i = pts.length - 1; i >= 0; i--) if (toAxis(pts[i]) < 60) pts.splice(i, 1);
    const reach = Math.max(op.facade.size.x, op.facade.size.y, op.facade.size.z) + 50;
    const own = new Set(op.parts);
    const obs = obstacles
      .filter((o) => !own.has(o) && o.box.distanceToPoint(op.facade.center) < reach)
      .map((o) => o.box.clone().expandByScalar(-2))
      .filter((ob) => !ob.isEmpty() && !pts.some((p) => ob.containsPoint(p))); // уже дотичні в закритому стані — не перешкода
    if (!obs.length) continue;
    const maxDeg = THREE.MathUtils.radToDeg(op.maxAngle);
    const q = new THREE.Vector3();
    let free = maxDeg;
    for (let deg = 2; deg <= maxDeg; deg += 2) {
      const a = op.sign * THREE.MathUtils.degToRad(deg);
      const hit = pts.some((p) => {
        q.copy(p).sub(op.pivot).applyAxisAngle(op.axis, a).add(op.pivot);
        return obs.some((ob) => ob.containsPoint(q));
      });
      if (hit) { free = deg - 2; break; }
    }
    op.maxAngle = THREE.MathUtils.degToRad(Math.max(15, free));
  }
}

/** Завантажує GLB з ArrayBuffer і повертає модель з тим самим інтерфейсом, що й buildFurniture. */
export async function loadGltfModel(buffer, title) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(buffer, '');
  gltf.scene.updateMatrixWorld(true);
  // Параметри виробу з БАЗИСу (назва, префікс, артикул, замовлення), якщо конвертер їх додав
  const info = gltf.scene.userData?.m3 || gltf.userData?.m3 || null;
  // Кріплення з БАЗИСу (скрипт «Експорт для 3D-перегляду»): у .dae їх немає, тому малюємо самі.
  // Розмір беремо з назви («8х30», «6,4х50»), вісь — локальна X кріплення, точка — його початок.
  if (info && Array.isArray(info.fasteners)) addFasteners(gltf.scene, info.fasteners);


  // Модулі, покладені в шар «Заміри» (буває: верхні модулі в «Замірах»), — це меблі, а не кімната:
  // блок у «Замірах», де є фасад або дві боковини, рахуємо як звичайні меблі (фасади відчиняються)
  const furnInRoom = new Set();
  gltf.scene.traverse((o) => {
    if (!isRoomName(splitName(o.name).title.toLowerCase()) || o.parent && hasAncestor(o.parent, isRoomName)) return;
    for (const c of o.children) {
      let fac = 0, sides = 0;
      c.traverse((n) => { const t = splitName(n.name).title.toLowerCase(); if (isFacadeName(t) || isOwnFacadeName(t)) fac++; else if (/^(бок|боковина)\b/.test(t)) sides++; });
      if (fac || sides >= 2) furnInRoom.add(c);
    }
  });
  const inFurn = (node) => { for (let o = node; o; o = o.parent) if (furnInRoom.has(o)) return true; return false; };

  // Сітки → деталі (поки що оригінальні сітки файлу)
  const byNode = new Map();
  gltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const node = partNode(obj);
    let part = byNode.get(node);
    if (!part) {
      part = {
        node,
        name: splitName(node.name),
        key: hasAncestor(node, isRoomName) && !inFurn(node) ? 'room' : hasAncestor(node, isFacadeName) || isOwnFacadeName(splitName(node.name).title.toLowerCase()) ? 'facade' : 'corpus',
        source: [],
        meshes: [],
        box: new THREE.Box3(),
      };
      byNode.set(node, part);
    }
    part.source.push(obj);
  });
  const parts = [...byNode.values()];
  if (parts.length === 0) throw new Error('У файлі моделі немає жодної деталі.');

  // Групи: блок верхнього рівня з БАЗИСу («Шафа», «МН - 1 Фасад L», «Стіна»…), до якого належить деталь
  const isContainer = (n) => !n || /^(node|model|модель|заміри|замір)$/i.test(splitName(n.name).title.trim()) || n.isScene;
  // Шар (up / down у БАЗИСі) — вузол верхнього рівня, майже весь складений з блоків (≥2 дочірні вузли по ≥3 деталі,
  // разом ≥80% деталей). Тоді блок — дочірній вузол шару, а шар — окремий рівень вибору.
  const topOf = (part) => { let g = part.node; while (g.parent && !isContainer(g.parent)) g = g.parent; return g; };
  const childOf = (part, top) => { let c = part.node; while (c.parent && c.parent !== top) c = c.parent; return c.parent === top ? c : null; };
  const byTop = new Map();
  for (const part of parts) {
    const t = topOf(part);
    if (!byTop.has(t)) byTop.set(t, []);
    byTop.get(t).push(part);
  }
  const isLayer = new Map();
  for (const [t, list] of byTop) {
    const cnt = new Map();
    for (const p of list) { const c = childOf(p, t); if (c && c !== p.node) cnt.set(c, (cnt.get(c) || 0) + 1); }
    const big = [...cnt.values()].filter((n) => n >= 3);
    isLayer.set(t, big.length >= 2 && big.reduce((a, b) => a + b, 0) >= list.length * 0.8);
  }
  const groups = new Map();
  const layers = new Map();
  for (const part of parts) {
    const t = topOf(part);
    if (!layers.has(t)) layers.set(t, { name: splitName(t.name).title || part.name.title, parts: [], layer: true });
    part.layer = layers.get(t);
    part.layer.parts.push(part);
    let g = t;
    if (isLayer.get(t)) { const c = childOf(part, t); if (c && c !== part.node) g = c; }
    if (!groups.has(g)) groups.set(g, { name: splitName(g.name).title || part.name.title, parts: [] });
    part.group = groups.get(g);
    part.group.parts.push(part);
    // Технічні деталі, яких клієнт зовні не бачить
    part.technical = TECHNICAL.test(part.name.title) && !SURFACE_TIE_RE.test(part.name.title); // накладний кутник видно
  }

  // Злиття: у межах деталі всі сітки з однаковим матеріалом стають однією сіткою у світових координатах.
  // Було ~2400 викликів малювання на кадр, стає кілька сотень — телефон це тягне.
  const group = new THREE.Group();
  const meshes = [];
  for (const part of parts) {
    const byMat = new Map();
    for (const m of part.source) {
      if (!byMat.has(m.material)) byMat.set(m.material, []);
      byMat.get(m.material).push(m);
    }
    for (const [material, list] of byMat) {
      const geometry = mergeWorld(list);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = part.node.name;
      group.add(mesh);
      const rec = { mesh, part, home: new THREE.Vector3(), original: material };
      part.meshes.push(rec);
      geometry.computeBoundingBox();
      part.box.union(geometry.boundingBox);
      meshes.push(rec);
    }
    delete part.source;
  }

  // Габарити меблів (без стін і замірів), а якщо меблів немає — усього файлу
  const furnBox = new THREE.Box3();
  const allBox = new THREE.Box3();
  for (const p of parts) {
    p.size = p.box.getSize(new THREE.Vector3());
    p.center = p.box.getCenter(new THREE.Vector3());
    allBox.union(p.box);
    if (p.key !== 'room') furnBox.union(p.box);
    // Усередині блоку «Фасад…» бувають петлі, планки, службові блоки — фасад лише плита (тонка, ≥60 мм у двох вимірах: фасади шухляд у столі №49 — 98 мм)
    if (p.key === 'facade') {
      const d = [p.size.x, p.size.y, p.size.z].sort((a, b) => a - b);
      if (d[0] > 40 || d[1] < 60) p.key = 'corpus';
    }
  }
  // Низький (до 100 мм) «фасад_внутрішній» — передня стінка внутрішньої шухляди за дверима (№45), не фасад:
  // інакше вона їде як звичайна шухляда, крізь зачинені двері
  for (const p of parts) {
    if (p.key === 'facade' && /внутр/i.test(p.name.title) && [p.size.x, p.size.y, p.size.z].sort((a, b) => a - b)[1] < 100) p.key = 'corpus';
  }
  const box = furnBox.isEmpty() ? allBox : furnBox;
  // У «Замірах» лежать і стіни, і техніка зі стільницею, розетками, мийкою. Кнопка «Стіни» ховає лише
  // стіни/підлогу/плитку: за назвою або тонка велика плита (але не стільниця)
  const WALL_RE = /^(підлога|пол|стеля|потолок|стіна|стена|[flrbt]|вікно|окно|відкос)$/i;
  const SPLASH_RE = /фартух|скінал|скинал/i; // фартух — частина кухні: лишається, навіть коли стіни сховані
  for (const p of parts) {
    if (p.key !== 'room') continue;
    const mats = p.meshes.map((r) => [].concat(r.original).map((m) => m.name || '').join(' ')).join(' ');
    const s = [p.size.x, p.size.y, p.size.z].sort((a, b) => a - b);
    const slab = s[0] <= 160 && s[1] >= 1000; // стіна/підлога: тонка й велика (двері посудомийки — ні)
    p.wall = !SPLASH_RE.test(`${p.name.title} ${mats}`) && (WALL_RE.test(p.name.title.trim()) || (slab && !/стільниц|столешн/i.test(`${p.name.title} ${p.group.name} ${mats}`)));
  }
  // Стіни, що стоять між камерою й меблями, ховаємо (як «розріз» кімнати): вертикальні тонкі стіни,
  // камера по той бік стіни, що назовні від центру меблів
  const furnCenter = box.getCenter(new THREE.Vector3());
  const vertWalls = parts.filter((p) => p.key === 'room' && p.wall).map((p) => {
    const k = p.size.x <= p.size.z ? 'x' : 'z';
    if (p.size[k] > 400 || p.size.y < 1000) return null;
    return { p, k, c: p.center[k], inSign: Math.sign(furnCenter[k] - p.center[k]) || 1 };
  }).filter(Boolean);
  // Разом зі стіною — лише вмонтоване в неї (двері, коробка, наличник, вікно, розетки): центр у межах товщини стіни
  // ± 80 мм і всередині стіни по площі. Стільниця, техніка й решта «Заміру» не ховаються ніколи.
  for (const w of vertWalls) {
    const wb = w.p.box.clone().expandByScalar(60);
    w.items = parts.filter((p) => p.key === 'room' && !p.wall && p !== w.p
      && !/стільниц|столешн/i.test(p.name.title)
      && Math.abs(p.center[w.k] - w.c) < w.p.size[w.k] / 2 + 80
      && wb.containsPoint(p.center.clone().setComponent(w.k === 'x' ? 0 : 2, w.c)));
  }
  // Ховаємо лише стіну, через яку камера дивиться на меблі (промінь камера → центр меблів її перетинає)
  const ray = new THREE.Ray();
  const wallsBetween = (pos) => {
    ray.origin.copy(pos);
    ray.direction.copy(furnCenter).sub(pos).normalize();
    return vertWalls.filter((w) => (pos[w.k] - w.c) * w.inSign < -50 && ray.intersectsBox(w.p.box))
      .flatMap((w) => [w.p, ...w.items]);
  };
  const bounds = {
    min: box.min.clone(),
    max: box.max.clone(),
    size: box.getSize(new THREE.Vector3()),
    center: box.getCenter(new THREE.Vector3()),
    floorY: allBox.min.y,
    // Кімната відкрита спереду: дивимось спереду трохи зліва, щоб бокова стіна не закривала меблі
    viewDir: [-0.25, 0.3, 1],
  };

  // Розбирання: уся деталь зсувається від центру меблів (сітки вже у світових координатах)
  // Центр кожного блоку (без стін) — щоб розводити блоки між собою, а деталі — від центру свого блоку
  const groupCenter = new Map();
  for (const p of parts) {
    if (p.key === 'room') continue;
    if (!groupCenter.has(p.group)) groupCenter.set(p.group, new THREE.Box3());
    groupCenter.get(p.group).union(p.box);
  }
  for (const [grp, box] of groupCenter) groupCenter.set(grp, box.getCenter(new THREE.Vector3()));
  // Розбирання як монтажна схема:
  //  - блоки (тумба, пенал, техніка) розходяться між собою лише в боки (по X);
  //  - кожна плита рухається вздовж своєї товщини назовні від центру свого блоку
  //    (боковини — вліво/вправо, кришка/дно — вгору/вниз, задня стінка — назад, полиці — по висоті);
  //  - решта (техніка, раковина) — від центру блоку.
  const AX = ['x', 'y', 'z'];
  const outwardOf = (part) => {
    const gc = groupCenter.get(part.group) || bounds.center;
    const off = new THREE.Vector3((gc.x - bounds.center.x) * EXPLODE_GROUP, 0, 0);
    if (part.board && part.key !== 'room') {
      const sz = part.size;
      const i = sz.x <= sz.y && sz.x <= sz.z ? 0 : sz.y <= sz.z ? 1 : 2; // вісь товщини
      const k = AX[i];
      const d = part.center[k] - gc[k];
      const sign = Math.abs(d) > 1 ? Math.sign(d) : (k === 'z' ? 1 : -1);
      off[k] += sign * (EXPLODE_GAP + Math.abs(d) * EXPLODE_INNER);
    } else {
      off.add(part.center.clone().sub(gc).multiplyScalar(EXPLODE_INNER));
    }
    return off;
  };
  // Дрібна фурнітура (тримачі, петлі, профілі) рухається разом із деталлю, на якій стоїть:
  // шукаємо плиту, габарит якої (з запасом 25 мм) містить центр фурнітури, — найменшу з таких
  // (у БАЗИСі фурнітура часто лежить окремими блоками верхнього рівня, тому шукаємо серед усіх плит)
  // Ознака «плита» (ДСП, ХДФ, стільниця, стіни…) потрібна вже тут, тому рахуємо заздалегідь
  for (const part of parts) {
    const names = part.meshes.map((r) => [].concat(r.original).map((m) => m.name || '').join(' ')).join(' ');
    part.board = part.key === 'room' || /дсп|хдф|мдф|двп|стільниц|столешн|крайка|kronospan|egger|swiss|скло|стекло|стіна|підлога/i.test(names);
  }
  const boards = parts.filter((p) => p.board && p.key !== 'room');
  for (const p of parts) {
    if (p.board || p.key === 'room') continue;
    let host = null;
    let best = Infinity;
    for (const b of boards) {
      if (!b.box.clone().expandByScalar(25).containsPoint(p.center)) continue;
      const vol = b.size.x * b.size.y * b.size.z;
      if (vol < best) { best = vol; host = b; }
    }
    // Велика окрема річ (техніка, раковина, ніжки) лишається сама по собі
    const big = Math.max(p.size.x, p.size.y, p.size.z) > 250;
    p.host = big ? null : host;
  }
  for (const rec of meshes) rec.outward = outwardOf(rec.part.host || rec.part);

  // Матеріали з assimp інколи приходять «металевими» — для меблів це зайве
  for (const rec of meshes) {
    for (const m of [].concat(rec.mesh.material)) {
      if ('metalness' in m && m.metalness > 0.5 && !/хром|нікел|метал|сталь/i.test(m.name)) m.metalness = 0;
      // Скло: текстура БАЗИСу «Скло фасадне» блакитна й непрозора — виходила бірюзова плита.
      // Звичайне скло — майже нейтральне й напівпрозоре; тоноване (графіт, бронза…) — свій відтінок, темніше
      if (/скло|стекло/i.test(m.name) && !/дзеркал|зеркал/i.test(m.name) && 'opacity' in m && !m.userData.glassFixed) {
        m.userData.glassFixed = true;
        const tinted = /графіт|графит|бронз|чорн|черн|сір|сер|тон/i.test(m.name);
        m.map = null;
        if (!tinted) m.color.set(0xeef2f0);
        m.transparent = true;
        m.opacity = tinted ? 0.7 : 0.35;
        m.roughness = 0.08;
        m.metalness = 0;
        m.depthWrite = false;
        m.needsUpdate = true;
      }
    }
  }

  // ---- Відкривання: двері обертаються на петлях, шухляди висуваються ----
  const openers = findOpeners(parts);
  // Стартовий вид — з боку, куди дивляться фасади (кухня може стояти до осі Z спиною, і тоді
  // камера «спереду» бачила б лише стіну). Напрям — середній «назовні» фасадів, зважений площею
  // Не середнє: у П-подібній кухні фасади крил дивляться один на одного й гасять одне одного.
  // Перебираємо 16 напрямків: плюс за кожен фасад, що дивиться на камеру, великий мінус — за спини шаф.
  if (openers.length) {
    let best = null, bestS = -Infinity;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2, dx = Math.sin(a), dz = Math.cos(a);
      let sc = 0;
      for (const op of openers) {
        const fs = op.facade.size, w = Math.max(fs.x, fs.z) * fs.y;
        const d = op.dir.x * dx + op.dir.z * dz;
        sc += w * (d > 0 ? d : 3 * d);
      }
      if (sc > bestS + 1e-6) { bestS = sc; best = [dx, dz]; }
    }
    const [dx, dz] = best;
    // Трохи збоку (як було: −0,25 по горизонталі) і згори
    bounds.viewDir = [dx - 0.25 * dz, 0.3, dz + 0.25 * dx];
  }
  for (const op of openers) {
    // Усе, що рухається разом із фасадом, і розбирається разом з ним
    // Шухляда чи двері рухаються цілими: зсув фасаду + додатково вперед, щоб ящик повністю вийшов із корпусу
    const shared = outwardOf(op.facade).add(op.dir.clone().multiplyScalar(op.kind === 'drawer' ? op.slide : 300));
    op.box = new THREE.Box3();
    for (const p of op.parts) op.box.union(p.box);
    for (const p of op.parts) for (const rec of p.meshes) { rec.outward = shared; rec.opener = op; }
  }

  // ---- Розкладка блоків у ряд (щоб розібрані блоки не налазили один на одного) ----
  // Стільниця, раковина, змішувач піднімаються над блоком під ними; розетки й вимикачі лише їдуть разом з ним.
  // Поодинокі деталі верхнього рівня (царга тощо), що сидять усередині блоку, приєднуються до нього.
  const LIFT_RE = /стільниц|столешн|мойк|раковин|смесит|змішув/i;
  const FOLLOW_RE = /розетк|gniazd|включат|вимикач|wy.?cznik/i;
  const groupOfRec = (rec) => (rec.opener ? rec.opener.facade : (rec.part.host || rec.part)).group;
  const raw = new Map();
  for (const rec of meshes) {
    if (rec.part.key === 'room') continue;
    const g = groupOfRec(rec);
    if (!raw.has(g)) raw.set(g, { box0: new THREE.Box3(), boards: new Set() });
    const r = raw.get(g);
    r.box0.union(rec.part.box);
    if (rec.part.board) r.boards.add(rec.part);
  }
  const vol = (b) => (b.isEmpty() ? 0 : (b.max.x - b.min.x) * (b.max.y - b.min.y) * (b.max.z - b.min.z));
  const alias = new Map();
  for (const [g, r] of raw) {
    if (r.boards.size > 2 || LIFT_RE.test(g.name) || FOLLOW_RE.test(g.name)) continue;
    let best = null;
    let bestV = 0;
    for (const [mg, mr] of raw) {
      if (mg === g || mr.boards.size <= 2) continue;
      const v = vol(r.box0.clone().intersect(mr.box0));
      if (v > bestV) { bestV = v; best = mg; }
    }
    if (best) alias.set(g, best);
  }
  const canon = (g) => alias.get(g) || g;

  const gInfo = new Map();
  for (const rec of meshes) {
    if (rec.part.key === 'room') continue;
    const g = canon(groupOfRec(rec));
    if (!gInfo.has(g)) gInfo.set(g, { box0: new THREE.Box3(), boxE: new THREE.Box3() });
    const info = gInfo.get(g);
    info.box0.union(rec.part.box);
    info.boxE.union(rec.part.box.clone().translate(rec.outward));
  }
  const isRowBlock = (g) => !LIFT_RE.test(g.name) && !FOLLOW_RE.test(g.name);
  const centerX = (b) => (b.min.x + b.max.x) / 2;
  const main = [...gInfo].filter(([g]) => isRowBlock(g)).sort((a, b) => centerX(a[1].box0) - centerX(b[1].box0));
  const shiftOf = new Map();
  let cursor = -Infinity;
  for (const [g, info] of main) {
    const sx = Number.isFinite(cursor) ? Math.max(0, cursor + EXPLODE_BLOCK_GAP - info.boxE.min.x) : 0;
    shiftOf.set(g, new THREE.Vector3(sx, 0, 0));
    cursor = info.boxE.max.x + sx;
  }
  // Ряд центруємо відносно початкового положення, щоб камера не «їхала» вбік
  const xs = [...shiftOf.values()].map((v) => v.x);
  const mid = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
  for (const v of shiftOf.values()) v.x -= mid;
  // Накладки й розетки: зсув як у блоку під ними (найбільше перекриття по X); стільниця й раковина ще й піднімаються
  for (const [g, info] of gInfo) {
    if (shiftOf.has(g)) continue;
    let best = null;
    let bestOverlap = 0;
    for (const [mg, mi] of main) {
      const ov = Math.min(info.box0.max.x, mi.box0.max.x) - Math.max(info.box0.min.x, mi.box0.min.x);
      if (ov > bestOverlap) { bestOverlap = ov; best = [mg, mi]; }
    }
    const sh = best ? shiftOf.get(best[0]).clone() : new THREE.Vector3();
    if (LIFT_RE.test(g.name) && best) sh.y = Math.max(0, best[1].boxE.max.y + EXPLODE_LIFT - info.box0.min.y);
    shiftOf.set(g, sh);
  }
  for (const rec of meshes) {
    if (rec.part.key === 'room') continue;
    const sh = shiftOf.get(canon(groupOfRec(rec)));
    if (sh) rec.outward = rec.outward.clone().add(sh);
  }

  // Розбирання не опускає деталі нижче найнижчої точки меблів (інакше вони «провалюються» в підлогу)
  for (const rec of meshes) {
    const box = rec.opener ? rec.opener.box : rec.part.box;
    const lowest = (bounds.min.y - box.min.y) / EXPLODE_FACTOR; // на скільки максимум можна вниз
    if (rec.outward.y < lowest) rec.outward = rec.outward.clone().setY(Math.min(0, lowest));
  }

  // Тривалість анімацій у секундах (залежить від часу, а не від частоти кадрів)
  const OPEN_TIME = 1.3;      // одні двері чи шухляда
  const EXPLODE_TIME = 1.0;   // одна деталь
  const EXPLODE_SPREAD = 1.6; // за цей час «хвиля» розбирання проходить згори донизу
  // Кожні двері чи шухляда мають власний стан: 0 — закрито, 1 — відкрито (відкриваються по одному натисканню)
  for (const op of openers) { op.now = 0; op.target = 0; }

  // Розбирання хвилею: згори вниз; деталі, що відкриваються разом з фасадом, рухаються з ним
  const ys = parts.filter((p) => p.key !== 'room').map((p) => p.center.y);
  const topY = Math.max(...ys);
  const bottomY = Math.min(...ys);
  for (const p of parts) p.explodeDelay = topY > bottomY ? ((topY - p.center.y) / (topY - bottomY)) * EXPLODE_SPREAD : 0;
  for (const op of openers) for (const p of op.parts) p.explodeDelay = op.facade.explodeDelay;
  const EXPLODE_TOTAL = EXPLODE_TIME + EXPLODE_SPREAD;

  let explodeTarget = 0;
  let explodeNow = 0; // 0 … EXPLODE_TOTAL
  const smooth = (t) => t * t * t * (t * (t * 6 - 15) + 10); // м'який старт і м'яка зупинка
  const towards = (now, target, delta) => (now < target ? Math.min(target, now + delta) : Math.max(target, now - delta));

  function update(dt = 1 / 60) {
    const explodeGoal = explodeTarget * EXPLODE_TOTAL;
    const moving = openers.some((op) => op.now !== op.target);
    if (explodeNow === explodeGoal && !moving) return;
    explodeNow = towards(explodeNow, explodeGoal, dt);
    for (const op of openers) op.now = towards(op.now, op.target, (dt / OPEN_TIME) * (op.speed || 1));
    for (const rec of meshes) {
      if (rec.part.key === 'room') continue; // стіни не рухаємо
      const ex = smooth(Math.min(1, Math.max(0, (explodeNow - rec.part.explodeDelay) / EXPLODE_TIME)));
      const e = rec.outward.clone().multiplyScalar(EXPLODE_FACTOR * ex);
      const op = rec.opener;
      const ease = op ? smooth(op.now) : 0;
      if (op && op.kind === 'door') {
        // Поворот навколо осі петель (вертикальної чи горизонтальної): позиція = pivot + e − R·pivot
        const angle = op.sign * op.maxAngle * ease;
        rec.mesh.quaternion.setFromAxisAngle(op.axis, angle);
        rec.mesh.position.copy(op.pivot).add(e).sub(op.pivot.clone().applyAxisAngle(op.axis, angle));
      } else if (op && op.kind === 'drawer') {
        rec.mesh.position.copy(rec.home).add(e).addScaledVector(op.dir, op.slide * ease);
      } else {
        rec.mesh.position.copy(rec.home).add(e);
      }
    }
  }

  // ---- Матеріали: колір фасадів, рентген, підсвітка ----
  // Колір фасадів: спільний матеріал-заміна; оригінали лишаються для «Як у проєкті»
  let facadeOverride = null;

  // Режими відображення, як у БАЗИСі:
  //  real-lines — текстури з чорними контурами (як БАЗИС за замовчуванням);
  //  real  — реалістичний (текстури без ліній);
  //  lines — «без невидимих»: білі поверхні з чорними контурами, задні лінії сховані;
  //  xray  — рентген: плити майже невидимі, видно всі тонкі лінії, фурнітура суцільна (шканти жовті, конфірмати рожеві)
  let mode = "real-lines";
  const LINES_FILL = new THREE.MeshBasicMaterial({ color: 0xffffff, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const XRAY_PANEL = new THREE.MeshBasicMaterial({ color: 0xbfc8d2, transparent: true, opacity: 0.07, depthWrite: false });
  const XRAY_DOWEL = new THREE.MeshStandardMaterial({ color: 0xf2d652, roughness: 0.6 });
  const XRAY_SCREW = new THREE.MeshStandardMaterial({ color: 0xe86fd0, roughness: 0.5 });
  const EDGE_MAT = new THREE.LineBasicMaterial({ color: 0x1f2328, transparent: true, opacity: 0.55 });
  const EDGE_BLACK = new THREE.LineBasicMaterial({ color: 0x111111 });
  const isBoard = (part) => part.board;
  for (const rec of meshes) {
    for (const m of [].concat(rec.original)) { m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1; }
  }
  for (const part of parts) {
    const names = part.meshes.map((r) => [].concat(r.original).map((m) => m.name || '').join(' ')).join(' ');
    // Плита/поверхня: ДСП, ХДФ, МДФ, стільниця, крайка, стіни й підлога кімнати
    part.board = part.key === 'room' || /дсп|хдф|мдф|двп|стільниц|столешн|крайка|kronospan|egger|swiss|скло|стекло|стіна|підлога/i.test(names);
    part.xrayMat = /шкант/i.test(part.name.title) ? XRAY_DOWEL
      : /конфірмат|комформат|конфирмат|саморіз|саморез|шуруп|стяжк|мініфікс|минификс|дюбель/i.test(part.name.title) ? XRAY_SCREW
      : null;
  }

  // ---- LED-підсвітка: стрічки («LED…стрічка») і розсіювачі («лінза/розсіювач») ----
  // Тони: теплий 3000 К, нейтральний 4000 К, холодний 6000 К. Початковий — з назви матеріалу стрічки.
  // power — яскравість смуги світла (RectAreaLight), однакова на будь-якій довжині стрічки
  const LED_TONES = {
    warm: { glow: 0xffc27a, light: 0xffb060, power: 60 },
    neutral: { glow: 0xfff6e8, light: 0xfff1dc, power: 60 },
    cold: { glow: 0xd6e6ff, light: 0xb8d2ff, power: 65 },
  };
  let ledOn = false;
  let ledTone = 'warm';
  const ledStripMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 6, roughness: 0.4 });
  const ledLensMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 3, roughness: 0.3 });
  const ledParts = new Set();
  let stripName = '';
  for (const rec of meshes) {
    const n = [].concat(rec.original).map((m) => (m && m.name) || '').join(' ');
    // Неон («LED NEON», матеріал «Neon-стрічка …») — теж стрічка
    if (/neon|неон/i.test(n) || (/led|світлодіод|светодиод/i.test(n) && /стрічк|лент|strip|smd/i.test(n))) { rec.led = 'strip'; stripName = stripName || n; }
    else if (/розсіюв|рассеив|лінза|линза|diffus/i.test(n)) rec.led = 'lens';
    if (rec.led) ledParts.add(rec.part);
  }
  // Тон із назви: «… 3000К» / «тепле», «4000К» / «нейтральне», «6000К» / «холодне»
  {
    const k = /([0-9]{4}) *[кk]/i.exec(stripName);
    if (k) ledTone = Number(k[1]) <= 3500 ? 'warm' : Number(k[1]) <= 5000 ? 'neutral' : 'cold';
    else if (/холодн/i.test(stripName)) ledTone = 'cold';
    else if (/нейтрал|денн/i.test(stripName)) ledTone = 'neutral';
  }
  const defaultLedTone = ledTone;
  // Світло — смугою на всю довжину стрічки (RectAreaLight), у бік, куди світить профіль:
  // до лінзи-розсіювача, а без неї — з-під шафи вниз, у цоколі вгору, збоку — всередину меблів.
  // (Раніше була одна точка в центрі стрічки — тьмяна пляма посередині, а не смуга світла.)
  const ledLights = [];
  if (ledParts.size) RectAreaLightUniformsLib.init();
  const ledRole = (p) => (p.meshes.some((r) => r.led === 'strip') ? 'strip' : 'lens');
  const strips = [...ledParts].filter((p) => ledRole(p) === 'strip');
  const lenses = [...ledParts].filter((p) => ledRole(p) === 'lens');
  const furnC = box.getCenter(new THREE.Vector3());
  const axisV = (k, sgn = 1) => new THREE.Vector3(k === 'x' ? sgn : 0, k === 'y' ? sgn : 0, k === 'z' ? sgn : 0);
  for (const p of (strips.length ? strips : lenses)) {
    const c = p.box.getCenter(new THREE.Vector3());
    const sz = p.size;
    const ks = ['x', 'y', 'z'].sort((a, b) => sz[b] - sz[a]);
    const long = ks[0];
    if (sz[long] < 80) continue;
    // Напрям: до найближчої лінзи (вона перед стрічкою), інакше — за правилом
    let dir = null;
    let bestD = 80;
    for (const l of lenses) {
      const lc = l.box.getCenter(new THREE.Vector3());
      const off = lc.clone().sub(c);
      off[long] = 0; // уздовж стрічки не зважаємо
      const d = off.length();
      if (d > 0.5 && d < bestD) { bestD = d; dir = off; }
    }
    if (dir) {
      const k = ['x', 'y', 'z'].filter((a) => a !== long).sort((a, b) => Math.abs(dir[b]) - Math.abs(dir[a]))[0];
      dir = axisV(k, Math.sign(dir[k]) || -1);
    } else {
      const cross = ks.slice(1); // дві короткі осі
      if (cross.includes('y')) dir = axisV('y', c.y < 300 ? 1 : -1);
      else {
        // Збоку (вітрина, пенал) — всередину свого блоку: до центру блоку по тій осі, де він ширший від стрічки
        const own = new THREE.Box3();
        for (const q of parts) if (q.group === p.group && !ledParts.has(q)) own.union(q.box);
        const gc = own.isEmpty() ? furnC : own.getCenter(new THREE.Vector3());
        const k = Math.abs(gc[cross[0]] - c[cross[0]]) >= Math.abs(gc[cross[1]] - c[cross[1]]) ? cross[0] : cross[1];
        dir = axisV(k, Math.sign(gc[k] - c[k]) || 1);
      }
    }
    const l = new THREE.RectAreaLight(0xffffff, 0, Math.max(30, sz[ks[1]] * 4), sz[long]);
    l.position.copy(c).addScaledVector(dir, 6);
    l.up.copy(axisV(long));
    l.lookAt(l.position.clone().add(dir));
    l.visible = false;
    group.add(l);
    ledLights.push(l);
  }
  function setLed(on, tone) {
    ledOn = on;
    if (tone) ledTone = tone;
    const t = LED_TONES[ledTone];
    ledStripMat.color.set(t.glow);
    ledStripMat.emissive.set(t.glow);
    ledLensMat.color.set(t.glow);
    ledLensMat.emissive.set(t.glow);
    for (const l of ledLights) { l.visible = on; l.color.set(t.light); l.intensity = on ? t.power : 0; }
    repaint();
  }

  // Вибрана деталь: уся модель — рентгеном (плити прозорі з контурами, кріплення й фурнітура суцільні),
  // сама деталь — прозора помаранчева з помаранчевим контуром. focus: Set вибраних деталей або null.
  let focus = null;
  const FOCUS_SEL = new THREE.MeshBasicMaterial({ color: 0xf5a623, transparent: true, opacity: 0.28, depthWrite: false });
  const EDGE_SEL = new THREE.LineBasicMaterial({ color: 0xf08c00 });
  function baseMaterial(rec) {
    if (focus) {
      if (focus.has(rec.part)) return FOCUS_SEL;
      if (isBoard(rec.part)) return XRAY_PANEL;
      return rec.part.xrayMat || rec.original;
    }
    if (mode === "lines") return LINES_FILL;
    if (mode === "xray") {
      if (isBoard(rec.part)) return XRAY_PANEL;
      if (rec.part.xrayMat) return rec.part.xrayMat;
      return rec.original;
    }
    // Увімкнена LED-підсвітка: стрічка й розсіювач світяться обраним тоном
    if (ledOn && rec.led) return rec.led === 'strip' ? ledStripMat : ledLensMat;
    // Заміна матеріалу для групи (фасади/корпус/стільниця): лише плити й крайки, фурнітура не змінюється
    const ov = rec.part.slot && slotOverride.get(rec.part.slot);
    if (ov && rec.swappable) return ov;
    return rec.part.key === 'facade' && facadeOverride ? facadeOverride : rec.original;
  }

  // Контури всіх деталей — рахуються один раз, коли вперше вмикають «Контури» або «Рентген»
  let edgesReady = false;
  function ensureEdges() {
    if (edgesReady) return;
    edgesReady = true;
    for (const rec of meshes) {
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(rec.mesh.geometry, 25), EDGE_MAT);
      lines.visible = false;
      lines.raycast = () => {}; // контури не заважають вибору
      rec.mesh.add(lines);
      rec.edges = lines;
    }
  }

  // Підсвітка: окремі копії матеріалів лише для сіток вибраних деталей
  let selection = [];
  function applyHighlight(part) {
    if (focus && focus.has(part)) { for (const rec of part.meshes) rec.mesh.material = baseMaterial(rec); return; }
    for (const rec of part.meshes) {
      const tint = (m) => {
        const c = m.clone();
        if (c.emissive) { c.emissive.copy(HIGHLIGHT); c.emissiveIntensity = 0.45; }
        else if (c.color) { c.color.copy(HIGHLIGHT); c.opacity = Math.max(c.opacity, 0.35); }
        return c;
      };
      const base = baseMaterial(rec);
      rec.mesh.material = Array.isArray(base) ? base.map(tint) : tint(base);
    }
  }
  function repaint() {
    for (const rec of meshes) rec.mesh.material = baseMaterial(rec);
    for (const p of selection) applyHighlight(p);
  }
  function select(list) {
    for (const p of selection) for (const rec of p.meshes) rec.mesh.material = baseMaterial(rec);
    selection = list.filter(Boolean);
    for (const p of selection) applyHighlight(p);
  }
  const highlight = (part) => select(part ? [part] : []);
  /** Фокус на вибраних деталях: list — деталі, null — вимкнути. Модель стає рентгеном, деталь — помаранчевою. */
  function setFocus(list) {
    const sel = (list || []).filter((p) => p && p.key !== 'room');
    if (!sel.length && !focus) return;
    focus = sel.length ? new Set(sel) : null;
    syncEdges();
    repaint();
  }
  function syncEdges() {
    if (focus || mode !== 'real') ensureEdges();
    for (const rec of meshes) {
      if (!rec.edges) continue;
      if (focus) { rec.edges.visible = true; rec.edges.material = focus.has(rec.part) ? EDGE_SEL : EDGE_MAT; continue; }
      rec.edges.visible = mode !== 'real';
      rec.edges.material = mode === 'xray' ? EDGE_MAT : EDGE_BLACK;
    }
  }

  // ---- Матеріали моделі: заміна для фасадів, корпусу, стільниці (лише ті матеріали, що є в моделі) ----
  const matName = (m) => splitName(m?.name || '').title;
  const slotOverride = new Map();
  // «Фасад» усередині шафи (за іншим фасадом-дверима, наприклад передня стінка внутрішньої висувної) — не фасад для матеріалів
  const innerFacade = (f) => openers.some((op) => {
    const g = op.facade;
    if (g === f || op.kind !== 'door' || g.key !== 'facade') return false;
    const ox = Math.min(f.box.max.x, g.box.max.x) - Math.max(f.box.min.x, g.box.min.x);
    const oy = Math.min(f.box.max.y, g.box.max.y) - Math.max(f.box.min.y, g.box.min.y);
    const oz = Math.min(f.box.max.z, g.box.max.z) - Math.max(f.box.min.z, g.box.min.z);
    const inPlane = Math.abs(op.dir.x) > 0.5 ? oy > 0 && oz > 0 : oy > 0 && ox > 0;
    return inPlane && f.center.clone().sub(g.center).dot(op.dir) < -15; // стоїть позаду цих дверей
  });
  for (const part of parts) {
    if ((part.key === 'room' && part.wall) || !part.board) { part.slot = null; continue; } // стільниця з «Заміру» — так, стіни — ні
    const names = part.meshes.map((r) => matName(r.original)).join(' ');
    // Задня стінка — лише ХДФ/ДВП або тонка (до 6 мм) «ЗС»; ДСП-задня 18 мм — це корпус
    const thin = Math.min(part.size.x, part.size.y, part.size.z) <= 6;
    part.slot = part.key === 'facade' && !innerFacade(part) ? 'facade' : /хдф|двп/i.test(names) || (thin && /^(зс|задня)/i.test(part.name.title)) ? 'back' : /стільниц|столешн/i.test(names) ? 'top' : 'corpus';
  }
  // Декор фасадів на корпусі (цоколь, торцева боковина в дубі як фасади) — у групу «Фасади»:
  // матеріал, якого на фасадах більше, ніж на корпусі, вважаємо фасадним
  {
    const cnt = new Map();
    for (const p of parts) {
      if (p.slot !== 'facade' && p.slot !== 'corpus') continue;
      for (const n of new Set(p.meshes.map((r) => matName(r.original)))) {
        if (!cnt.has(n)) cnt.set(n, { facade: 0, corpus: 0 });
        cnt.get(n)[p.slot]++;
      }
    }
    for (const p of parts) {
      if (p.slot !== 'corpus') continue;
      const ns = [...new Set(p.meshes.map((r) => matName(r.original)).filter((n) => !/крайка/i.test(n)))];
      if (ns.length && ns.every((n) => cnt.get(n) && cnt.get(n).facade > cnt.get(n).corpus)) p.slot = 'facade';
    }
  }
  // Тонка задня стінка (ХДФ) у файлі часто має текстуру ДСП того ж декору — підписуємо її як ХДФ
  const optKey = (rec) => {
    const n = matName(rec.original);
    return rec.part.slot === 'back' && /дсп/i.test(n) && Math.min(rec.part.size.x, rec.part.size.y, rec.part.size.z) <= 6 ? 'ХДФ|' + n : n;
  };
  for (const rec of meshes) {
    const n = matName(rec.original);
    rec.swappable = /дсп|мдф|хдф|двп|стільниц|столешн|крайка|kronospan|egger|swiss|cleaf|agt|шпон|акрил|пластик hpl/i.test(n) && !/скло|стекло/i.test(n);
  }
  // Варіанти: різні плитні матеріали моделі (без крайок, ХДФ, стін і скла)
  const options = [];
  const seen = new Set();
  for (const rec of meshes) {
    const n = matName(rec.original);
    const k = optKey(rec);
    if (!rec.swappable || /крайка/i.test(n) || seen.has(k) || (rec.part.key === 'room' && (rec.part.wall || rec.part.slot !== 'top'))) continue;
    seen.add(k);
    const short = k === n ? shortMaterial(n) : shortMaterial(n).replace(/^ДСП(\s+лам\.?)?/i, 'ХДФ').replace(/\s*фасадн\S*/i, '');
    options.push({ name: k, short, material: rec.original, swatch: swatchOf(rec.original) });
  }
  const SLOT_LABELS = { facade: 'Фасади', corpus: 'Корпус', back: 'Задня стінка', top: 'Стільниця' };
  // Для кожної групи — який матеріал стоїть у проєкті (найчастіший серед її плит, без крайок)
  const slots = Object.keys(SLOT_LABELS)
    .filter((id) => parts.some((p) => p.slot === id))
    .map((id) => {
      const counts = new Map();
      for (const p of parts) {
        if (p.slot !== id) continue;
        for (const rec of p.meshes) {
          const i = options.findIndex((o) => o.name === optKey(rec));
          if (i >= 0) counts.set(i, (counts.get(i) || 0) + 1);
        }
      }
      // У групі буває кілька матеріалів (верхні фасади МДФ, нижні ДСП) — показуємо всі, найчастіший перший
      // Однакова коротка назва (різниться лише хвіст повної назви в БАЗИСі) — один рядок
      const shown = new Set();
      const sorted = [...counts.entries()].sort((x, y) => y[1] - x[1]).map(([i]) => i)
        .filter((i) => { const k = options[i].short.toLowerCase(); if (shown.has(k)) return false; shown.add(k); return true; });
      return { id, label: SLOT_LABELS[id], current: sorted[0] ?? 0, materials: sorted.length ? sorted.slice(0, 4) : [0] };
    });

  function setSlotMaterial(slot, index) {
    if (index === null || index === undefined) slotOverride.delete(slot);
    else slotOverride.set(slot, options[index].material);
    repaint();
  }

  function setMaterialColor(key, hex) {
    if (key !== 'facade') return;
    if (hex === null) {
      facadeOverride = null;
    } else {
      facadeOverride = facadeOverride || new THREE.MeshStandardMaterial({ roughness: 0.6 });
      facadeOverride.color.set(hex);
    }
    repaint();
  }

  function setViewMode(next) {
    mode = next;
    syncEdges();
    repaint();
    refreshVisibility();
  }

  // Видимість з урахуванням батьків
  function isShown(obj) {
    for (let o = obj; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  const raycaster = new THREE.Raycaster();
  const meshList = meshes.map((r) => r.mesh);
  const recByMesh = new Map(meshes.map((r) => [r.mesh, r]));
  function pick(clientX, clientY, camera, canvas) {
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(meshList, false).filter((h) => isShown(h.object));
    if (!hits.length) return null;
    // У рентгені спершу беремо фурнітуру — заради неї рентген і вмикають
    const hit = mode === "xray" ? (hits.find((h) => !isBoard(recByMesh.get(h.object).part)) || hits[0]) : hits[0];
    return recByMesh.get(hit.object).part;
  }

  // ---- Видимість: сховані типи (фасади, стіни), «як бачить клієнт», ізоляція групи, сховані вручну ----
  const hiddenKeys = new Set();
  const hiddenParts = new Set();
  let clientView = true;
  let isolated = null;
  // «Стіни» (key room) ховають лише самі стіни; техніка й стільниця з «Замірів» лишаються
  const isVisible = (part) => !(hiddenKeys.has(part.key) && !(part.key === 'room' && !part.wall))
    && !hiddenParts.has(part)
    && !(clientView && mode !== "xray" && part.technical)
    && (!isolated || part.group === isolated || part.layer === isolated)
    && !cutWalls.has(part);
  let cutWalls = new Set();
  /** Щокадру: сховати стіни між камерою й меблями (перемальовує лише коли набір змінився). */
  function cutaway(camPos) {
    const next = new Set(wallsBetween(camPos));
    if (next.size === cutWalls.size && [...next].every((p) => cutWalls.has(p))) return;
    cutWalls = next;
    refreshVisibility();
  }
  function refreshVisibility() {
    for (const rec of meshes) rec.mesh.visible = isVisible(rec.part);
    if (selection.some((p) => !isVisible(p))) select(selection.filter(isVisible));
  }
  function setKeyVisible(key, visible) {
    if (visible) hiddenKeys.delete(key); else hiddenKeys.add(key);
    refreshVisibility();
  }
  function setClientView(on) { clientView = on; refreshVisibility(); }
  function isolate(groupOrNull) { isolated = groupOrNull; refreshVisibility(); }
  function hide(list) { for (const p of list) hiddenParts.add(p); select([]); refreshVisibility(); }
  function showAll() { hiddenParts.clear(); isolated = null; refreshVisibility(); }
  setViewMode(mode);

  /** Пошук деталі за текстом (QR-код, назва, артикул). Повертає список знайдених деталей. */
  function find(text) {
    const q = String(text || '').trim().toLowerCase();
    if (!q) return [];
    const words = q.split(/[\s,;|/]+/).filter((w) => w.length >= 2);
    const score = (p) => {
      const hay = `${p.name.title} ${p.name.article} ${p.group.name}`.toLowerCase();
      if (hay.includes(q)) return 100;
      return words.filter((w) => hay.includes(w)).length;
    };
    const ranked = parts.filter((p) => p.key !== 'room').map((p) => [p, score(p)]).filter(([, s]) => s > 0);
    if (!ranked.length) return [];
    const best = Math.max(...ranked.map(([, s]) => s));
    return ranked.filter(([, s]) => s === best).map(([p]) => p);
  }

  /** Габарит набору деталей (для «Наблизити»). */
  function boxOf(list) {
    const b = new THREE.Box3();
    for (const p of list) b.union(p.box);
    return b;
  }

  const count = (key) => parts.filter((p) => p.key === key).length;

  // Блоки для розмірів: габарит і куди дивиться фронт (за дверима/шухлядами; інакше — за формою)
  const blocks = [];
  for (const g of new Set(parts.map((p) => p.group))) {
    const own = g.parts.filter((p) => p.key !== 'room' && !p.technical);
    if (!own.length) continue;
    const b = boxOf(own);
    const s = b.getSize(new THREE.Vector3());
    if (s.y < 150 || Math.max(s.x, s.z) < 150) continue;
    const facing = new THREE.Vector3();
    for (const op of openers) if (own.includes(op.facade)) facing.add(op.dir);
    if (facing.lengthSq() < 1e-6) {
      if (s.x >= s.z) facing.set(0, 0, 1);
      else facing.set(Math.sign(bounds.center.x - b.getCenter(new THREE.Vector3()).x) || 1, 0, 0);
    }
    blocks.push({ name: g.name, box: b, facing: facing.normalize() });
  }

  return {
    kind: 'glb',
    name: info?.name || title,
    info,
    group,
    parts,
    bounds,
    blocks,
    update,
    highlight,
    select,
    setFocus,
    get selection() { return selection; },
    pick,
    find,
    boxOf,
    hide,
    showAll,
    cutaway,
    /** Стіни між точкою (камерою) і меблями — для рендерів аркушів. */
    wallsBetween,
    setViewMode,
    get viewMode() { return mode; },
    get hasHidden() { return hiddenParts.size > 0 || !!isolated; },
    /** Чи є в моделі шари з блоками (up / down): тоді вибір іде деталь → блок → шар. */
    hasLayers: parts.some((p) => p.layer && p.layer.parts !== p.group.parts && p.layer.parts.length > p.group.parts.length),
    setExplode(t) { explodeTarget = Math.min(1, Math.max(0, t)); },
    get explodeTarget() { return explodeTarget; },
    /** Габарит меблів у повністю розібраному стані — щоб камера відійшла й усе влізло. */
    explodedBox() {
      const b = new THREE.Box3();
      for (const rec of meshes) {
        if (rec.part.key === 'room' || !rec.mesh.visible || rec.part.host) continue;
        if (!rec.part.board && Math.max(rec.part.size.x, rec.part.size.y, rec.part.size.z) < 120) continue;
        const pb = (rec.opener ? rec.opener.box : rec.part.box).clone().translate(rec.outward.clone().multiplyScalar(EXPLODE_FACTOR));
        b.union(pb);
      }
      return b;
    },
    /** Відкрити (1) або закрити (0) усі двері й шухляди. */
    setOpen(t) { for (const op of openers) op.target = t ? 1 : 0; },
    /** Двері чи шухляда, до якої належить деталь (фасад, ручка, бік ящика), або null. */
    openerOf(part) { return openers.find((op) => op.parts.includes(part)) || null; },
    /** Відкрити/закрити одну: повертає true, якщо після натискання вона відкривається. */
    toggleOpener(op) {
      op.target = op.target ? 0 : 1;
      // Внутрішня шухляда за дверима: відкриваємо й двері; зачиняючи двері — спершу засуваємо її
      if (op.target === 1 && op.door) op.door.target = 1;
      if (op.target === 0 && op.kind === 'door') for (const o of openers) if (o.door === op) o.target = 0;
      return op.target === 1;
    },
    get anyOpen() { return openers.some((op) => op.target === 1); },
    /** Усі двері й шухляди (для демо «по черзі»). */
    get openerList() { return openers; },
    openers: { doors: openers.filter((o) => o.kind === 'door').length, drawers: openers.filter((o) => o.kind === 'drawer').length },
    setMaterialColor,
    /** LED-підсвітка: чи є в моделі, увімкнути/вимкнути, тон (warm | neutral | cold). */
    hasLed: ledParts.size > 0,
    get ledTone() { return ledTone; },
    defaultLedTone,
    setLed,
    materialSlots: slots,
    materialOptions: options.map((o) => ({ name: o.name, short: o.short, swatch: o.swatch })),
    setSlotMaterial,
    setKeyVisible,
    setClientView,
    isolate,
    get isolated() { return isolated; },
    technicalCount: parts.filter((p) => p.technical).length,
    hasFacades: count('facade') > 0,
    hasRoom: count('room') > 0,
    // Дані для вікна деталі
    describe(part) {
      const s = part.size;
      const mats = new Set();
      for (const rec of part.meshes) for (const m of [].concat(rec.original)) if (m.name) mats.add(splitName(m.name).title);
      return {
        title: part.name.title || 'Деталь',
        group: part.group.name,
        groupCount: part.group.parts.filter((p) => !p.technical || !clientView).length,
        article: part.name.article,
        dims: `${Math.round(s.x)} × ${Math.round(s.y)} × ${Math.round(s.z)} мм (ширина × висота × глибина)`,
        // Основний матеріал першим, крайки — в кінці
        material: [...mats]
          .filter((n) => !/^noname$/i.test(n))
          .sort((a, b) => /крайка/i.test(a) - /крайка/i.test(b))
          .slice(0, 2)
          .join('; '),
      };
    },
  };
}
