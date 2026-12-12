import { createViewer } from './scene.js';
import { buildFurniture, makeBoundsBox, dimensionAnchors, validateModel } from './furniture.js';
import { loadGltfModel } from './gltf-model.js';
import { createPanel, createInfoBox, createLabels, toast } from './ui.js';
import { createViewCube } from './viewcube.js';
import { initTelegram, startParam } from './telegram.js';
import { ICONS } from './icons.js';
import { createMenu, showModulesList, createRuler, showHelp, openSheet } from './extras.js';
import { prepareKp } from './kp.js';
import { createDims, boxDims } from './dims.js';
import { MANAGER_TELEGRAM } from './contact.js';
import { notify } from './notify.js';
import { loadDrill, matchPanel, showDrill, onlyProduction } from './drill.js';
import { showProduction } from './production.js';
import { createDrillHoles } from './drill-holes.js';
import { fetchFile } from './files.js';

// Готові варіанти кольору фасадів (перший пункт — колір/текстура з самого проєкту)
const FACADE_COLORS = [
  { name: 'Дуб натуральний', hex: '#c8a66f' },
  { name: 'Горіх', hex: '#6b4a2f' },
  { name: 'Білий', hex: '#f3f1ec' },
  { name: 'Графіт', hex: '#3c4046' },
  { name: 'Мокко', hex: '#a57c62' },
  { name: 'Сірий', hex: '#9da3a8' },
];

// Telegram тримає сайт у кеші й показує стару збірку. Якщо на сервері новіша — один раз перезавантажити
// з іншою адресою (кеш не спрацює). Хеш (#tgWebAppData… — підпис Telegram) зберігається.
if (!import.meta.env.DEV) {
  const mine = [...document.scripts].map((s) => s.src).find((s) => /assets\/index-[^/]+\.js/.test(s)) || '';
  fetch(`${location.pathname}?fresh=${Date.now()}`, { cache: 'no-store' }).then((r) => r.text()).then((html) => {
    const cur = (html.match(/assets\/index-[^"']+\.js/) || [])[0];
    if (!cur || !mine || mine.includes(cur)) return;
    const key = 'm3-fresh-' + cur;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch { return; }
    const u = new URL(location.href);
    u.searchParams.set('v', Date.now().toString(36));
    location.replace(u.toString());
  }).catch(() => {});
}

const DEFAULT_MODEL = 'sample-cabinet';
const $ = (id) => document.getElementById(id);

/** Назва моделі з адреси ?model=... Лише латиниця, цифри й дефіс (щоб не було ../). */
function getModelName() {
  // Пряме посилання з Telegram (?startapp=<назва>__<ключ>) має перевагу над ?model=
  const sp = startParam();
  const raw = (sp && sp.model) || new URLSearchParams(window.location.search).get('model') || DEFAULT_MODEL;
  return /^[a-zA-Z0-9-]{1,64}$/.test(raw) ? raw : null;
}

// Перевірка «магічних» байтів GLB: dev-сервер на відсутній файл віддає index.html з кодом 200
function isGlb(buffer) {
  if (buffer.byteLength < 12) return false;
  const b = new Uint8Array(buffer, 0, 4);
  return b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46; // "glTF"
}

const mb = (n) => (n / 1024 / 1024).toFixed(1);

/** Завантаження з прогресом (для екрана з логотипом). */
async function fetchWithProgress(file, onProgress) {
  const res = await fetchFile(file);
  if (!res) return null;
  if (!res.body) return res.arrayBuffer();
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const out = new Uint8Array(got);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out.buffer;
}

/** Спершу шукаємо data/<назва>.glb (модель з БАЗИСу), потім data/<назва>.json. */
async function loadModel(name, onProgress) {
  try {
    const buffer = await fetchWithProgress(`${name}.glb`, onProgress);
    if (buffer && isGlb(buffer)) return loadGltfModel(buffer, name);
  } catch (err) {
    console.warn('GLB не завантажився, пробуємо JSON', err);
  }

  const res = await fetch(`data/${name}.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Не вдалося знайти модель «${name}» (помилка ${res.status}).`);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Модель «${name}» не знайдено або файл пошкоджено.`);
  }
  validateModel(data);
  const model = buildFurniture(data);
  model.kind = 'json';
  model.name = data.name ?? name;
  model.defaultFacadeColor = data.materials?.facade?.color ?? '#8b6f4e';
  model.hasFacades = model.parts.some((p) => p.key === 'facade');
  model.hasRoom = false;
  return model;
}

/** Чи відмінено проєкт: data/revoked.json — список назв закритих моделей. */
async function isRevoked(name) {
  try {
    const res = await fetch('data/revoked.json', { cache: 'no-cache' });
    if (!res.ok) return false;
    const list = await res.json();
    return Array.isArray(list) && list.includes(name);
  } catch {
    return false;
  }
}

/** Термін дії пропозиції: data/expiry.json — { назва: "РРРР-ММ-ДД" } (останній день, коли ще відкривається). */
async function expiryOf(name) {
  try {
    const res = await fetch('data/expiry.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    const map = await res.json();
    const d = map && map[name];
    return /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null;
  } catch {
    return null;
  }
}
const isExpired = (d) => !!d && new Date(`${d}T23:59:59`) < new Date();
const uaDate = (d) => d.split('-').reverse().join('.');

function showError(message) {
  $('title').textContent = 'Помилка';
  $('loader').classList.add('done');
  const box = $('error');
  box.textContent = message;
  box.hidden = false;
  $('info').replaceChildren(); // «Завантаження моделі…» більше не актуальне
}

// Режим знімка для прев'ю в боті: ?shot=1 — лише сцена без інтерфейсу, кадр у window.__shot
const SHOT = new URLSearchParams(window.location.search).get('shot') === '1';

async function main() {
  if (SHOT) document.body.classList.add('shot');
  const tg = initTelegram();
  const inTelegram = !!(tg && tg.platform && tg.platform !== 'unknown');
  const canvas = $('canvas');
  const viewer = createViewer(canvas);
  const info = createInfoBox($('info'));
  const labels = createLabels($('labels'));

  const name = getModelName();
  if (!name) {
    return showError('Некоректна назва моделі в адресі. Використовуйте лише латинські літери, цифри й дефіс.');
  }

  // ---- Екран завантаження: логотип, назва, прогрес у МБ ----
  $('loader-name').textContent = name;
  info.message('Завантаження моделі…');
  const onProgress = (got, total) => {
    $('loader-fill').style.width = total ? `${Math.min(100, (got / total) * 100)}%` : '60%';
    $('loader-text').textContent = total ? `${mb(got)} / ${mb(total)} МБ` : `${mb(got)} МБ`;
  };

  // Термін дії пропозиції минув — модель не показуємо, менеджеру сигнал «клієнт повернувся»
  const expiry = SHOT ? null : await expiryOf(name);
  // Термін не блокує: менеджера (він ці пропозиції й створює) і проєкт з увімкненим підтвердженням
  const expiredRes = isExpired(expiry) ? await notify('expired', name, name, tg) : null;
  if (isExpired(expiry) && !(expiredRes && ((expiredRes.confirm && expiredRes.confirm.state === 'done') || expiredRes.manager))) {
    $('loader').classList.add('done');
    showError(`Термін дії цієї пропозиції минув ${uaDate(expiry)}. Ціни могли змінитися — напишіть менеджеру М3 @${MANAGER_TELEGRAM}, і ми оновимо пропозицію.`);
    $('title').textContent = 'Пропозиція завершилась';
    return;
  }

  // Модель могли щойно надіслати, а сайт ще оновлюється (~1 хв): не показуємо помилку одразу,
  // а чекаємо до 3 хв і пробуємо знову
  let model;
  // Клієнт відмовився від проєкту — на цьому пристрої доступу більше немає
  const closedKey = `m3-closed-${name}`;
  let closedHere = false;
  try { closedHere = !!localStorage.getItem(closedKey); } catch { /* без сховища */ }
  // Менеджер (за підписом Telegram) — свої проєкти не закриваються: знімаємо стару позначку й відкриваємо
  if (closedHere && !SHOT && tg && tg.initData) {
    const r = await notify('open', name, '', tg);
    if (r && r.manager) { try { localStorage.removeItem(closedKey); } catch { /* немає */ } closedHere = false; }
  }
  if (closedHere && !SHOT) {
    $('loader').classList.add('done');
    showError(`Ви відмовилися від цього проєкту, тож доступ до 3D-моделі закрито. Якщо передумали — напишіть менеджеру @${MANAGER_TELEGRAM}.`);
    $('title').textContent = 'Доступ закрито';
    return;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      model = await loadModel(name, onProgress);
      break;
    } catch (err) {
      const notYet = /\(помилка 404\)|не знайдено/i.test(err.message || '');
      // Проєкт відмінено (tools/revoke-order.mjs) — не чекаємо публікації, одразу кажемо
      if (notYet && await isRevoked(name)) {
        $('loader').classList.add('done');
        showError('Доступ до цієї 3D-моделі закрито. З питаннями — звертайтеся до М3.');
        $('title').textContent = 'Доступ закрито';
        return;
      }
      if (!notYet || attempt >= 18) {
        console.error(err);
        return showError(err.message || 'Не вдалося відкрити модель.');
      }
      $('loader-text').textContent = 'Модель ще публікується, зачекайте хвилинку…';
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
  const isGlbModel = model.kind === 'glb';

  viewer.scene.add(model.group);
  if (import.meta.env.DEV) window.__viewer = { viewer, model }; // лише для налагодження локально
  const boundsBox = makeBoundsBox(model.bounds);
  viewer.scene.add(boundsBox);

  viewer.resize();
  viewer.frame(model.bounds);
  // Шапка: назва виробу і префікс позначення (номер замовлення) з БАЗИСу
  const subtitle = [model.info?.prefix, model.info?.order && model.info.order !== model.info.prefix ? model.info.order : ""].filter(Boolean).join(" · ");
  $('title').textContent = subtitle ? `${model.name} · ${subtitle}` : model.name;
  $('loader-name').textContent = model.name;
  document.title = `${model.name} — М3`;
  $('loader-fill').style.width = '100%';
  $('loader').classList.add('done');
  if (!SHOT) viewer.intro();
  // QR з виробничого аркуша: ?at=x,y,z — показати лише блок, у якому ця точка (найменший за об'ємом)
  const atParam = new URLSearchParams(location.search).get('at');
  if (atParam && isGlbModel && !SHOT) {
    const [ax, ay, az] = atParam.split(',').map(Number);
    if ([ax, ay, az].every(Number.isFinite)) {
      const pt = model.bounds.center.clone().set(ax, ay, az);
      let best = null;
      for (const g of new Set(model.parts.filter((p) => p.group && p.key !== 'room').map((p) => p.group))) {
        const b = model.boxOf(g.parts);
        if (!b.clone().expandByScalar(5).containsPoint(pt)) continue;
        const s = b.getSize(pt.clone());
        const vol = s.x * s.y * s.z;
        if (!best || vol < best.vol) best = { g, b, vol };
      }
      if (best) setTimeout(() => { model.isolate(best.g); refreshTools(); viewer.focusBox(best.b); }, 1700);
    }
  }
  // Відкриття — менеджеру; якщо цей клієнт уже відмовлявся (з іншого пристрою) — доступ закрито
  const openRes = SHOT ? Promise.resolve(null) : notify('open', name, $('title').textContent, tg);
  openRes.then((r) => {
    if (r && r.closed) { try { localStorage.setItem(closedKey, '1'); } catch { /* немає */ } location.reload(); }
  });

  // ---- Вибір деталі або цілого блоку ----
  let blockMode = false;
  let layerMode = false; // вибір цілим шаром (up / down), коли в моделі є шари з блоками
  const selGroup = () => (layerMode && current.layer ? current.layer : current.group);
  let current = null; // вибрана деталь (для блоку — будь-яка деталь блоку)
  // Присадка: лише менеджеру (ключ від воркера за підписом Telegram); у клієнта — null, кнопки немає
  let drillPanels = null;
  let drillHoles = null;
  let focusOn = false;
  if (isGlbModel && !SHOT) {
    // Лише локальна перевірка (у зібраний сайт не потрапляє): ?drilltest — тестова присадка з sessionStorage
    const devDrill = import.meta.env.DEV && new URLSearchParams(location.search).has('drilltest')
      ? Promise.resolve((() => { try { const d = JSON.parse(sessionStorage.getItem('drilltest')); return Object.assign(d.panels, { spec: d.spec || [], info: d.info || {} }); } catch { return null; } })())
      : null;
    (devDrill || loadDrill(name, tg)).then((p) => {
      drillPanels = onlyProduction(p, model); // без стін, підлоги, розеток і техніки — лише панелі й фурнітура
      // Отвори присадки в 3D — у рентгені та при вибраній деталі (менеджеру)
      if (p) drillHoles = createDrillHoles(model, drillPanels);
      if (p) refreshInfo();
    });
  }

  function refreshInfo() {
    if (!current) {
      info.show(null, isGlbModel && model.hasHidden ? { isolated: true, onIsolate: showAll } : null);
      return;
    }
    const d = model.describe(current);
    if (blockMode && isGlbModel) {
      const box = model.boxOf(selGroup().parts);
      const s = box.getSize(box.min.clone());
      d.title = (layerMode ? 'Шар · ' : '') + selGroup().name;
      d.dims = `${Math.round(s.x)} × ${Math.round(s.y)} × ${Math.round(s.z)} мм (габарит ${layerMode ? 'шару' : 'блоку'})`;
      d.material = '';
      d.article = '';
      d.group = '';
    }
    const actions = isGlbModel ? {
      isolated: !!model.isolated,
      onIsolate: () => {
        if (model.isolated) showAll();
        else { model.isolate(selGroup()); refreshTools(); refreshInfo(); viewer.focusBox(model.boxOf(selGroup().parts)); }
      },
      onFocus: () => viewer.focusBox(model.boxOf(selectedParts())),
    } : null;
    // Присадка (лише менеджеру): деталь шукаємо за габаритом
    const dp = actions && drillPanels && !blockMode ? matchPanel(drillPanels, current.box) : null;
    if (dp) actions.drill = { count: (dp.h || []).length, onOpen: () => showDrill(dp) };
    info.show(d, actions);
  }

  const selectedParts = () => (!current ? [] : blockMode && isGlbModel ? selGroup().parts : [current]);

  /** Вибрана деталь показується рентгеном: сама прозора, кріплення й фурнітура в ній видно крізь усе. */
  function selectPart(part) {
    current = part;
    if (isGlbModel) {
      model.select(selectedParts());
      model.setFocus(part ? selectedParts() : null);
      focusOn = !!part;
    } else model.highlight(part);
    refreshInfo();
    refreshTools();
    refreshDims();
  }

  // ---- Розміри (плитка «Розміри»): вибране — його розміри; нічого не вибрано — ланцюжки й габарити ----
  const dims = isGlbModel ? createDims(viewer.scene, $('labels')) : null;
  let dimsOn = false;
  function refreshDims() {
    if (!dims) return;
    if (!dimsOn) { dims.show(null); return; }
    // Розміри — лише вибраного блоку (шару): без блоку загальні розміри всієї моделі лише заважають
    dims.show(current && blockMode ? boxDims(model.boxOf(selectedParts())) : null);
  }

  function showAll() {
    model.showAll();
    refreshTools();
    refreshInfo();
  }

  // Лінійка: дві точки на моделі → відстань у мм
  const meshesForRuler = [];
  model.group.traverse((o) => { if (o.isMesh) meshesForRuler.push(o); });
  const ruler = createRuler({
    scene: viewer.scene,
    camera: viewer.camera,
    canvas,
    layer: $('rulers'),
    controls: viewer.controls,
    getMeshes: () => meshesForRuler,
  });
  function toggleRuler() {
    ruler.setActive(!ruler.active);
    toast($('toast'), ruler.active
      ? 'Лінійка: тримайте палець і наводьте — точка прилипає до кутів і ребер; відпустіть, щоб поставити'
      : 'Лінійку вимкнено');
    refreshTools();
  }

  let downAt = null;
  canvas.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!downAt) return;
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
    downAt = null;
    if (moved > 6) return;
    if (ruler.active) return; // натискання забирає лінійка
    const hit = model.pick(e.clientX, e.clientY, viewer.camera, canvas);
    if (animMode) {
      const op = hit && model.openerOf ? model.openerOf(hit) : null;
      if (op) model.toggleOpener(op);
      else if (hit) toast($('toast'), 'Це не двері й не шухляда');
      return;
    }
    selectPart(hit);
  });
  info.show(null);

  // ---- Панель іконок над сценою (лише для моделей з БАЗИСу) ----
  // Сканувати · Блок · Анімація · Підсвітка (лампочка, якщо є LED) · Сховати.
  // «Розібрати» й «Лінійка» — у меню ☰; КП — кнопкою вгорі (у шапці).
  const toolbar = $('toolbar');
  const tools = {};
  let animMode = false;   // режим анімації: натискання на фасад відкриває/закриває саме його
  let explodeOn = false;
  let ledOn = false;
  function tool(id, title, icon, onClick, caption) {
    const b = document.createElement('button');
    b.className = 'tool';
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = icon + `<span class="tool-cap">${caption}</span>`;
    b.addEventListener('click', onClick);
    toolbar.append(b);
    tools[id] = b;
    return b;
  }

  // Вибір тону підсвітки: три кружечки під панеллю, видно лише коли лампочка увімкнена
  const tonePicker = document.createElement('div');
  tonePicker.className = 'tone-picker';
  tonePicker.hidden = true;
  const TONES = [['warm', 'Теплий', '#ffc27a'], ['neutral', 'Нейтральний', '#fff2dc'], ['cold', 'Холодний', '#e2ecff']];
  for (const [id, label, color] of TONES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tone';
    b.dataset.tone = id;
    b.title = label;
    b.setAttribute('aria-label', `Підсвітка: ${label.toLowerCase()}`);
    b.style.background = color;
    b.innerHTML = `<span>${label}</span>`;
    b.addEventListener('click', () => { model.setLed(true, id); refreshTools(); });
    tonePicker.append(b);
  }

  function refreshTools() {
    if (!isGlbModel) return;
    tools.block.setAttribute('aria-pressed', String(blockMode));
    { const cap = tools.block.querySelector('.tool-cap'); if (cap) cap.textContent = layerMode ? 'Шар' : 'Блок'; }
    tools.anim.setAttribute('aria-pressed', String(animMode));
    if (tools.led) {
      tools.led.setAttribute('aria-pressed', String(ledOn));
      tonePicker.hidden = !ledOn;
      for (const b of tonePicker.children) b.classList.toggle('active', b.dataset.tone === model.ledTone);
    }
    const canShow = !current && model.hasHidden;
    tools.hide.innerHTML = (canShow ? ICONS.show : ICONS.hide) + `<span class="tool-cap">${canShow ? 'Показати' : 'Сховати'}</span>`;
    tools.hide.title = canShow ? 'Показати все' : 'Сховати виділене';
    tools.hide.disabled = !current && !model.hasHidden;
  }

  if (isGlbModel) {
    toolbar.hidden = false;

    tool('scan', 'Сканувати QR-код деталі', ICONS.scan, () => scanPart(), 'Сканувати');
    tool('block', 'Вибір цілим блоком', ICONS.block, () => {
      // Деталь ↔ блок (шари не вибираються — лише блоки)
      blockMode = !blockMode;
      layerMode = false;
      if (current) selectPart(current); else refreshTools();
      toast($('toast'), !blockMode ? 'Вибір окремої деталі' : layerMode ? 'Вибір шаром: натисніть на будь-яку деталь шару' : 'Вибір блоком: натисніть на будь-яку деталь блоку');
    }, 'Блок');
    let animTap = 0;
    let demoRun = 0; // номер поточного демо; новий натиск зупиняє старе
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // Демо: двері й шухляди по черзі зліва направо (як бачить камера) відчиняються, потім так само зачиняються
    async function demo() {
      const my = ++demoRun;
      const list = model.openerList
        .map((op) => ({ op, x: op.facade.center.clone().project(viewer.camera).x }))
        .sort((a, b) => a.x - b.x)
        .map((e) => e.op);
      // Фасади можуть перетинатися (кути, сусідні двері) — тому по одному: відчинився, постояв, зачинився, далі наступний
      const until = async (op, v) => { while (my === demoRun && op.now !== v) await wait(50); };
      model.setOpen(0);
      list.forEach((op) => { op.speed = 1.6; }); // у демо швидше, ніж при натисканні на фасад
      try {
        for (const op of list) {
          if (my !== demoRun) return;
          await until(op, 0);
          op.target = 1;
          await until(op, 1);
          await wait(200);
          if (my !== demoRun) return;
          op.target = 0;
          await until(op, 0);
        }
      } finally {
        if (my === demoRun) list.forEach((op) => { op.speed = 1; });
      }
    }
    tool('anim', 'Анімація: натисніть на фасад, щоб відкрити; подвійне натискання — усі по черзі', ICONS.open, () => {
      const { doors, drawers } = model.openers;
      if (!doors && !drawers) { toast($('toast'), 'У моделі не знайдено дверей на петлях чи шухляд'); return; }
      demoRun++; // будь-яке натискання зупиняє демо
      model.openerList.forEach((op) => { op.speed = 1; });
      // Подвійне натискання: демо «по черзі», режим анімації лишається увімкненим
      const now = Date.now();
      if (now - animTap < 400) {
        animTap = 0;
        animMode = true;
        refreshTools();
        demo();
        return;
      }
      animTap = now;
      animMode = !animMode;
      if (animMode) {
        selectPart(null);
        toast($('toast'), 'Натисніть на фасад — відкриється. Двічі на «Анімація» — усі по черзі');
      } else {
        model.setOpen(0); // виходячи з режиму, зачиняємо все
      }
      refreshTools();
    }, 'Анімація');
    if (model.hasLed) {
      tool('led', 'Підсвітка', ICONS.bulb, () => {
        ledOn = !ledOn;
        model.setLed(ledOn);
        viewer.setDim(ledOn);
        refreshTools();
      }, 'Підсвітка');
      toolbar.after(tonePicker);
    }
    tool('hide', 'Сховати виділене', ICONS.hide, () => {
      if (current) {
        model.hide(selectedParts());
        current = null;
        refreshInfo();
        refreshTools();
      } else if (model.hasHidden) {
        showAll();
      }
    }, 'Сховати');
    refreshTools();
  }

  /** Пошук деталі за QR-кодом: у Telegram — вбудований сканер, у браузері — камера або введення тексту. */
  function applySearch(text) {
    const found = model.find(text);
    if (!found.length) {
      toast($('toast'), `Не знайдено: «${String(text).slice(0, 40)}»`);
      return;
    }
    current = found[0];
    model.select(blockMode ? selGroup().parts : found);
    refreshInfo();
    refreshTools();
    viewer.focusBox(model.boxOf(found));
    refreshDims();
    toast($('toast'), found.length > 1 ? `Знайдено деталей: ${found.length}` : `Знайдено: ${found[0].name.title}`);
  }

  function scanPart() {
    if (inTelegram && tg.showScanQrPopup) {
      tg.showScanQrPopup({ text: 'Наведіть камеру на QR-код деталі' }, (text) => {
        applySearch(text);
        return true; // закрити сканер після першого коду
      });
      return;
    }
    // У браузері: назва або артикул з етикетки
    const text = window.prompt('Введіть назву, артикул або текст з QR-коду деталі:');
    if (text) applySearch(text);
  }

  // ---- Панель керування ----
  const colorOptions = [
    isGlbModel
      ? { name: 'Як у проєкті', hex: null, swatch: 'linear-gradient(135deg,#f6f4ef 0%,#d8d1c5 100%)' }
      : { name: 'Як у проєкті', hex: model.defaultFacadeColor },
    ...FACADE_COLORS,
  ];
  const roomSpin = model.hasRoom ? 0.55 : Infinity;
  let roomShown = true;
  let roomBeforeExplode = false; // кімната відкрита лише спереду — гойдаємо, а не крутимо по колу

  // КП: зашифрований файл data/<назва>.kp.bin + ключ у посиланні (#kp=…)
  const openKp = await prepareKp(name);

  const panel = createPanel($('panel'), {
    onViewMode: isGlbModel ? (m) => model.setViewMode(m) : null,
    onDims(on) {
      if (dims) {
        dimsOn = on;
        refreshDims();
        if (on && !(current && blockMode)) toast($('toast'), 'Розміри показуються для блоку: натисніть «Блок» і оберіть модуль');
        return;
      }
      boundsBox.visible = on;
      labels.setItems(on ? dimensionAnchors(model.bounds) : []);
      labels.setVisible(on);
    },
    onFacadesVisible: (on) => model.setKeyVisible('facade', on),
    onRoomVisible: model.hasRoom ? (on) => { roomShown = on; model.setKeyVisible('room', on); } : null,
    onKp: null, // КП — кнопкою вгорі в шапці
    onSpin: (on) => viewer.setSpin(on, roomSpin),
    // Для моделей з БАЗИСу «Розібрати» — на панелі іконок над моделлю; у панелі лише для простих JSON-моделей
    onExplode: isGlbModel ? null : (t) => model.setExplode(t),
    onFacadeColor: (hex) => model.setMaterialColor('facade', hex),
    onSlotMaterial: (slot, index) => model.setSlotMaterial(slot, index),
    onReset: () => viewer.resetView(),
  }, colorOptions, { facades: model.hasFacades, viewMode: isGlbModel ? model.viewMode : undefined, materialSlots: model.materialSlots, materialOptions: model.materialOptions });
  viewer.onSpinStop = () => panel.setSpin(false);

  /** Розібрати / зібрати (кнопка на панелі іконок). */
  function doExplode(on) {
    explodeOn = on;
    model.setExplode(on ? 1 : 0);
    if (on) {
      // Стіни заважають бачити розібрані деталі — ховаємо, а камера відходить, щоб влізло все
      roomBeforeExplode = model.hasRoom && roomShown;
      if (roomBeforeExplode) { model.setKeyVisible('room', false); panel.setRoom(false); }
      // Схему розбирання найкраще видно спереду трохи згори й зліва
      viewer.focusBox(model.explodedBox(), [-0.2, 0.55, 1]);
    } else {
      if (roomBeforeExplode) { model.setKeyVisible('room', true); panel.setRoom(true); roomBeforeExplode = false; }
      viewer.resetView();
    }
    refreshTools();
  }

  // ---- Кубик орієнтації ----
  const cube = createViewCube($('viewcube'), viewer.camera, viewer.controls, (dir) => viewer.viewFrom(dir));

  // ---- Поділитися посиланням ----
  const share = $('share');
  share.hidden = false;
  share.addEventListener('click', async () => {
    const url = window.location.href;
    if (inTelegram && tg.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent('3D-модель від М3')}`);
    } else if (navigator.share) {
      try { await navigator.share({ title: `${model.name} — М3`, url }); } catch { /* скасовано */ }
    } else {
      try { await navigator.clipboard.writeText(url); toast($('toast'), 'Посилання скопійовано'); }
      catch { window.prompt('Скопіюйте посилання:', url); }
    }
  });

  // ---- КП — кнопкою вгорі (у шапці), лише якщо КП є і посилання з ключем ----
  if (openKp) {
    const kpBtn = $('kpbtn');
    kpBtn.hidden = false;
    kpBtn.addEventListener('click', () => { notify('kp', name, $('title').textContent, tg); openKp(model.name); });
  }

  // ---- Шторка панелі на телефоні: тап або свайп по смужці — розгорнути/згорнути ----
  {
    const sidebar = $('sidebar');
    const handle = document.createElement('div');
    handle.className = 'sheet-handle';
    handle.setAttribute('role', 'button');
    handle.setAttribute('aria-label', 'Розгорнути або згорнути панель');
    sidebar.prepend(handle);
    const setOpen = (on) => {
      document.body.classList.toggle('sheet-open', on);
      if (!on) sidebar.scrollTop = 0;
    };
    // Хрестик у розгорнутій шторці
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'sheet-close';
    close.setAttribute('aria-label', 'Згорнути');
    close.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
    close.addEventListener('click', (e) => { e.stopPropagation(); setOpen(false); });
    handle.append(close);
    // «Ще» — остання плитка в рядку кнопок: матеріали, анімація, скинути вид
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'tile tile-more';
    more.setAttribute('aria-label', 'Ще');
    more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="16" cy="7" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="17" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><span class="tile-cap">Ще</span>';
    more.addEventListener('click', () => setOpen(!document.body.classList.contains('sheet-open')));
    const mainTiles = sidebar.querySelector('.tiles-main');
    if (mainTiles) mainTiles.append(more);
    // Тап по картці деталі в згорнутій шторці — розгорнути (там кнопки «Ізолювати», «Наблизити»)
    $('info').addEventListener('click', (e) => {
      if (!document.body.classList.contains('sheet-open') && !e.target.closest('button')) setOpen(true);
    });
    // Висота шторки — щоб «Замовити», логотип і кубик стояли над нею, а не під нею
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--sheet-h', `${sidebar.offsetHeight}px`));
    ro.observe(sidebar);
    let y0 = null;
    handle.addEventListener('pointerdown', (e) => { y0 = e.clientY; handle.setPointerCapture(e.pointerId); });
    handle.addEventListener('pointerup', (e) => {
      if (y0 === null) return;
      const dy = e.clientY - y0;
      y0 = null;
      if (dy < -25) setOpen(true);
      else if (dy > 25) setOpen(false);
      else setOpen(!document.body.classList.contains('sheet-open'));
    });
    // Свайп униз по самій панелі, коли вона прокручена до верху, — теж згортає
    let t0 = null;
    sidebar.addEventListener('touchstart', (e) => { t0 = sidebar.scrollTop === 0 ? e.touches[0].clientY : null; }, { passive: true });
    sidebar.addEventListener('touchend', (e) => {
      if (t0 !== null && e.changedTouches[0].clientY - t0 > 60) setOpen(false);
      t0 = null;
    });
    // Натиснули на модель — шторку ховаємо, щоб не заважала
    canvas.addEventListener('pointerdown', () => setOpen(false));
  }

  // ---- «Замовити»: чат з менеджером у Telegram, повідомлення вже з назвою і номером ----
  if (MANAGER_TELEGRAM && !SHOT) {
    const orderBtn = $('order'); // «Замовити» більше не показуємо — замість неї «Підтверджую» / «Є корективи»
    orderBtn.innerHTML = ICONS.chat + '<span>Замовити</span>';
    // «Замовити». З міні-апки Telegram (iPhone) не пускає клієнта в особистий чат з людиною — перевірено
    // всіма способами. Тому заявка йде через бота: клієнт дозволяє боту писати, воркер шле менеджеру заявку,
    // а клієнту — повідомлення в чаті з ботом з кнопкою «Написати менеджеру» (кнопка в чаті відкриває чат завжди).
    // У звичайному браузері — просто відкриваємо t.me (там це працює).
    const chatUrl = `https://t.me/${MANAGER_TELEGRAM}`;
    const sheetBtn = (label, fn, main) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = main ? 'btn order-go' : 'btn';
      b.innerHTML = (main ? ICONS.chat : '') + `<span>${label}</span>`;
      b.addEventListener('click', fn);
      return b;
    };
    const askWrite = () => new Promise((resolve) => {
      try {
        if (inTelegram && tg.requestWriteAccess && (!tg.isVersionAtLeast || tg.isVersionAtLeast('6.9'))) {
          tg.requestWriteAccess((granted) => resolve(!!granted));
          return;
        }
      } catch { /* нижче */ }
      resolve(false);
    });
    orderBtn.addEventListener('click', async () => {
      const body = document.createElement('div');
      body.className = 'order-sheet';
      const msg = document.createElement('p');
      body.append(msg);
      if (!inTelegram) {
        notify('order', name, $('title').textContent, tg);
        msg.textContent = `Напишіть нам у Telegram @${MANAGER_TELEGRAM} — порахуємо, відповімо на питання й узгодимо замір.`;
        body.append(sheetBtn(`Написати @${MANAGER_TELEGRAM}`, () => window.open(chatUrl, '_blank', 'noopener'), true));
        openSheet('Замовити', body);
        return;
      }
      msg.textContent = 'Надсилаємо заявку менеджеру…';
      const close = openSheet('Замовити', body);
      await askWrite(); // Telegram питає «Дозволити боту писати вам?» — потрібне, щоб бот надіслав кнопку в чат
      const res = await notify('order', name, $('title').textContent, tg);
      if (res && res.client === 'sent') {
        msg.innerHTML = '✅ <b>Заявку надіслано!</b> Менеджер зв\'яжеться з вами найближчим часом.<br><br>У чаті з ботом М3 вже є повідомлення з кнопкою <b>«Написати менеджеру»</b>.';
        body.append(sheetBtn('Перейти в чат', () => {
          try { tg.disableClosingConfirmation && tg.disableClosingConfirmation(); tg.close(); } catch { /* немає */ }
        }, true));
      } else if (res && res.ok) {
        msg.innerHTML = '✅ <b>Заявку надіслано!</b> Менеджер напише вам у Telegram найближчим часом.';
        body.append(sheetBtn('Добре', close, true));
      } else {
        msg.textContent = `Не вдалося надіслати заявку. Напишіть, будь ласка, менеджеру в Telegram: @${MANAGER_TELEGRAM}`;
        body.append(sheetBtn('Закрити', close, true));
      }
    });

    // «Відмовитись»: клієнт одним тапом вибирає причину — менеджеру сповіщення з нею
    const declineBtn = $('decline');
    declineBtn.hidden = false;
    // Термін дії пропозиції — над кнопкою
    if (expiry && !isExpired(expiry)) {
      const chip = $('valid');
      chip.textContent = `Ціна дійсна до ${uaDate(expiry)}`;
      chip.hidden = false;
    }
    declineBtn.addEventListener('click', () => {
      const body = document.createElement('div');
      body.className = 'order-sheet';
      const msg = document.createElement('p');
      msg.textContent = 'Шкода! Підкажіть, будь ласка, чому — це допоможе нам стати кращими:';
      body.append(msg);
      let close = () => {};
      const send = async (reason) => {
        body.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        // «Дорого» — бот напише клієнту пропозицію підібрати дешевший варіант (потрібен дозвіл писати)
        if (reason === 'Дорого') await askWrite();
        const res = await notify('decline', name, $('title').textContent, tg, reason);
        // Після відмови доступ до моделі закривається (на цьому пристрої — одразу, в Telegram — і з інших)
        // Менеджер тисне «Відмовитись» на своєму проєкті (перевірка) — нічого не закриваємо
        const own = !!(res && (res.client === 'own' || res.manager));
        const closeAccess = () => { try { localStorage.setItem(closedKey, '1'); } catch { /* немає */ } };
        if (res && res.ok && !own) closeAccess();
        body.replaceChildren(msg);
        if (res && res.client === 'sent') {
          msg.innerHTML = 'Розуміємо! Ми можемо підібрати <b>дешевші матеріали чи фурнітуру</b> — вигляд майже не зміниться.<br><br>У чаті з ботом М3 вже є повідомлення з кнопкою «Написати менеджеру».';
          body.append(sheetBtn('Перейти в чат', () => {
            try { tg.disableClosingConfirmation && tg.disableClosingConfirmation(); tg.close(); } catch { /* немає */ }
          }, true));
          return;
        }
        msg.textContent = !(res && res.ok)
          ? `Не вдалося надіслати. Напишіть, будь ласка, менеджеру: @${MANAGER_TELEGRAM}`
          : reason === 'Дорого'
            ? `Розуміємо! Ми можемо підібрати дешевші матеріали чи фурнітуру — вигляд майже не зміниться. Напишіть менеджеру @${MANAGER_TELEGRAM}, і ми порахуємо варіант.`
            : 'Дякуємо, що переглянули проєкт! Якщо передумаєте — ми на зв\'язку.';
        body.append(sheetBtn('Закрити', () => { close(); if (res && res.ok && !own) location.reload(); }, true));
      };
      for (const r of ['Дорого', 'Обрали іншого виконавця', 'Повернемось пізніше']) {
        const b = sheetBtn(r, () => send(r));
        b.classList.add('reason');
        body.append(b);
      }
      // Своя відповідь
      const own = document.createElement('textarea');
      own.className = 'reason-text';
      own.rows = 2;
      own.maxLength = 300;
      own.placeholder = 'Або напишіть свою причину…';
      const ownBtn = sheetBtn('Надіслати', () => { const t = own.value.trim(); if (t) send(t); }, true);
      ownBtn.hidden = true;
      own.addEventListener('input', () => { ownBtn.hidden = !own.value.trim(); });
      body.append(own, ownBtn);
      close = openSheet('Відмовитись', body);
    });
  }

  // ---- Дві кнопки замість «Замовити»: «Підтверджую проєкт і КП» та «Є корективи» (+ дрібне «відмовитись»).
  // Стан — з воркера (KV conf:<модель>): підтверджено → лише позначка; корективи → позначка, але підтвердити можна;
  // нова версія (перепублікація) скидає стан і показує «Оновлено».
  const uaDay = (t) => new Date(t).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
  // Згорнуто — лише плашка «✓ Підтвердити КП ▴»; тап розкриває дату й усі три дії, дотик до моделі згортає
  const bar = document.querySelector('.order-bar');
  const toggle = $('order-toggle');
  const setOpen = (open) => {
    bar.classList.toggle('collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.innerHTML = open ? '<span>Згорнути</span><span class="chev">▾</span>'
      : ICONS.check + `<span>Підтвердити ${openKp ? 'КП' : 'проєкт'}</span><span class="chev">▴</span>`;
  };
  if (!SHOT) {
    toggle.addEventListener('click', () => setOpen(bar.classList.contains('collapsed')));
    canvas.addEventListener('pointerdown', () => { if (!bar.classList.contains('collapsed') && !toggle.hidden) setOpen(false); });
  }
  const showConfirm = (c) => {
    if (SHOT) return;
    c = c || {};
    $('order').hidden = true;
    const btn = $('confirm');
    const rem = $('remark');
    const chip = $('confirmed');
    if (c.state === 'done') {
      for (const id of ['decline', 'valid', 'remark']) $(id).hidden = true;
      btn.hidden = true;
      toggle.hidden = true;
      bar.classList.remove('collapsed'); // лишається тільки маленька позначка «Проєкт підтверджено»
      chip.innerHTML = ICONS.check + `<span>Проєкт підтверджено${c.at ? ` ${uaDay(c.at)}` : ''}</span>`;
      chip.hidden = false;
      return;
    }
    if (toggle.hidden) { toggle.hidden = false; setOpen(false); }
    btn.hidden = false;
    rem.hidden = false;
    btn.innerHTML = ICONS.check + `<span>Підтверджую проєкт${openKp ? ' і КП' : ''}</span>`;
    const note = c.state === 'remark' ? `Корективи надіслано${c.at ? ` ${uaDay(c.at)}` : ''}` : c.updated ? `Проєкт оновлено ${uaDay(c.updated)}` : '';
    chip.hidden = !note;
    if (note) chip.innerHTML = `<span>${note}</span>`;
  };
  if (!SHOT) {
    showConfirm(null); // кнопки — одразу, стан підтягнеться з воркера
    const btnOf = (label, fn, main) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = main ? 'btn order-go' : 'btn';
      b.innerHTML = (main ? ICONS.check : '') + `<span>${label}</span>`;
      b.addEventListener('click', fn);
      return b;
    };
    // Дозвіл боту писати — щоб клієнт отримав відповідь у чаті (і «проєкт оновлено» після правок)
    const writeOk = () => new Promise((resolve) => {
      try {
        if (inTelegram && tg.requestWriteAccess && (!tg.isVersionAtLeast || tg.isVersionAtLeast('6.9'))) { tg.requestWriteAccess(() => resolve()); return; }
      } catch { /* нижче */ }
      resolve();
    });
    const sheet = (title, build) => {
      const body = document.createElement('div');
      body.className = 'order-sheet confirm-sheet';
      const msg = document.createElement('p');
      let close = () => {};
      const finish = (html, ok) => {
        body.replaceChildren(msg);
        msg.innerHTML = html;
        body.append(btnOf(ok && inTelegram ? 'Перейти в чат' : 'Закрити', () => {
          if (ok && inTelegram) { try { tg.disableClosingConfirmation && tg.disableClosingConfirmation(); tg.close(); } catch { /* немає */ } }
          close();
        }, true));
      };
      const lock = () => body.querySelectorAll('button, input, textarea').forEach((x) => { x.disabled = true; });
      body.append(msg);
      build({ body, msg, finish, lock });
      close = openSheet(title, body);
    };
    const failMsg = `Не вдалося надіслати. Напишіть, будь ласка, менеджеру @${MANAGER_TELEGRAM}.`;

    $('confirm').addEventListener('click', () => sheet('Підтвердження проєкту', ({ body, msg, finish, lock }) => {
      msg.innerHTML = `Перегляньте, будь ласка, ще раз: <b>розміри, матеріали й кольори, фурнітуру, наповнення${openKp ? ', ціну в КП' : ''}</b>. За цим проєктом ми виготовимо меблі.`;
      const label = document.createElement('label');
      label.className = 'confirm-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      label.append(box, document.createTextNode(` Я переглянув(-ла) проєкт${openKp ? ' і КП' : ''}, з усім згоден(-на)`));
      const go = btnOf('Підтверджую', async () => {
        lock();
        await writeOk();
        const res = await notify('confirm', name, $('title').textContent, tg);
        if (res && res.confirm) showConfirm(res.confirm);
        if (res && res.ok) finish('✅ <b>Дякуємо! Проєкт підтверджено.</b><br><br>Менеджер зв\'яжеться з вами щодо договору та передоплати — після неї запускаємо виробництво.', true);
        else finish(failMsg, false);
      }, true);
      go.disabled = true;
      box.addEventListener('change', () => { go.disabled = !box.checked; });
      body.append(label, go);
    }));

    // «Є корективи»: одна кнопка — менеджер зв'яжеться (чат/телефон); коментар не обов'язковий
    $('remark').addEventListener('click', () => sheet('Є корективи', ({ body, msg, finish, lock }) => {
      msg.textContent = 'Менеджер зв\'яжеться з вами, і ми обговоримо зміни в чаті чи телефоном. Після правок надішлемо оновлений проєкт.';
      const t = document.createElement('textarea');
      t.className = 'reason-text';
      t.rows = 2;
      t.maxLength = 500;
      t.placeholder = 'Коротко, що змінити (не обов\'язково)';
      const send = btnOf('Повідомити менеджера', async () => {
        lock();
        await writeOk();
        const res = await notify('remark', name, $('title').textContent, tg, t.value.trim());
        if (res && res.confirm) showConfirm(res.confirm);
        if (res && res.ok) finish('✏️ <b>Передали менеджеру.</b><br><br>Він зв\'яжеться з вами найближчим часом. Оновлений проєкт відкриється за цим самим посиланням.', true);
        else finish(failMsg, false);
      }, true);
      body.append(t, send);
    }));
    openRes.then((r) => { if (r) showConfirm(r.confirm); });
  }

  // ---- Меню в шапці ----
  const menuBtn = $('menu');
  menuBtn.hidden = false;
  // «Виробництво» — лише коли є присадка (менеджер); меню збирається при кожному відкритті
  const menuItems = () => [
    { label: 'В центр', icon: '⌖', onClick: () => viewer.resetView() },
    isGlbModel && {
      label: 'Модулі',
      icon: '☰',
      // Лише модулі (блоки): тап — увімкнути вибір блоком, виділити модуль і наблизити
      onClick: () => showModulesList(model.parts, (g) => {
        const part = g.parts.find((p) => p.board) || g.parts[0];
        if (!part) return;
        if (!isVisiblePart(part)) model.showAll();
        blockMode = true;
        layerMode = false;
        selectPart(part);
        viewer.focusBox(model.boxOf(g.parts));
      }),
    },
    drillPanels && { label: 'Виробництво', icon: '🛠', onClick: () => showProduction(drillPanels, { viewer, model }) },
    isGlbModel && { label: 'Розібрати / зібрати', icon: '⤧', onClick: () => doExplode(!explodeOn) },
    {
      label: 'Лінійка (замір)',
      icon: '📏',
      onClick: () => toggleRuler(),
    },
    isGlbModel && { label: 'Показати все', icon: '👁', onClick: () => showAll() },
    { label: 'Інструкція', icon: '?', onClick: () => showHelp() },
  ];
  createMenu(menuBtn, menuItems);
  const isVisiblePart = (part) => part.meshes ? part.meshes.some((r) => r.mesh.visible) : true;

  window.addEventListener('resize', () => viewer.resize());
  // Telegram змінює висоту вікна застосунку (розгортання, клавіатура) своєю подією
  if (inTelegram && tg.onEvent) tg.onEvent('viewportChanged', () => viewer.resize());

  // Один рендер-цикл на всю сторінку
  let last = performance.now();
  let shotFrames = 0;
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    viewer.tick(dt);
    model.update(dt);
    if (drillHoles) drillHoles.update(model.viewMode === 'xray' || focusOn);
    viewer.controls.update();
    viewer.renderer.render(viewer.scene, viewer.camera);
    cube.render();
    if (dims) dims.update(viewer.camera, viewer.controls.target, canvas.clientWidth, canvas.clientHeight);
    else labels.update(viewer.camera, canvas.clientWidth, canvas.clientHeight);
    ruler.update(canvas.clientWidth, canvas.clientHeight);
    // Знімок: кілька кадрів на підвантаження текстур, далі зберігаємо JPEG одразу після рендеру
    if (SHOT && !window.__shot && ++shotFrames > 20) {
      viewer.renderer.render(viewer.scene, viewer.camera);
      window.__shot = canvas.toDataURL('image/jpeg', 0.9);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

main().catch((err) => {
  console.error(err);
  showError('Щось пішло не так під час запуску. Оновіть сторінку.');
});
