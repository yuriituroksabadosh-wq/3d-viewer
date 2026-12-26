// Конструктор шафи (купе / розпашна, окремо стояча / у нішу): клієнт задає розміри, секції, двері й колір, бачить схему
// (наповнення / двері) і орієнтовну ціну. Ціну рахує воркер (/wprice) — сайт собівартості не знає. Як і в кухні:
// номер через бота, 2 безкоштовні прорахунки (окремо від кухні), далі оплата; PDF і заявка менеджеру.
import P from './wardrobe-prices.json';
import KP from './kitchen-prices.json';
import { layoutW, swingDoors, kupeDoors, kupeDoorRange, autofillW, SH_TYPES, DOOR_MAX } from './wardrobe-calc.js';
import { NOTIFY_URL } from './notify.js';
import { show3d, hide3d, fromFront } from './cfg3d.js';
import { pdfFromCanvases } from './pdf-jpeg.js';
import { brandHeader } from './brand-pdf.js';

const $ = (id) => document.getElementById(id);
const tg = window.Telegram?.WebApp;
const inTg = !!tg?.initData;
if (tg) { try { tg.ready(); tg.expand(); } catch { /* поза Telegram */ } }

const KEY = 'm3-wardrobe-1';
const DEFAULT = { v: 1, type: 'kupe', mount: 'free', W: 2400, H: 2600, D: 600, antresol: 450, sidesF: false, frame: 'none', frameW: 70, antSecs: 0, antShelf: false, antOpen: 'push', carcass: 'kronospan', cdecor: '', led: false, profile: 'combi', pcolor: 'silver', closer: 'none', doorsN: 0, fills: [], facade: 'kronospan', hardware: 'mid', drawerKit: 'dsp_ball', decor: 'k0110', view: 'inside' };
let S;
try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { S = null; }
if (!S || S.v !== 1 || !Array.isArray(S.sections)) { S = { ...DEFAULT, wo: 1 }; S.sections = autofillW(S); }
if (!S.wo) { for (const s of S.sections) if (s.w > 0) s.w = Math.min(1500, Math.round(s.w + 18)); S.wo = 1; } // старі збереження — чиста ширина → з боковинами
if (!P.profile[S.profile]) S.profile = DEFAULT.profile; // старі ключі профілів (budget/mid/premium)
if (!P.closer[S.closer]) S.closer = 'none';
if (!P.pcolor[S.pcolor]) S.pcolor = 'silver';
if (!P.drawerKit[S.drawerKit]) S.drawerKit = DEFAULT.drawerKit;
if (!P.carcass[S.carcass]) S.carcass = DEFAULT.carcass;
if (typeof S.antresol !== 'number') S.antresol = S.antresol ? 450 : 0;
for (const k of ['sidesF', 'frame', 'frameW', 'antSecs', 'cdecor']) if (S[k] === undefined) S[k] = DEFAULT[k];
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* без сховища */ } };

const money = (n) => Math.round(n).toLocaleString('uk-UA').replace(/ /g, ' ');
const thousands = (r) => `${money(r.low / 1000)}–${money(r.high / 1000)} тис. грн`;
const clamp = (v, a, b, d) => Math.min(b, Math.max(a, Math.round(+v || d)));

// Рівні профілю для клієнта (перший профіль — той, що ставимо при виборі рівня)
const TIERS = [
  { k: 'eco', name: 'Економ', desc: 'проста рамка', ps: ['luxlite', 'ray'] },
  { k: 'std', name: 'Стандарт', desc: 'найпопулярніший', ps: ['combi', 'compact'] },
  { k: 'prem', name: 'Преміум', desc: 'тонка рамка, мінімалізм', ps: ['slim', 'quadro'] },
];
let profAll = false;

function chips(el, items, get, set) {
  el.innerHTML = '';
  for (const [key, label, sub] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'k-chip';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(String(get()) === String(key)));
    b.textContent = label;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; b.append(s); }
    b.onclick = () => { set(key); render(); };
    el.append(b);
  }
}

// ---------- Декори: ДСП корпусу й дверей (купе) або фасадів (розпашна) ----------
const decorList = () => (S.type === 'kupe' ? KP.decors.kronospan : KP.decors[S.facade] || KP.decors.kronospan);
const decor = () => decorList().find((d) => d.k === S.decor) || decorList()[0];
// Корпус (всередині) — окремий колір ДСП, зазвичай простіший за фасади
const carcKronospan = [...KP.decors.carcass, ...KP.decors.kronospan].filter((d, i, a) => a.findIndex((x) => x.k === d.k) === i);
// Матеріал корпусу: Kronospan / Egger / як фасади (розпашна) — від нього список кольорів
const carcMode = () => (S.carcass === 'facade' && S.type === 'kupe' ? 'kronospan' : S.carcass);
const carcList = () => (carcMode() === 'egger' ? KP.decors.egger : carcMode() === 'facade' ? decorList() : carcKronospan);
const carcDecor = () => (carcMode() === 'facade' ? decor() : carcList().find((d) => d.k === S.cdecor) || carcList()[0]);
const dark = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) < 110; };
const TEX = {};
function tex(d) {
  if (!d?.img) return null;
  if (TEX[d.k] === undefined) {
    TEX[d.k] = null;
    fetch(d.img).then((r) => r.blob()).then((b) => new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(b); }))
      .then((u) => { TEX[d.k] = u; render(); }).catch(() => {});
  }
  return TEX[d.k];
}
let svgSeq = 0;
function swatches(el, list, get, set) {
  el.innerHTML = '';
  for (const d of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'k-sw';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(get() === d.k));
    b.setAttribute('aria-label', d.name);
    b.title = d.name;
    b.style.backgroundColor = d.c;
    if (d.img) b.style.backgroundImage = `url(${d.img})`;
    b.onclick = () => { set(d.k); render(); };
    el.append(b);
  }
}

// ---------- Схема ----------
const STYLE = `<style>
  .floor{stroke:#8d877c;stroke-width:8}.wallN{fill:#ece6dc;stroke:#d8d1c4;stroke-width:4}
  .back{fill:#f7f2ea}.pan{stroke:#6b5a43;stroke-width:4}.plinth{fill:#cdbb9c;stroke:#6b5a43;stroke-width:4}
  .rod{stroke:#9aa0a6;stroke-width:16;stroke-linecap:round}.hang{fill:none;stroke:#b7aa95;stroke-width:5}
  .drw{stroke:#6b5a43;stroke-width:4}.hdl{fill:#2b2b2b}.door{stroke:#6b5a43;stroke-width:5}.prof{fill:#b9bec3;stroke:#7d8287;stroke-width:3}
  .mirror{fill:url(#mir)}.lacobel{fill:#f2efe8}.dim{stroke:#8a7f6c;stroke-width:5}.dt{font:600 90px Manrope,sans-serif;fill:#6b5a43;text-anchor:middle}
  .nb{fill:#a8834c;stroke:#fff;stroke-width:10}.nbt{font:800 110px Manrope,sans-serif;fill:#fff;text-anchor:middle;dominant-baseline:central}
  .ceil{stroke:#b9b2a5;stroke-width:6;stroke-dasharray:30 20}
  .ds{font:700 80px Manrope,sans-serif;fill:#2b2620;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#fff;stroke-width:16px;stroke-linejoin:round}
</style>`;
const MIRROR = '<linearGradient id="mir" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e9eef1"/><stop offset=".45" stop-color="#c9d3d8"/><stop offset=".55" stop-color="#eef3f5"/><stop offset="1" stop-color="#b8c3c9"/></linearGradient>';

/** Вид спереду: view 'inside' — наповнення, 'doors' — двері. Основний корпус + антресоль-модуль, обрамлення, фасадні боковини. */
function draw(svg, view) {
  const c = S;
  const lay = layoutW(c);
  const out = [];
  const Y = (y) => -y;
  const rect = (x, y, w, h, cls, extra = '') => {
    out.push(`<rect x="${x}" y="${Y(y + h)}" width="${Math.max(0, w)}" height="${Math.max(0, h)}" class="${cls}"${extra}/>`);
    if (SINK) SINK.push({ x, y, w, h, cls, dz: Z3, mat: extra.includes(fd) ? 'f' : extra.includes(fc) ? 'c' : (extra.match(/fill:(#[0-9a-fA-F]{3,6})/) || [])[1] });
  };
  const line = (x1, y1, x2, y2, cls) => {
    out.push(`<line x1="${x1}" y1="${Y(y1)}" x2="${x2}" y2="${Y(y2)}" class="${cls}"/>`);
    if (SINK && cls === 'rod') SINK.push({ x: x1, y: y1, w: x2 - x1, h: 0, cls });
  };
  const text = (x, y, t, cls = 'dt', rot = false) => out.push(`<text x="${x}" y="${Y(y)}" class="${cls}"${rot ? ` transform="rotate(-90 ${x} ${Y(y)})"` : ''}>${t}</text>`);
  const id = `w${++svgSeq}`;
  let defs = MIRROR;
  const fillOf = (d, n) => {
    const u = tex(d);
    if (!u) return d.c;
    defs += `<pattern id="${id}${n}" patternUnits="userSpaceOnUse" width="420" height="420"><rect width="420" height="420" fill="${d.c}"/><image href="${u}" width="420" height="420" preserveAspectRatio="none"/></pattern>`;
    return `url(#${id}${n})`;
  };
  const fc = fillOf(carcDecor(), 'c'), fd = fillOf(decor(), 'd');
  const { W, H } = c;
  const { T, PLINTH, bx0, BW, ix0, Wi, y0, y1, mainTop, topY, antH } = lay;
  svg.setAttribute('viewBox', `-260 ${-(H + 160)} ${W + 620} ${H + 460}`);
  // Ніша: стіни з боків і стеля
  if (c.mount === 'niche') { rect(-160, 0, 160, H + 60, 'wallN'); rect(W, 0, 160, H + 60, 'wallN'); line(-200, H, W + 200, H, 'ceil'); }
  line(-220, 0, W + 220, 0, 'floor');
  // Розмір фасаду в центрі дверей; на вузьких — вертикально
  const size = (x, y, w, h) => text(x + w / 2, y + h / 2, `${Math.round(w)}×${Math.round(h)}`, 'ds', w < 520);
  const pan = (x, y, w, h, f = fc, cls = 'pan') => rect(x, y, w, h, cls, ` style="fill:${f}"`);
  const strip = (x, y, w, h, f = fc) => pan(x, y, w, h, f, 'pan strip'); // планка: видно спереду, у глибину — ДСП 18
  // Корпуси: боковини, цоколь, дах, дно (основний і антресоль)
  const boxes = () => {
    if (lay.sides) { pan(bx0, 0, T, mainTop); pan(bx0 + BW - T, 0, T, mainTop); }
    rect(ix0, 0, Wi, PLINTH, 'plinth', ` style="fill:${fc}"`);
    pan(ix0, PLINTH, Wi, T);
    pan(ix0, y1, Wi, T);
    if (antH) {
      if (lay.sides) { pan(bx0, mainTop, T, antH); pan(bx0 + BW - T, mainTop, T, antH); }
      pan(ix0, mainTop, Wi, T);
      pan(ix0, topY - T, Wi, T);
    }
    // стики модулів (модуль до 1500): дві боковини поруч, на всю висоту основного й антресолі
    for (const x of lay.jointX) { pan(x, 0, T, mainTop); pan(x + T, 0, T, mainTop); if (antH) { pan(x, mainTop, T, antH); pan(x + T, mainTop, T, antH); } }
  };
  // Обрамлення (зліва, справа, зверху) і фасадні боковини — видно спереду в обох видах
  const trims = () => {
    if (lay.sf) { pan(lay.fw, 0, lay.sf, topY, fd); pan(W - lay.fw - lay.sf, 0, lay.sf, topY, fd); }
    // 18 мм — панелі на всю глибину; планка від 70 — смуга ДСП 18 спереду
    const fr = c.frame === 'f70' ? strip : pan;
    if (lay.fw) { fr(0, 0, lay.fw, H, fd); fr(W - lay.fw, 0, lay.fw, H, fd); fr(lay.fw, H - lay.fw, W - 2 * lay.fw, lay.fw, fd); }
  };
  // Відкриті секції (без фасаду) — на виді «Двері» видно полиці
  const openSecs = () => {
    for (const s of lay.sections) if (s.open) {
      rect(s.x, y0, s.w, lay.Hi, 'back');
      for (const y of s.shelves) { pan(s.x, y, s.w, T); if (s.stiff) strip(s.x, y - 70, s.w, 70); } // широка — планка 70 спереду
    }
    if (antH) for (const s of lay.antSections) if (s.open) rect(s.x, mainTop + T, s.w, antH - 2 * T, 'back');
  };
  if (view === 'inside') {
    rect(ix0, y0, Wi, lay.Hi, 'back');
    if (antH) rect(ix0, mainTop + T, Wi, antH - 2 * T, 'back');
    boxes();
    for (const x of lay.parts) pan(x, y0, T, y1 - y0);
    for (const a of lay.antSections) if (a.shelf) for (const u of a.subs) pan(u.x, a.shelf, u.w, T); // полиця між стійками
    for (const x of lay.aparts) pan(x, mainTop + T, T, antH - 2 * T); // стійки — від дна до даху
    for (const s of lay.sections) {
      for (const u of s.subs) { // частини між стійками
        for (const y of s.shelves) { pan(u.x, y, u.w, T); if (s.stiff) strip(u.x, y - 70, u.w, 70); } // широка — планка 70 спереду
        for (const y of s.rods) {
          line(u.x + 20, y, u.x + u.w - 20, y, 'rod');
          const k = Math.max(2, Math.floor(u.w / 110));
          for (let j = 0; j < k; j++) {
            const hx = u.x + 50 + ((u.w - 100) * j) / Math.max(1, k - 1);
            out.push(`<path d="M${hx},${Y(y)} v40 l-45,45 h90 z" class="hang"/>`);
          }
        }
        for (const d of s.drawers) { rect(u.x + 2, d.y + 2, u.w - 4, d.h - 4, 'drw', ` style="fill:${fc}"`); rect(u.x + u.w / 2 - 60, d.y + d.h - 40, 120, 12, 'hdl'); }
      }
      for (const st of s.stands) pan(st, y0, T, y1 - y0); // стійка
      const cy = y1 - 120;
      out.push(`<circle cx="${s.x + s.w / 2}" cy="${Y(cy)}" r="75" class="nb"/><text x="${s.x + s.w / 2}" y="${Y(cy)}" class="nbt">${s.i + 1}</text>`);
    }
    if (antH) text(ix0 + Wi / 2, mainTop + antH / 2 - 30, `антресоль ${antH}`);
    trims();
  } else if (lay.kupe) {
    boxes();
    openSecs();
    trims();
    const kd = kupeDoors(c, lay);
    // Колір профілю: срібло / чорний / білий
    const pcs = { silver: 'fill:#b9bec3;stroke:#7d8287', black: 'fill:#2f3033;stroke:#111', white: 'fill:#f6f5f2;stroke:#a19c93' }[c.pcolor] || '';
    const prof = (x, y, w, h) => rect(x, y, w, h, 'prof', pcs ? ` style="${pcs}"` : '');
    const door = (x, y, h, f) => {
      const inner = (fx, fy, fw, fh, kind) => {
        if (kind === 'mirror') rect(fx, fy, fw, fh, 'door mirror');
        else if (kind === 'lacobel') rect(fx, fy, fw, fh, 'door lacobel');
        else rect(fx, fy, fw, fh, 'door', ` style="fill:${fd}"`);
      };
      if (f === 'combo') { const hh = (h - 60) / 3; inner(x + 25, y + 30, kd.w - 50, hh, 'dsp'); inner(x + 25, y + 30 + hh, kd.w - 50, hh, 'mirror'); inner(x + 25, y + 30 + 2 * hh, kd.w - 50, hh, 'dsp'); }
      else inner(x + 25, y + 30, kd.w - 50, h - 60, f);
      prof(x, y, 25, h); prof(x + kd.w - 25, y, 25, h);
      prof(x, y, kd.w, 30); prof(x, y + h - 30, kd.w, 30);
    };
    for (let i = 0; i < kd.n; i++) {
      const x = kd.x0 + i * (kd.w - 30);
      const f = S.fills[i] || 'dsp';
      Z3 = (i % 2) * 26; // дві рейки купе
      door(x, kd.y, kd.h, f);
      size(x, kd.y, kd.w, kd.h);
    }
  } else {
    boxes();
    openSecs();
    trims();
    for (const d of swingDoors(c, lay)) {
      rect(d.x, d.y, d.w, d.h, 'door', ` style="fill:${fd}"`);
      const hx = d.right ? d.x + 50 : d.x + d.w - 62;
      // Ручка-релінг SA.1000 (1000 мм) — від низу фасада вгору (верх ≈ 1100 від підлоги); антресоль — push-to-open, без ручок
      if (!d.top) rect(hx, d.y, 12, Math.min(1000, d.h), 'hdl');
      size(d.x, d.y, d.w, d.h);
    }
  }
  // Розміри: секції (знизу), ширина, висота праворуч, глибина
  const dimH = (a, b, y, t) => { line(a, y, b, y, 'dim'); line(a, y - 25, a, y + 25, 'dim'); line(b, y - 25, b, y + 25, 'dim'); text((a + b) / 2, y + 22, t); };
  // ширини модулів (зовнішні, з боковинами); один модуль — лише загальна ширина
  if (lay.modules > 1) for (const m of lay.modW) dimH(m.x0, m.x1, -110, Math.round(m.x1 - m.x0));
  dimH(0, W, -230, W);
  line(W + 120, 0, W + 120, H, 'dim');
  text(W + 200, H / 2, `${H}`, 'dt', true);
  text(W / 2, H + 60, `глибина ${c.D}`);
  out.unshift(`<defs>${defs}</defs>`);
  svg.innerHTML = STYLE + out.join('');
  return lay;
}


// ---------- 3D ----------
// Під час 3D-зйомки draw() складає свої прямокутники сюди (Z3 — зсув дверей купе по рейках)
let SINK = null, Z3 = 0;
function capture(view) {
  SINK = [];
  try { draw(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), view); return SINK; } finally { SINK = null; Z3 = 0; }
}

function scheme() {
  const v3 = S.view === '3d';
  const lay = draw($('scheme'), v3 ? 'inside' : S.view);
  if (v3) show3d($('scheme'), fromFront(capture('inside'), capture('doors'), S.D), { c: carcDecor(), f: decor() }, { x: S.W, y: S.H, z: S.D + 50 });
  else hide3d();
  const fit = $('fit');
  const sn = lay.sections.length;
  const narrow = lay.sections.filter((s) => s.w < 300);
  fit.className = 'k-fit' + (lay.over > 0 || lay.gap > 0 || narrow.length || lay.tooLong || lay.tooTall ? ' bad' : ' good');
  fit.textContent = lay.over > 0
    ? `Не влазить: секції ширші за шафу на ${lay.over} мм — зменште ширину`
    : lay.gap > 0
      ? `Секції вужчі за шафу на ${lay.gap} мм — додайте ширину або очистіть поле (авто)`
    : lay.tooLong
      ? 'Модуль шафи — до 1500 мм: секція ширша — додайте ще одну секцію'
    : lay.tooTall
      ? `Боковина ${lay.mainTop} мм — довша за лист (2770): додайте антресоль`
    : narrow.length
      ? `Секція ${narrow[0].i + 1} вузька (${Math.round(narrow[0].w)} мм) — приберіть секцію або зменште інші`
      : `${P.types[S.type].name} ${S.W}×${S.H}×${S.D} · ${sn} ${sn === 1 ? 'секція' : sn < 5 ? 'секції' : 'секцій'}${S.type === 'kupe' ? ` · ${kupeDoors(S).n} двері` : ''}${lay.modules > 1 ? ` · ${lay.modules} ${lay.modules < 5 ? 'модулі' : 'модулів'}` : ''}`;
}

// ---------- Секції ----------
function rows() {
  const wide = layoutW(S).sections.filter((x) => x.stiff && x.shelves.length);
  $('sec-warn').hidden = !wide.length;
  $('sec-warn').textContent = wide.length ? `⚠️ ${wide.length === 1 ? 'Секція' : 'Секції'} ${wide.map((x) => `${x.i + 1} (${Math.round(x.w)} мм)`).join(', ')} ${wide.length === 1 ? 'ширша' : 'ширші'} за 1000 мм — полиці прогинатимуться. Під кожну полицю спереду ставимо планку жорсткості 70 мм (уже в ціні). Або додайте ще одну секцію.` : '';
  const box = $('rows');
  box.innerHTML = '';
  const lay = layoutW(S);
  S.sections.forEach((s, i) => {
    const r = document.createElement('div');
    r.className = 'k-row';
    const idx = document.createElement('span');
    idx.className = 'k-idx';
    idx.textContent = String(i + 1);
    const type = document.createElement('select');
    type.setAttribute('aria-label', `Секція ${i + 1}: наповнення`);
    for (const [k, d] of Object.entries(P.sections)) type.add(new Option(d.name, k, false, k === s.type));
    type.onchange = () => { s.type = type.value; s.sh = null; render(); };
    const w = document.createElement('input');
    w.type = 'number';
    w.inputMode = 'numeric';
    w.min = '250';
    w.max = '1500';
    w.step = '10';
    // Ширина секції для клієнта — з боковинами: своя боковина (край / стик модулів) — 18, перегородка — навпіл.
    // Тоді секції в сумі = ширина корпусу і збігаються з розмірами модулів на схемі. Усередині зберігаємо чисту ширину.
    const ls = lay.sections[i] || {};
    const edge = lay.sides ? lay.T : 0;
    const add = (i === 0 ? edge : ls.jl ? lay.T : lay.T / 2) + (i === S.sections.length - 1 ? edge : ls.jr ? lay.T : lay.T / 2);
    w.placeholder = `${Math.round((ls.w || 0) + add)}`;
    w.value = s.w > 0 ? Math.round(s.w) : '';
    w.title = 'Ширина секції з боковинами, мм (порожньо — авто)';
    w.setAttribute('aria-label', `Секція ${i + 1}: ширина з боковинами, мм (порожньо — авто)`);
    w.onchange = () => { const v = Math.round(+w.value || 0); s.w = v >= 250 ? Math.min(1500, v) : 0; render(); };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'k-del';
    del.textContent = '×';
    del.setAttribute('aria-label', `Прибрати секцію ${i + 1}`);
    del.disabled = S.sections.length <= 1;
    del.onclick = () => { S.sections.splice(i, 1); render(); };
    r.append(idx, type, w, del);
    const sub = document.createElement('div');
    sub.className = 'k-sub';
    if (SH_TYPES.includes(s.type)) {
      // Кількість полиць: авто або своя (рахуємо всі полиці секції)
      const n = (sh) => layoutW({ ...S, sections: S.sections.map((x, j) => (j === i ? { ...x, sh } : x)) }).sections[i]?.shelves.length || 0;
      const fixed = n(0), auto = n(null), max = n(12) - fixed;
      const sh = document.createElement('select');
      sh.setAttribute('aria-label', `Секція ${i + 1}: кількість полиць`);
      const word = (k) => (k % 10 === 1 && k % 100 !== 11 ? 'полиця' : [2, 3, 4].includes(k % 10) && ![12, 13, 14].includes(k % 100) ? 'полиці' : 'полиць');
      sh.add(new Option(`Полиці: авто (${auto})`, '', false, !Number.isFinite(s.sh)));
      for (let k = 0; k <= max; k++) sh.add(new Option(`${k + fixed} ${word(k + fixed)}`, String(k), false, s.sh === k));
      sh.onchange = () => { s.sh = sh.value === '' ? null : +sh.value; render(); };
      sub.append(sh);
    }
    if (S.type === 'swing' && s.type !== 'open') {
      // Двері секції: авто, одні з петлями зліва/справа, дві
      const dr = document.createElement('select');
      dr.className = 'k-dr';
      dr.setAttribute('aria-label', `Секція ${i + 1}: двері`);
      const n = swingDoors({ ...S, sections: S.sections.map((x, j) => (j === i ? { ...x, dr: '' } : x)) }, lay).filter((d) => d.sec === i && !d.top).length;
      const one = n <= 1; // одні двері — лише якщо секція не ширша за фасад 700
      if (!one && (s.dr === 'L' || s.dr === 'R')) s.dr = '';
      for (const [k, t] of [['', `Двері: авто (${n} двері)`], ...(one ? [['L', '1 двері, петлі зліва'], ['R', '1 двері, петлі справа'], ['2', '2 двері']] : [])]) dr.add(new Option(t, k, false, k === (s.dr || '')));
      if (!one) dr.title = `Фасад не ширший за ${DOOR_MAX} мм`;
      dr.onchange = () => { s.dr = dr.value; render(); };
      sub.append(dr);
    }
    if (sub.children.length) r.append(sub);
    box.append(r);
  });
}

// ---------- Ціна (з воркера) ----------
const BOT_URL = 'https://t.me/m3_prodject_bot';
const Q = { st: null, res: null, key: '', until: 0, busy: false, err: '' };
const say = (t) => (tg?.showAlert && inTg ? tg.showAlert(t) : alert(t));
const ask = (t) => new Promise((ok) => (tg?.showConfirm && inTg ? tg.showConfirm(t, ok) : ok(confirm(t))));
const api = (path, body) => fetch(`${NOTIFY_URL}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ initData: tg.initData, ...body }),
}).then((x) => x.json());
const cfgOf = () => ({
  type: S.type, mount: S.mount, W: S.W, H: S.H, D: S.D, antresol: S.antresol, antSecs: S.antSecs, antShelf: !!S.antShelf, antOpen: S.antOpen === 'lift' ? 'lift' : 'push', carcass: carcMode(), sidesF: S.sidesF, frame: S.frame, frameW: S.frameW, led: S.led, sections: S.sections,
  profile: S.profile, pcolor: S.pcolor, closer: S.closer, doorsN: S.doorsN || 0, fills: S.fills.slice(0, kupeDoors(S).n), facade: S.facade, hardware: S.hardware, drawerKit: S.drawerKit,
});
const active = () => Q.until > Date.now();
const shown = () => active() && Q.res;
const takeStatus = (st) => { if (st && 'left' in st) { Q.st = st; Q.until = st.active ? Date.now() + st.rest : 0; } };
const restText = () => { const m = Math.max(1, Math.round((Q.until - Date.now()) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} год ${m % 60} хв` : `${m} хв`; };
let qTimer = 0;

async function quote(start = false, asked = false) {
  if (start && !asked) {
    const st = Q.st;
    const t = st.left > 0
      ? `Це безкоштовний прорахунок шафи ${st.free - st.left + 1} з ${st.free}. Ціна буде відкрита 1 годину — можна міняти шафу й дивитися, як змінюється ціна. Далі кожен прорахунок — ${st.price} грн. Рахуємо?`
      : 'Використати оплачений прорахунок? Ціна буде відкрита 1 годину.';
    if (!await ask(t)) return;
  }
  const key = JSON.stringify(cfgOf());
  Q.busy = true;
  Q.err = '';
  gate();
  try {
    const r = await api('/wprice', { action: 'price', start, cfg: cfgOf() });
    takeStatus(r);
    if (r.ok) Q.res = r; else { Q.err = r.error; if (r.error !== 'empty') Q.res = null; }
  } catch { Q.err = 'net'; }
  Q.key = key;
  Q.busy = false;
  render();
}
async function loadStatus() {
  try { const r = await api('/wprice', { action: 'status' }); takeStatus(r); Q.err = r.ok ? '' : r.error; } catch { Q.err = 'net'; }
  render();
}
async function pollStatus(done, n, ms) {
  for (let i = 0; i < n; i++) {
    await new Promise((ok) => setTimeout(ok, ms));
    if (document.hidden) continue;
    await loadStatus();
    if (Q.st && done(Q.st)) return;
  }
}
function askPhone() {
  if (!tg.requestContact) { say('Оновіть Telegram — у цій версії немає кнопки «Поділитися номером». Або надішліть свій контакт боту.'); return; }
  tg.requestContact(async (ok, resp) => {
    if (!ok) return;
    Q.phoneAsked = true;
    gate();
    if (resp && typeof resp.response === 'string') {
      try { const r = await api('/wprice', { action: 'contact', contact: resp.response }); takeStatus(r); render(); } catch { /* перевіримо нижче */ }
    }
    if (!Q.st?.phone) pollStatus((st) => !!st.phone, 40, 2500);
  });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && inTg && !Q.busy) loadStatus(); });
async function pay() {
  Q.busy = true;
  gate();
  let r = null;
  try { r = await api('/wprice', { action: 'pay' }); takeStatus(r); } catch { /* мережа */ }
  Q.busy = false;
  render();
  if (!r || !r.ok) { say(r && r.error === 'card' ? 'Оплата тимчасово недоступна — напишіть менеджеру @turok_yura.' : 'Не вдалося надіслати реквізити. Напишіть менеджеру @turok_yura.'); return; }
  if (!active() && !(Q.st && Q.st.credits > 0)) {
    say('Реквізити для оплати надіслали вам у чат з ботом. Після підтвердження менеджером ціна відкриється тут.');
    pollStatus((st) => st.credits > 0 || st.active, 120, 15000);
  }
}

function gate() {
  const b = $('gate'), pr = $('price'), cap = $('price-cap'), lim = $('limit');
  const st = Q.st;
  let label = '', act = null, capT = 'Орієнтовно';
  if (!inTg) { label = 'Ціна — в Telegram-боті'; capT = 'Ціну показуємо в боті М3'; act = () => window.open(BOT_URL, '_blank'); }
  else if (!st) { label = Q.err ? 'Ще раз' : 'Зачекайте…'; capT = Q.err ? 'Немає зв\'язку' : 'Орієнтовно'; act = Q.err ? loadStatus : null; }
  else if (!st.phone && Q.phoneAsked) { label = 'Перевірити номер'; capT = 'Номер надіслано — перевіряємо'; act = loadStatus; }
  else if (!st.phone) { label = '💰 Дізнатися ціну'; capT = 'Безкоштовно — підтвердіть номер'; act = askPhone; }
  else if (active()) { label = Q.res ? '' : '💰 Дізнатися ціну'; act = () => quote(); }
  else if (st.left > 0) { label = '💰 Дізнатися ціну'; capT = `Безкоштовно · ${st.left} з ${st.free}`; act = () => quote(true); }
  else if (st.credits > 0) { label = '💰 Дізнатися ціну'; capT = 'Оплачено'; act = () => quote(true); }
  else if (st.pending) { label = 'Перевірити оплату'; capT = 'Чекаємо підтвердження'; act = loadStatus; }
  else { label = `Ціна · ${st.price} грн`; capT = 'Безкоштовні використано'; act = pay; }
  if (Q.busy && label) { label = 'Зачекайте…'; act = null; }
  const on = shown();
  pr.hidden = !on && !!label;
  pr.textContent = on ? thousands(Q.res) : '—';
  b.hidden = on || !label;
  b.textContent = label;
  b.disabled = !act;
  b.onclick = act;
  // Поки ціни не видно, а дізнатися можна — головна кнопка «Дізнатися ціну», «Надіслати заявку» — другорядна
  $('send').closest('.k-bar').classList.toggle('ask', inTg && !on && !!act && !!st && (!st.phone || active() || st.left > 0 || st.credits > 0));
  cap.textContent = on ? `Орієнтовно · ще ${restText()}` : capT;
  const free = st ? st.free : 2, cost = st ? st.price : 200;
  const ERR = { calc: 'Не вдалося порахувати цю шафу — напишіть менеджеру @turok_yura.', net: 'Немає зв\x27язку з сервером — спробуйте ще раз.', empty: 'Додайте хоча б одну секцію.', locked: 'Час прорахунку минув — натисніть «Дізнатися ціну».', big: 'Забагато даних — приберіть кілька секцій.', tg: 'Відкрийте конструктор кнопкою в боті.' };
  const errT = inTg && st && Q.err && !/^(pay|phone|contact)$/.test(Q.err) && !shown() ? `⚠️ ${ERR[Q.err] || `Помилка: ${Q.err}`} ` : '';
  lim.textContent = errT + (!inTg
    ? `Ціну рахуємо в Telegram-боті М3: підтвердіть номер, і перші 2 прорахунки шафи — безкоштовно.`
    : st && st.phone && !st.left && !active() && st.credits > 0
      ? 'Оплату підтверджено ✅ Натисніть «Дізнатися ціну» — ціна відкриється на 1 годину.'
    : st && st.phone && !st.left && !active() && st.pending
      ? 'Реквізити надіслано в чат з ботом. Щойно менеджер підтвердить оплату — ціна відкриється тут.'
    : st && st.phone && !st.left && !active()
      ? `Безкоштовні прорахунки шафи (${free}) використано. Наступний — ${cost} грн: натисніть «Ціна · ${cost} грн», реквізити прийдуть у чат з ботом.`
      : `⚠️ ${free} прорахунки шафи безкоштовно, далі — ${cost} грн за прорахунок. Кожен відкриває ціну на 1 годину: за цей час можна міняти шафу скільки завгодно.${st && st.phone && st.left < free ? ` Залишилось безкоштовних: ${st.left}.` : ''}`);
}

function price() {
  if (active() && !Q.busy && JSON.stringify(cfgOf()) !== Q.key) { clearTimeout(qTimer); qTimer = setTimeout(() => quote(), 500); }
  const box = $('lines');
  box.innerHTML = '';
  if (shown()) {
    for (const l of Q.res.lines) {
      const d = document.createElement('div');
      d.className = 'k-line';
      d.innerHTML = '<span></span><b></b>';
      d.firstChild.textContent = l.name;
      d.lastChild.textContent = `${money(l.sum)} грн`;
      box.append(d);
    }
    if (Q.res.mount) {
      const d = document.createElement('div');
      d.className = 'k-line k-line-mount';
      d.innerHTML = '<span>Монтаж — орієнтовно, не входить у ціну</span><b></b>';
      d.lastChild.textContent = `≈ ${money(Q.res.mount)} грн`;
      box.append(d);
    }
  } else {
    const p = document.createElement('p');
    p.className = 'k-empty';
    p.textContent = 'Розбивку ціни покажемо після прорахунку.';
    box.append(p);
  }
  $('pdf').hidden = !shown();
  gate();
}
const chipSub = (key, k) => (shown() && Q.res.chips?.[key]?.[k] ? thousands(Q.res.chips[key][k]) : '');
setInterval(() => { if (Q.until && !active() && Q.res) { Q.res = null; Q.until = 0; loadStatus(); } else if (shown()) gate(); }, 30000);

// ---------- PDF ----------
async function svgImage(view) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  draw(svg, view);
  const vb = (svg.getAttribute('viewBox') || '0 0 100 100').split(/\s+/).map(Number);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', vb[2] / 2);
  svg.setAttribute('height', vb[3] / 2);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  const img = new Image();
  try { await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; }); } finally { URL.revokeObjectURL(url); }
  return { img, ratio: vb[3] / vb[2] };
}
async function pdfPage() {
  const W = 1240, H = 1754, M = 70;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  const font = (w, s) => `${w} ${s}px Manrope, Arial, sans-serif`;
  const text = (t, px, py, w = 400, s = 24, col = '#2b2620', align = 'left') => { x.font = font(w, s); x.fillStyle = col; x.textAlign = align; x.fillText(t, px, py); };
  const wrap = (t, px, py, maxW, s = 22, col = '#4a4237', lh = 1.4, wt = 400) => {
    x.font = font(wt, s); x.fillStyle = col; x.textAlign = 'left';
    let ln = '';
    for (const wd of String(t).split(' ')) {
      const test = ln ? `${ln} ${wd}` : wd;
      if (x.measureText(test).width > maxW && ln) { x.fillText(ln, px, py); py += s * lh; ln = wd; } else ln = test;
    }
    if (ln) { x.fillText(ln, px, py); py += s * lh; }
    return py;
  };
  let y = await brandHeader(x, W, M, 'Прорахунок шафи', [new Date().toLocaleDateString('uk-UA'), Q.st?.phone]);
  // Наповнення і двері поруч
  const colW = (W - 2 * M - 30) / 2, maxH = 700;
  let hMax = 0;
  for (const [k, view] of ['inside', 'doors'].entries()) {
    const { img, ratio } = await svgImage(view);
    let w = colW, h = w * ratio;
    if (h > maxH) { h = maxH; w = h / ratio; }
    x.drawImage(img, M + k * (colW + 30) + (colW - w) / 2, y, w, h);
    hMax = Math.max(hMax, h);
  }
  y += hMax + 24;
  x.fillStyle = '#f3ece0'; x.fillRect(M, y, W - 2 * M, 84);
  text('Орієнтовно', M + 24, y + 52, 600, 26, '#6b5a43');
  const res = shown() ? Q.res : null;
  text(res ? thousands(res) : 'порахує менеджер', W - M - 24, y + 56, 800, res ? 40 : 30, '#2b2620', 'right');
  y += 120;
  for (const l of res ? res.lines : []) {
    text(l.name, M, y, 400, 24);
    text(`${money(l.sum)} грн`, W - M, y, 700, 24, '#2b2620', 'right');
    y += 38;
  }
  if (res?.mount) { text('Монтаж — орієнтовно, не входить у ціну', M, y, 400, 22, '#6b5a43'); text(`≈ ${money(res.mount)} грн`, W - M, y, 600, 22, '#6b5a43', 'right'); y += 38; }
  y += 14;
  for (const t of summaryLines()) { if (y > H - 190) break; y = wrap(t, M, y, W - 2 * M, 19); }
  wrap('Ціна орієнтовна: матеріали й виготовлення. Монтаж — орієнтовно окремим рядком; доставка не входить. Точну вартість менеджер порахує після заміру.', M, H - 118, W - 2 * M, 20, '#c0392b', 1.4, 600);
  text('Менеджер: t.me/turok_yura · бот: t.me/m3_prodject_bot', M, H - 48, 400, 18, '#8a7f6c');
  return c;
}
$('pdf').onclick = async () => {
  const b = $('pdf');
  b.disabled = true;
  b.textContent = 'Готуємо PDF…';
  try {
    const pdf = await pdfFromCanvases([await pdfPage()], 150);
    const head = new TextEncoder().encode(`${JSON.stringify({ initData: tg.initData })}\n`);
    const r = await fetch(`${NOTIFY_URL}/wpdf`, { method: 'POST', body: new Blob([head, pdf]) }).then((z) => z.json());
    say(r.ok ? 'PDF надіслали вам у чат з ботом 📄' : r.error === 'often' ? 'PDF уже надіслано — спробуйте за хвилину.' : r.error === 'locked' ? 'Час прорахунку минув — зробіть новий.' : 'Не вдалося надіслати PDF.');
  } catch { say('Не вдалося зробити PDF.'); }
  b.disabled = false;
  b.textContent = '📄 Отримати PDF з ціною і схемою';
};

// ---------- Рендер ----------
function render() {
  S.W = clamp(S.W, 800, 4800, 2400);
  S.H = clamp(S.H, 1800, 3000, 2600);
  S.D = clamp(S.D, 350, 800, 600);
  chips($('view'), [['inside', 'Наповнення'], ['doors', 'Двері'], ['3d', '3D']], () => S.view, (k) => { S.view = k; });
  chips($('type'), Object.entries(P.types).map(([k, v]) => [k, v.name]), () => S.type, (k) => {
    if (S.type !== k) { if (k === 'kupe' && S.D < 550) S.D = 600; if (k === 'swing' && S.D === 600) S.D = 580; }
    S.type = k;
  });
  chips($('mount'), Object.entries(P.mounts).map(([k, v]) => [k, v.name]), () => S.mount, (k) => { S.mount = k; });
  $('mount-hint').textContent = S.mount === 'niche'
    ? 'Шафа така сама, як окремо стояча (боковини, задня стінка), просто стоїть між стінами. Розміри — від стіни до стіни й від підлоги до стелі.'
    : S.type === 'kupe' ? 'Глибина купе з дверима: 100 мм забирають рейки, полиці — на решту.' : 'Глибина корпусу без дверей.';
  for (const k of ['W', 'H', 'D']) { const el = $(k); if (document.activeElement !== el) el.value = S[k]; }
  chips($('antresol'), [[0, 'Без'], [350, '350 мм'], [450, '450 мм'], [600, '600 мм']], () => S.antresol, (k) => { S.antresol = +k; });
  $('ant-box').hidden = !S.antresol;
  if (document.activeElement !== $('antH')) $('antH').value = S.antresol || 450;
  $('antSecs-cap').textContent = S.type === 'kupe' ? 'Секцій в антресолі' : 'Фасадів в антресолі';
  $('ant-push').hidden = S.type === 'kupe';
  chips($('antSecs'), [[0, 'Як унизу'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']], () => S.antSecs, (k) => { S.antSecs = +k; });
  $('antShelf').checked = !!S.antShelf;
  chips($('antOpen'), [['push', 'Натиском (push-to-open)'], ['lift', 'Підйомники вгору']], () => (S.antOpen === 'lift' ? 'lift' : 'push'), (k) => { S.antOpen = k; });
  chips($('frame'), [['none', 'Без'], ['f18', '18 мм по периметру'], ['f70', 'Планка від 70 мм']], () => S.frame, (k) => { S.frame = k; });
  $('frameW-wrap').hidden = S.frame !== 'f70';
  if (document.activeElement !== $('frameW')) $('frameW').value = S.frameW;
  $('sidesF').checked = !!S.sidesF;
  $('led').checked = !!S.led;
  // Ящики — лише якщо є секція з шухлядами
  const hasDr = S.sections.some((s) => s.type === 'drawers');
  $('drawer-box').hidden = !hasDr;
  if (hasDr) chips($('drawerKit'), Object.entries(P.drawerKit).map(([k, v]) => [k, v.name, chipSub('drawerKit', k)]), () => S.drawerKit, (k) => { S.drawerKit = k; });
  rows();
  // Двері
  const kupe = S.type === 'kupe';
  $('doors-title').textContent = kupe ? 'Двері-купе' : 'Двері';
  $('kupe-box').hidden = !kupe;
  $('swing-box').hidden = kupe;
  if (kupe) {
    // Профіль: 3 зрозумілі рівні; повний список Віяра — під «Усі профілі» (відкритий сам, якщо обрано профіль поза рівнями)
    const tier = TIERS.find((t) => t.ps.includes(S.profile));
    chips($('tier'), TIERS.map((t) => [t.k, t.name, [t.desc, chipSub('profile', t.ps[0])].filter(Boolean).join(' · ')]), () => tier?.k, (k) => { S.profile = TIERS.find((t) => t.k === k).ps[0]; });
    const all = profAll || !tier;
    $('prof-all').textContent = all ? 'Сховати список профілів ▴' : 'Усі профілі ▾';
    $('prof-all').hidden = !tier;
    $('profile').hidden = !all;
    if (all) chips($('profile'), Object.entries(P.profile).map(([k, v]) => [k, v.name, chipSub('profile', k)]), () => S.profile, (k) => { S.profile = k; });
    chips($('pcolor'), Object.entries(P.pcolor).map(([k, v]) => [k, v.name, chipSub('pcolor', k)]), () => S.pcolor, (k) => { S.pcolor = k; });
    chips($('closer'), Object.entries(P.closer).map(([k, v]) => [k, v.name, chipSub('closer', k)]), () => S.closer, (k) => { S.closer = k; });
    const lay = layoutW(S), spW = lay.doorSpan?.w || 0, dr = kupeDoorRange(spW), wOf = (k) => Math.round((spW + 30 * (k - 1)) / k);
    $('doors-n').hidden = !spW;
    chips($('doors-n'), [[0, `Авто · ${kupeDoors({ ...S, doorsN: 0 }, lay).n}`], ...dr.ns.map((k) => [k, `${k} двері`, `по ${wOf(k)} мм`])], () => (dr.ns.includes(S.doorsN) ? S.doorsN : 0), (k) => { S.doorsN = k; });
    const n = kupeDoors(S, lay).n;
    while (S.fills.length < n) S.fills.push(S.fills.length % 2 ? 'mirror' : 'dsp');
    const box = $('fills');
    box.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const row = document.createElement('div');
      row.className = 'k-fill';
      const l = document.createElement('span');
      l.textContent = `Двері ${i + 1}`;
      const ch = document.createElement('div');
      ch.className = 'k-chips';
      chips(ch, Object.entries(P.fill).map(([k, v]) => [k, v.name]), () => S.fills[i], (k) => { S.fills[i] = k; });
      row.append(l, ch);
      box.append(row);
    }
  } else {
    chips($('facade'), Object.entries(P.facade).map(([k, v]) => [k, v.name, chipSub('facade', k)]), () => S.facade, (k) => { S.facade = k; });
    chips($('hardware'), Object.entries(P.hardware).map(([k, v]) => [k, v.name, chipSub('hardware', k)]), () => S.hardware, (k) => { S.hardware = k; });
  }
  if (!decorList().some((d) => d.k === S.decor)) S.decor = decorList()[0].k;
  $('decor-cap').textContent = kupe ? 'Колір ДСП на дверях і обрамлення' : 'Колір фасадів';
  chips($('carcass'), Object.entries(P.carcass).filter(([k]) => k !== 'facade' || !kupe).map(([k, v]) => [k, v.name, chipSub('carcass', k)]), () => carcMode(), (k) => { S.carcass = k; S.cdecor = ''; });
  $('cdecor').hidden = carcMode() === 'facade';
  if (carcMode() !== 'facade' && !carcList().some((d) => d.k === S.cdecor)) S.cdecor = carcList()[0].k;
  swatches($('cdecor'), carcList(), () => carcDecor().k, (k) => { S.cdecor = k; });
  $('cdecor-name').textContent = `· ${carcDecor().name}`;
  swatches($('decor'), decorList(), () => S.decor, (k) => { S.decor = k; });
  $('decor-name').textContent = `· ${decor().name}`;
  $('decor-note').hidden = kupe || !/^mdf_paint/.test(S.facade);
  scheme();
  price();
  save();
}

for (const k of ['W', 'H', 'D']) $(k).onchange = () => { S[k] = +$(k).value; if (k === 'W') for (const s of S.sections) s.w = s.w > 0 ? s.w : 0; render(); };
$('antH').onchange = () => { S.antresol = clamp($('antH').value, 300, 800, 450); render(); };
$('sidesF').onchange = () => { S.sidesF = $('sidesF').checked; render(); };
$('frameW').onchange = () => { S.frameW = clamp($('frameW').value, 70, 300, 70); render(); };
// Живий перегляд: схема й ціна оновлюються вже під час набору (коли число в допустимих межах); «Готово» — застосувати й сховати клавіатуру
for (const k of ['W', 'H', 'D', 'antH', 'frameW']) $(k).addEventListener('input', () => {
  const el = $(k), v = +el.value;
  if (!el.value || v < +el.min || v > +el.max) return;
  if (k === 'antH') S.antresol = v; else S[k] = v;
  render();
});
$('led').onchange = () => { S.led = $('led').checked; render(); };
$('antShelf').onchange = () => { S.antShelf = $('antShelf').checked; render(); };
$('prof-all').onclick = () => { profAll = !profAll; render(); };
$('auto').onclick = () => {
  if (S.sections.length && !confirm('Замінити секції автоматичним набором під ширину?')) return;
  S.sections = autofillW(S);
  render();
};
$('add').onclick = () => { if (S.sections.length >= 8) return; S.sections.push({ type: 'shelves', w: 0 }); render(); };

// ---------- Заявка ----------
const sheet = $('sheet');
const form = $('form');
const msg = $('form-msg');
const photos = [];
async function shrink(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return null;
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k);
  cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close?.();
  return cv.toDataURL('image/jpeg', 0.82);
}
function photoList() {
  const box = $('photo-list');
  box.innerHTML = '';
  photos.forEach((src, i) => {
    const d = document.createElement('div');
    d.className = 'k-photo';
    const img = document.createElement('img');
    img.src = src;
    img.alt = `Фото ${i + 1}`;
    const xb = document.createElement('button');
    xb.type = 'button';
    xb.textContent = '×';
    xb.setAttribute('aria-label', `Прибрати фото ${i + 1}`);
    xb.onclick = () => { photos.splice(i, 1); photoList(); };
    d.append(img, xb);
    box.append(d);
  });
}
$('photos').onchange = async (e) => {
  const files = [...e.target.files].filter((fl) => fl.type.startsWith('image/'));
  e.target.value = '';
  for (const fl of files) {
    if (photos.length >= 3) break;
    const src = await shrink(fl);
    if (src) photos.push(src);
  }
  photoList();
};
if (inTg) {
  const u = tg.initDataUnsafe?.user;
  if (u) form.name.value = [u.first_name, u.last_name].filter(Boolean).join(' ');
  $('phone-wrap').firstChild.textContent = 'Телефон (необов\'язково — менеджер напише в Telegram)';
}
$('send').onclick = async () => {
  // Люди тиснуть «Надіслати заявку», щоб спитати ціну, — спершу пропонуємо подивитися її самим (безкоштовно)
  const st = Q.st;
  if (inTg && st && !shown() && !Q.busy) {
    if (!st.phone) { if (await ask('Ціну шафи можна побачити одразу тут — безкоштовно. Для цього підтвердіть номер телефону. Показати ціну?')) { askPhone(); return; } }
    else if (active()) { quote(); return; }
    else if (st.left > 0 || st.credits > 0) {
      if (await ask(`Ціну цієї шафи можна побачити одразу — ${st.left > 0 ? `безкоштовно (${st.free - st.left + 1} з ${st.free})` : 'прорахунок уже оплачено'}. Ціна буде відкрита 1 годину, можна міняти шафу. Показати ціну зараз?`)) { quote(true, true); return; }
    }
  }
  $('sheet-sum').textContent = shown() ? `Орієнтовно ${thousands(Q.res)}` : 'Менеджер порахує ціну й зв\'яжеться з вами.';
  if (/\d/.test(Q.st?.phone || '') && !form.phone.value) form.phone.value = Q.st.phone;
  msg.textContent = '';
  msg.className = 'k-msg';
  sheet.hidden = false;
  form.name.focus();
};
$('sheet-close').onclick = () => { sheet.hidden = true; };
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet.hidden = true; });

function summaryLines() {
  const lay = layoutW(S);
  const kupe = S.type === 'kupe';
  return [
    `${P.types[S.type].name}, ${P.mounts[S.mount].name.toLowerCase()}: ${S.W}×${S.H}×${S.D} мм${S.antresol ? `, антресоль ${S.antresol} мм${S.antSecs ? ` (${S.antSecs} ${S.type === 'kupe' ? 'секц.' : 'фас.'})` : ''}${S.antShelf ? ', з полицею' : ''}${S.antresol && S.type !== 'kupe' ? (S.antOpen === 'lift' ? ', фасади на підйомниках' : ', фасади push-to-open') : ''}` : ''}`,
    [S.frame === 'f18' ? 'обрамлення 18 мм зліва, справа, зверху' : S.frame === 'f70' ? `обрамлення планкою ${S.frameW} мм зліва, справа, зверху` : '', S.sidesF ? 'фасадні боковини' : ''].filter(Boolean).join(', ').replace(/^./, (ch) => ch.toUpperCase()),
    `Секції: ${lay.sections.map((s) => `${s.i + 1} ${P.sections[s.type]?.name.toLowerCase()} ${Math.round(s.w)}${S.sections[s.i].w > 0 ? '*' : ''}`).join(', ')}`,
    kupe
      ? `Двері-купе: ${kupeDoors(S).n} шт, профіль ${P.profile[S.profile]?.name} ${P.pcolor[S.pcolor]?.name.toLowerCase()}, ${P.closer[S.closer]?.name.toLowerCase()} · ${S.fills.slice(0, kupeDoors(S).n).map((f, i) => `${i + 1} ${P.fill[f]?.name.toLowerCase()}`).join(', ')}`
      : `Двері: ${swingDoors(S).length} шт, ${P.facade[S.facade]?.name} · петлі ${P.hardware[S.hardware]?.name}`,
    `${kupe ? 'ДСП дверей' : 'Фасади'}: ${decor().name} · корпус: ${P.carcass[carcMode()]?.name}, ${carcDecor().name}${S.led ? ' · LED-підсвітка' : ''}${S.sections.some((s) => s.type === 'drawers') ? ` · ящики: ${P.drawerKit[S.drawerKit]?.name}` : ''}`,
    S.sections.some((s) => s.w > 0) ? '* — ширина задана вручну' : '',
  ].filter(Boolean);
}

form.onsubmit = async (e) => {
  e.preventDefault();
  const phone = form.phone.value.trim();
  if (!inTg && phone.replace(/\D/g, '').length < 9) {
    msg.textContent = 'Вкажіть телефон, щоб менеджер міг з вами зв\'язатися.';
    msg.className = 'k-msg err';
    form.phone.focus();
    return;
  }
  const btn = $('form-send');
  btn.disabled = true;
  msg.textContent = 'Надсилаємо…';
  msg.className = 'k-msg';
  let pdf = '';
  try {
    const blob = await pdfFromCanvases([await pdfPage()], 150);
    pdf = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result)); fr.onerror = () => ok(''); fr.readAsDataURL(blob); });
  } catch { pdf = ''; }
  try {
    const res = await fetch(`${NOTIFY_URL}/kitchen`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        product: 'w',
        initData: inTg ? tg.initData : '',
        photos,
        pdf,
        name: form.name.value.trim(),
        phone,
        comment: form.comment.value.trim(),
        total: shown() ? `${money(Q.res.low)} – ${money(Q.res.high)} грн` : '',
        lines: summaryLines(),
      }),
    }).then((z) => z.json());
    if (!res.ok) throw new Error(res.error || 'fail');
    msg.textContent = inTg
      ? 'Готово! Заявку передано менеджеру — він напише вам у Telegram.'
      : 'Готово! Заявку передано менеджеру — він зателефонує найближчим часом.';
    msg.className = 'k-msg ok';
    btn.textContent = 'Надіслано';
  } catch (err) {
    msg.textContent = String(err.message) === 'often'
      ? 'Заявку вже отримали — менеджер напише вам. Наступну можна надіслати за хвилину.'
      : 'Не вдалося надіслати. Перевірте інтернет або напишіть менеджеру @turok_yura.';
    msg.className = 'k-msg err';
    btn.disabled = false;
  }
};

render();
if (inTg) loadStatus().then(() => { if (active()) quote(); });

// Клавіатура телефона: ховаємо після вводу числа; схема не липне зверху, поки вводять
const numInp = (el) => el instanceof HTMLInputElement && el.type === 'number';
document.addEventListener('focusin', (e) => { if (numInp(e.target)) e.target.setAttribute('enterkeyhint', 'done'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && numInp(e.target)) { e.preventDefault(); e.target.blur(); } });
document.addEventListener('change', (e) => { if (numInp(e.target)) e.target.blur(); }, true);
document.addEventListener('touchstart', (e) => {
  const a = document.activeElement;
  if (numInp(a) && !(e.target instanceof Element && e.target.closest('input, select, textarea, label, .k-done'))) a.blur();
}, { passive: true });
const schemeCard = document.querySelector('.k-scheme-card');
const schemeMin = (on) => {
  schemeCard.classList.toggle('min', on);
  $('scheme-min').textContent = on ? 'Показати схему ▼' : 'Згорнути схему ▲';
  $('scheme-min').setAttribute('aria-expanded', String(!on));
};
schemeMin(localStorage.getItem('m3-scheme-min') === '1');
$('scheme-min').onclick = () => {
  const on = !schemeCard.classList.contains('min');
  schemeMin(on);
  localStorage.setItem('m3-scheme-min', on ? '1' : '0');
};
// Поле, яке вводять, — одразу під схемою (а не під клавіатурою чи за схемою)
const showField = () => {
  const el = document.activeElement;
  if (!numInp(el)) return;
  const box = el.closest('label, .k-row') || el;
  const top = schemeCard.getBoundingClientRect().bottom + 10;
  const r = box.getBoundingClientRect();
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (r.top < top || el.getBoundingClientRect().bottom > vh - 10) window.scrollBy({ top: r.top - top, behavior: 'smooth' });
};
let kbT = 0;
document.addEventListener('focusin', (e) => {
  if (!numInp(e.target)) return;
  clearTimeout(kbT);
  schemeCard.classList.add('typing');
  document.body.classList.add('kb');
  setTimeout(showField, 60);
  setTimeout(showField, 400); // після того, як клавіатура виїхала
});
document.addEventListener('focusout', (e) => {
  if (!numInp(e.target)) return;
  // перехід на інше поле — без миготіння
  kbT = setTimeout(() => { if (!numInp(document.activeElement)) { schemeCard.classList.remove('typing'); document.body.classList.remove('kb'); } }, 80);
});
window.visualViewport?.addEventListener('resize', () => setTimeout(showField, 50));
// «Готово» над схемою: pointerdown без фокусу, щоб поле не втрачало значення до blur
$('done').addEventListener('pointerdown', (e) => e.preventDefault());
$('done').onclick = () => { if (numInp(document.activeElement)) document.activeElement.blur(); };

// Тимчасова діагностика (без особистих даних): чи бачить сторінка Telegram — видно в логах воркера за адресою запиту
if (NOTIFY_URL) fetch(`${NOTIFY_URL}/kvisit`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ initData: tg?.initData || '', product: 'w' }), keepalive: true }).catch(() => {});
