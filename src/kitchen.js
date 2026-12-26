// Конструктор кухні: клієнт збирає кухню з модулів, бачить схему (спереду / зверху), орієнтовну ціну
// й надсилає заявку менеджеру в бот. Ціну рахує воркер (/kprice): сайт собівартості не знає. Щоб побачити ціну —
// підтвердити номер через бота; 2 прорахунки безкоштовно, далі — оплата на картку з підтвердженням менеджером.
import P from './kitchen-prices.json';
import { autofill, layout, frontsOf, heights } from './kitchen-calc.js';
import { NOTIFY_URL } from './notify.js';
import { show3d, hide3d } from './cfg3d.js';
import { pdfFromCanvases } from './pdf-jpeg.js';
import { brandHeader } from './brand-pdf.js';

const $ = (id) => document.getElementById(id);
const tg = window.Telegram?.WebApp;
const inTg = !!tg?.initData;
if (tg) { try { tg.ready(); tg.expand(); } catch { /* поза Telegram */ } }

const SHAPES = {
  line: { name: 'Пряма', walls: ['Довжина стіни'] },
  corner: { name: 'Кутова (Г)', walls: ['Задня стіна (навпроти входу)', 'Права стіна'], short: ['Задня', 'Права'] },
  u: { name: 'П-подібна', walls: ['Ліва стіна', 'Центральна стіна (навпроти входу)', 'Права стіна'], short: ['Ліва', 'Центральна', 'Права'] },
};
const ROWS = { lower: 'Нижні', upper: 'Верхні' };
const KEY = 'm3-kitchen-2';
const DEFAULT = {
  v: 2, sync2: true, shape: 'line', walls: [3000, 2000, 2000], fridge: true, roomH: 2700, upperMode: 'auto', upperH: 720, view: 'front',
  carcass: 'kronospan', facade: 'kronospan', handles: 'gola', worktop: 'dsp38', hardware: 'mid', drawers: 'metabox', options: { led: true, drying: true, tray: false },
};

let S;
try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { S = null; }
if (!S || S.v !== 2 || !Array.isArray(S.lower)) S = { ...DEFAULT, ...autofill('line', [DEFAULT.walls[0]], P, { fridge: true }) };
if (!S.upperMode) S.upperMode = S.upperOwn ? 'own' : 'auto';
if (!S.roomH) S.roomH = 2700;
if (!S.drawers) S.drawers = 'metabox';
if (!P.carcass[S.carcass]) S.carcass = 'kronospan';
// Стара версія вимикала підтягування верху за будь-якої правки — вмикаємо знову
if (!S.sync2) { S.upperManual = false; S.sync2 = true; }
if (!S.cornice) S.cornice = S.options?.cornice ? 'c70' : 'none';
if (S.options) delete S.options.cornice;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* без сховища */ } };

const money = (n) => Math.round(n).toLocaleString('uk-UA').replace(/ /g, ' ');
const thousands = (r) => `${money(r.low / 1000)}–${money(r.high / 1000)} тис. грн`;
const lens = () => S.walls.slice(0, SHAPES[S.shape].walls.length).map((w) => Math.max(0, +w || 0));
const defOf = (row, m) => P[row][m.type] || {};
const widthsFor = (row, type) => P[row][type]?.widths || P.widths;
const tag = (row, m, i) => `${i + 1}`;

// ---------- Вибір-«чипи» ----------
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

// ---------- Ряди модулів ----------
/**
 * Нижній ряд змінюється (перестановка, вставка): верхні модулі їдуть разом зі своїми нижніми,
 * бо верх синхронізується з низом за порядком (пенали верху не мають).
 */
function moveLower(fn) {
  const base = () => S.lower.filter((m) => P.lower[m.type] && !P.lower[m.type].tall);
  const pair = new Map(base().map((m, i) => [m, S.upper[i]]));
  const extra = S.upper.slice(base().length);
  fn();
  if (!S.upperManual) S.upper = [...base().map((m) => pair.get(m) || {}), ...extra].filter((u, i, a) => u.type || i < base().length);
  render();
}

/** Перетягування модуля за номер (миша й палець): кутові не тягаються — вони завжди в куті. */
function grip(handle, row, from) {
  handle.classList.add('k-grip');
  handle.title = 'Перетягніть, щоб переставити';
  handle.onpointerdown = (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const rows = [...row.parentElement.children];
    const y0 = e.clientY;
    let to = from;
    row.classList.add('dragging');
    const mark = () => rows.forEach((r, k) => { r.classList.toggle('drop-before', k === to && to < from); r.classList.toggle('drop-after', k === to && to > from); });
    handle.onpointermove = (ev) => {
      row.style.transform = `translateY(${ev.clientY - y0}px)`;
      to = from;
      rows.forEach((r, k) => { const b = r.getBoundingClientRect(); if (k !== from && ev.clientY > b.top && ev.clientY < b.bottom) to = k; });
      mark();
    };
    handle.onpointerup = handle.onpointercancel = () => {
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
      row.style.transform = '';
      row.classList.remove('dragging');
      to = Math.min(to, S.lower.length - 1);
      if (to === from) { mark(); return; }
      moveLower(() => { const [m] = S.lower.splice(from, 1); S.lower.splice(to, 0, m); });
    };
  };
}

/** Тиск на червоне пусте місце: вставити туди модуль з дверима на всю ширину проміжку (до 1200). */
function fillGap(g, lay) {
  const next = lay.lower.find((p) => p.wall === g.wall && Math.abs(p.a - g.b) < 1);
  const last = lay.lower.filter((p) => p.wall === g.wall && p.b <= g.a + 1).pop();
  const at = next ? next.i : last ? last.i + 1 : (lay.lower.find((p) => p.wall > g.wall)?.i ?? S.lower.length);
  const w = Math.round(Math.min(1200, g.b - g.a));
  if (w < 150) return;
  moveLower(() => S.lower.splice(at, 0, { type: 'door', w, own: !widthsFor('lower', 'door').includes(w) }));
}

function rowList(row) {
  const box = $(`row-${row}`);
  box.innerHTML = '';
  const list = S[row];
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'k-empty';
    p.textContent = 'Модулів поки немає';
    box.append(p);
    return;
  }
  list.forEach((m, i) => {
    const r = document.createElement('div');
    r.className = 'k-row' + (defOf(row, m).tall ? ' tall' : '');
    const idx = document.createElement('span');
    idx.className = 'k-idx';
    idx.textContent = tag(row, m, i);
    if (row === 'lower' && m.type !== 'corner') grip(idx, r, i);
    const type = document.createElement('select');
    type.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: тип`);
    for (const [k, d] of Object.entries(P[row])) if (k !== 'corner' || S.shape !== 'line' || m.type === 'corner') type.add(new Option(d.name, k, false, k === m.type));
    type.onchange = () => {
      m.type = type.value;
      if (row === 'upper') m.tm = true;
      if (m.type === 'corner' && !m.f) { m.f = 500; m.n = 1; }
      const ws = widthsFor(row, m.type);
      if (P[row][m.type].fixed || !m.own) {
        if (!ws.includes(m.w)) m.w = ws.reduce((a, b) => (Math.abs(b - m.w) < Math.abs(a - m.w) ? b : a), ws[0]);
        m.own = false;
      }
      render();
    };
    // Ширина: стандартні або «Інший розмір» (поле вводу); посудомийка — лише 450/600
    const ws = widthsFor(row, m.type);
    const fixed = !!defOf(row, m).fixed;
    let wEl;
    if (row === 'lower' && m.type === 'corner' && m.k === 'L') {
      wEl = document.createElement('select');
      wEl.disabled = true;
      wEl.setAttribute('aria-label', `Кутовий модуль ${i + 1}: розмір`);
      wEl.add(new Option(`${m.w}×${m.w}`, m.w));
    } else if (defOf(row, m).facades) {
      wEl = document.createElement('select');
      wEl.setAttribute('aria-label', `Кутовий модуль ${i + 1}: ширина фасаду`);
      for (const v of (m.n === 2 && defOf(row, m).facades2) || defOf(row, m).facades) wEl.add(new Option(`проріз ${v}`, v, false, v === m.f));
      wEl.onchange = () => { m.f = +wEl.value; render(); };
    } else if (!fixed && (m.own || !ws.includes(m.w))) {
      wEl = document.createElement('input');
      wEl.type = 'number';
      wEl.inputMode = 'numeric';
      wEl.className = 'k-w';
      wEl.min = '150';
      wEl.max = '1200';
      wEl.step = '1';
      wEl.value = m.w;
      wEl.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: свій розмір, мм`);
      wEl.onchange = () => {
        const v = Math.round(+wEl.value || 0);
        if (!v) { m.own = false; m.w = 600; } else { m.own = true; m.w = Math.min(1200, Math.max(150, v)); }
        if (row === 'upper') m.manual = true; // сусідів не підганяємо: не влазить — червона мітка над схемою
        render();
      };
    } else {
      wEl = document.createElement('select');
      wEl.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: ширина`);
      for (const v of ws) wEl.add(new Option(`${v} мм`, v, false, v === m.w));
      if (!fixed) wEl.add(new Option('Інший розмір…', 'own'));
      wEl.onchange = () => {
        if (row === 'upper') m.manual = true; // сусідів не підганяємо: не влазить — червона мітка над схемою
        if (wEl.value === 'own') m.own = true; else { m.w = +wEl.value; m.own = false; }
        render();
        if (m.own) box.querySelectorAll('input.k-w')[0]?.focus();
      };
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'k-del';
    del.textContent = '×';
    del.setAttribute('aria-label', `Прибрати модуль ${tag(row, m, i)}`);
    del.onclick = () => { list.splice(i, 1); if (row === 'upper') S.upperManual = true; render(); };
    r.append(idx, type, wEl, del);
    // Кутовий: один фасад (глухий кут) або два (Г-подібний)
    if (m.type === 'corner') {
      const cs = document.createElement('select');
      cs.className = 'k-dr';
      cs.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: фасади кута`);
      const opts = row === 'lower'
        ? [['b1', 'Глухий, одні двері'], ['b2', 'Глухий, двоє дверей'], ['L', 'Г-подібний, складні петлі']]
        : [['1', 'Глухий, один фасад'], ['2', 'Г-подібний, два фасади']];
      const cur = row === 'lower' ? (m.k === 'L' ? 'L' : m.n === 2 ? 'b2' : 'b1') : String(m.n === 2 ? 2 : 1);
      for (const [v, t] of opts) cs.add(new Option(t, v, false, v === cur));
      cs.onchange = () => {
        if (row === 'upper') { m.n = +cs.value; m.nm = true; }
        else if (cs.value === 'L') { m.k = 'L'; delete m.n; delete m.f; }
        else { delete m.k; m.n = cs.value === 'b2' ? 2 : 1; m.f = m.n === 2 ? 800 : 500; }
        render();
      };
      r.append(cs);
    }
    // Модуль з дверима: авто (2 двері ширше 650), одні або двоє — як захоче клієнт
    else if (defOf(row, m).fronts == null && !defOf(row, m).facades) {
      const dr = document.createElement('select');
      dr.className = 'k-dr';
      dr.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: скільки дверей`);
      const auto = m.w > 650 ? 'двоє дверей' : 'одні двері';
      const cur = m.n === 2 ? '2' : m.n === 1 ? `1${m.h || 'L'}` : '';
      for (const [v, t] of [['', `Двері: авто (${auto})`], ['1L', 'Одні двері, петлі зліва'], ['1R', 'Одні двері, петлі справа'], ['2', 'Двоє дверей']]) dr.add(new Option(t, v, false, v === cur));
      dr.onchange = () => {
        delete m.h;
        if (!dr.value) delete m.n;
        else if (dr.value === '2') m.n = 2;
        else { m.n = 1; m.h = dr.value[1]; }
        render();
      };
      r.append(dr);
    }
    box.append(r);
  });
}

// ---------- Декори ----------
const fdecors = () => P.decors[S.facade] || [];
const fdecor = () => fdecors().find((d) => d.k === S.fdecor) || fdecors()[0] || { name: '', c: '#d9c6a6' };
const fdecorU = () => (S.fsplit && fdecors().find((d) => d.k === S.fdecorU)) || fdecor();
// Фото декорів як data URL — щоб текстура була і на схемі, і в PDF (SVG як картинка не тягне зовнішні файли)
const TEX = {};
function tex(d) {
  if (!d.img) return null;
  if (TEX[d.k] === undefined) {
    TEX[d.k] = null;
    fetch(d.img).then((r) => r.blob()).then((b) => new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(b); }))
      .then((u) => { TEX[d.k] = u; render(); }).catch(() => {});
  }
  return TEX[d.k];
}
let svgSeq = 0;
// Корпус: Kronospan (базові білі/сірі + уся палітра) або Egger — від матеріалу список кольорів
const carcList = () => (S.carcass === 'egger' ? P.decors.egger : [...P.decors.carcass, ...P.decors.kronospan].filter((d, i, a) => a.findIndex((x) => x.k === d.k) === i));
const cdecor = () => carcList().find((d) => d.k === S.cdecor) || carcList()[0];
const dark = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) < 110; };
/** Кольори схеми під вибрані декори: фасади, корпус; ручки й підписи світлі на темному. */
const decorStyle = () => {
  const id = `d${++svgSeq}`;
  let defs = '';
  const fill = (d, n, size) => {
    const u = tex(d);
    if (!u) return d.c;
    defs += `<pattern id="${id}${n}" patternUnits="userSpaceOnUse" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="${d.c}"/><image href="${u}" width="${size}" height="${size}" preserveAspectRatio="none"/></pattern>`;
    return `url(#${id}${n})`;
  };
  const L = fdecor(), U = fdecorU(), C = cdecor();
  const fl = fill(L, 'l', 420), fu = U === L ? fl : fill(U, 'u', 420), fc = fill(C, 'c', 420);
  return `<defs>${defs}</defs><style>.front,.pl,.pt{fill:${fl}}.frontU{fill:${fu};stroke:#6b5a43;stroke-width:3}.body,.shelf{fill:${fc}}`
    + `${dark(L.c) ? '.hdl{fill:#d8d4cc}.lbl{fill:#efe9df}' : ''}${dark(U.c) ? '.hdlU{fill:#d8d4cc}' : ''}</style>`;
};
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
  .floor{stroke:#8d877c;stroke-width:8}.wall{fill:#f7f4ef;stroke:#d8d1c4;stroke-width:4;stroke-dasharray:24 16}
  .cz{fill:#ece6dc}.body{fill:#e9dfcf;stroke:#6b5a43;stroke-width:6}.front{fill:#d9c6a6;stroke:#6b5a43;stroke-width:3}
  .split{stroke:#6b5a43;stroke-width:4}.appl{fill:#3a3a3a;stroke:#222;stroke-width:3}.top{fill:#b8b1a6;stroke:#6b6357;stroke-width:4}
  .shelf{fill:#efe7da;stroke:#6b5a43;stroke-width:6}.glass{fill:#cfe3ea;stroke:#6b5a43;stroke-width:3;fill-opacity:.85}
  .gola{fill:#2b2b2b}.hdl{fill:#2b2b2b}.lbl{font:800 170px Manrope,sans-serif;fill:#6b5a43;text-anchor:middle;dominant-baseline:middle}
  .wl{font:700 150px Manrope,sans-serif;fill:#9a917f;text-anchor:middle}.wline{stroke:#9a917f;stroke-width:70;stroke-linecap:square}
  .pl{fill:#e3d6c0;stroke:#6b5a43;stroke-width:8}.pt{fill:#cdbb9c;stroke:#6b5a43;stroke-width:8}.pu{fill:none;stroke:#a8834c;stroke-width:10;stroke-dasharray:40 26}
  .pg{fill:#cfe3ea;stroke:#6b5a43;stroke-width:8}.over{fill:#f3c1b9;stroke:#c0392b;stroke-width:10}.frz{fill:#e4e6e8;stroke:#7d8287;stroke-width:5}.pa{fill:#e4e6e8;stroke:#7d8287;stroke-width:8}
  .ceil{stroke:#b9b2a5;stroke-width:6;stroke-dasharray:30 20}.corn{fill:#b89d72;stroke:#6b5a43;stroke-width:4}.aplL{fill:#6b6b6b}.tap{fill:#a7adb3;stroke:#5f6368;stroke-width:4}.sinkB{fill:#8f959b}
  .nb{fill:#a8834c;stroke:#fff;stroke-width:14}.nbt{font:800 150px Manrope,sans-serif;fill:#fff;text-anchor:middle;dominant-baseline:central}
  .swing{stroke:#8a7f6c;stroke-width:5;stroke-dasharray:24 18;fill:none}.gap{cursor:pointer;fill:#fbe3df;stroke:#c0392b;stroke-width:10;stroke-dasharray:40 26}.gt{pointer-events:none;font:800 130px Manrope,sans-serif;fill:#c0392b;text-anchor:middle;dominant-baseline:central}
  .dim{stroke:#8a7f6c;stroke-width:5}.dt{font:600 120px Manrope,sans-serif;fill:#6b5a43;text-anchor:middle}
</style>`;

/** Вид спереду (стіни розгорнуті в ряд): фасади, ручки / Gola, техніка, скло, карниз і розміри. */
function frontView(svg, lay) {
  const g = heights(S, P);
  const { plinth, wt, lowTop, upBottom, upH, upTop, room, tallH } = g;
  const lowH = g.lowBody;
  const ox = [];
  let acc = 0;
  for (const w of lay.walls) { ox.push(acc); acc += w.len; }
  const extra = Math.max(lay.lowerEnd - lay.cap, lay.upperEnd - lay.capU);
  const W = Math.max(acc, 1200) + Math.max(0, extra);
  const DX = W + 140; // вертикальні розміри праворуч
  const topY = room + 60;
  svg.setAttribute('viewBox', `-80 ${-(topY + 230)} ${DX + 760} ${topY + 230 + 420}`);
  const out = [];
  const Y = (v) => -v;
  const rect = (x, y0, w, h, cls) => {
    out.push(`<rect x="${x}" y="${Y(y0 + h)}" width="${Math.max(0, w)}" height="${Math.max(0, h)}" class="${cls}"/>`);
    if (SINK) SINK.push({ x, y: y0, w, h, cls, up: UP3 });
  };
  const line = (x1, y1, x2, y2, cls) => out.push(`<line x1="${x1}" y1="${Y(y1)}" x2="${x2}" y2="${Y(y2)}" class="${cls}"/>`);
  const text = (x, y, t, cls = 'dt', rot = false) => out.push(`<text x="${x}" y="${Y(y)}" class="${cls}"${rot ? ` transform="rotate(-90 ${x} ${Y(y)})"` : ''}>${t}</text>`);
  // Розмірні лінії
  const dimH = (x1, x2, y, t) => {
    if (x2 - x1 < 1) return;
    line(x1, y, x2, y, 'dim'); line(x1, y - 50, x1, y + 50, 'dim'); line(x2, y - 50, x2, y + 50, 'dim');
    if (x2 - x1 >= 220) text((x1 + x2) / 2, y + 40, t);
  };
  const dimV = (x, y1, y2, t) => {
    if (y2 - y1 < 1) return;
    line(x, y1, x, y2, 'dim'); line(x - 50, y1, x + 50, y1, 'dim'); line(x - 50, y2, x + 50, y2, 'dim');
    if (y2 - y1 >= 150) text(x - 40, (y1 + y2) / 2, t, 'dt', true);
  };
  lay.walls.forEach((w, i) => {
    rect(ox[i], 0, w.len, room, 'wall');
    // Зона кута: низ — глибина кута (+ планка) або плече Г; верх — глибина верху або плече Г
    if (w.off) rect(ox[i], 0, w.off, lowTop, 'cz');
    if (w.offU) rect(ox[i], upBottom, w.offU, upH, 'cz');
    const nm = SHAPES[S.shape].short?.[i];
    text(ox[i] + w.len / 2, topY + 60, `${nm ? `${nm} стіна · ` : 'Стіна · '}${w.len}`, 'wl');
  });
  line(-60, 0, W + 60, 0, 'floor');
  line(-60, room, W + 60, room, 'ceil');
  const X = (p) => ox[p.wall] + p.off + p.a;
  const gola = S.handles === 'gola';
  const GB = gola ? g.gola : 0; // смуга Gola під стільницею
  let up = (UP3 = false); // зараз малюємо верхній ряд
  const bar = (x, y0, vertical) => (vertical ? rect(x - 7, y0, 14, 130, up ? 'hdl hdlU' : 'hdl') : rect(x - 80, y0, 160, 14, up ? 'hdl hdlU' : 'hdl'));
  // Фасади з ручками: n частин (або масив висот у мм), horiz — поділ по висоті
  // Засічка відкривання (як у кресленнях): лінії від кутів біля петель сходяться на боці ручки, куди двері відчиняються.
  // side — бік петель: L/R — збоку, T — зверху, B — знизу
  const swing = (fx, y0, fw, h, hingeSide) => {
    const side = { L: 'R', R: 'L', T: 'B', B: 'T' }[hingeSide] || 'R'; // вершина — протилежно петлям
    const l = fx + 12, r = fx + fw - 12, b = y0 + 12, t = y0 + h - 12, cx = fx + fw / 2, cy = y0 + h / 2;
    const [ax, ay, p, q] = side === 'R' ? [r, cy, [l, t], [l, b]] : side === 'T' ? [cx, t, [l, b], [r, b]] : side === 'B' ? [cx, b, [l, t], [r, t]] : [l, cy, [r, t], [r, b]];
    line(p[0], p[1], ax, ay, 'swing'); line(q[0], q[1], ax, ay, 'swing');
  };
  const fronts = (x, y0, w, h, n, horiz, where, glass, hinge) => {
    if (horiz) {
      const parts = Array.isArray(n) ? n : Array(n).fill(h / n);
      let yy = y0;
      parts.forEach((hh, k) => {
        const gl = Array.isArray(glass) ? glass[k] : glass;
        rect(x + 3, yy + 3, w - 6, hh - 6, gl ? 'glass' : up ? 'frontU' : 'front');
        if (gl) for (let s = 1; s < 3; s++) line(x + 12, yy + (hh * s) / 3, x + w - 12, yy + (hh * s) / 3, 'split');
        if (where === 'tall') swing(x, yy, w, hh, hinge || 'L'); else if (where === 'none') swing(x, yy, w, hh, 'T'); // пенал — на петлях, підйомник — вгору
        if (!gola && where !== 'none') {
          if (where === 'drawer') bar(x + w / 2, yy + hh - 60, false);
          else if (where === 'tall') bar(x + w - 50, k === 0 ? yy + hh - 200 : yy + 60, true);
        }
        yy += hh;
      });
    } else {
      for (let k = 0; k < n; k++) {
        const fx = x + (w * k) / n, fw = w / n;
        rect(fx + 3, y0 + 3, fw - 6, h - 6, glass ? 'glass' : up ? 'frontU' : 'front');
        if (glass) for (let s = 1; s < 3; s++) line(fx + 12, y0 + (h * s) / 3, fx + fw - 12, y0 + (h * s) / 3, 'split');
        if (!gola && where !== 'none') {
          const hx = n === 1 ? (hinge === 'R' ? fx + 50 : fx + fw - 50) : k === 0 ? fx + fw - 50 : fx + 50;
          bar(hx, where === 'upper' ? y0 + 60 : y0 + h - 200, true);
        }
        // Засічка відкривання на кожній стулці: одні — за вибором (типово петлі зліва), кілька — ліві вліво, праві вправо
        if (where !== 'none') swing(fx, y0, fw, h, n === 1 ? hinge || 'L' : k < n / 2 ? 'L' : 'R');
      }
    }
  };
  // Пенали: усі фасади по спільних лініях — низ до лінії нижніх фасадів, зверху однакова антресоль
  const lineA = plinth + lowH - GB; // верх нижніх фасадів
  const lineR = upTop - Math.min(450, Math.max(300, Math.round((upTop - lineA) * 0.25))); // низ антресолі
  const tA = lineA - plinth, tB = lineR - lineA, tC = upTop - lineR;
  const lowXs = [];
  const topRow = []; // що стоїть під карнизом
  for (const p of lay.lower) {
    const m = p.m, d = defOf('lower', m), x = X(p), w = m.w;
    if (d.appliance && !d.tall) {
      // Окрема плита 850: духовка, ручка, варильна зверху
      const sh = 850;
      rect(x + 5, 0, w - 10, sh, 'frz');
      rect(x + 40, 110, w - 80, sh - 300, 'appl');
      rect(x + 60, sh - 170, w - 120, 18, 'hdl');
      for (let k = 0; k < Math.round(w / 120); k++) out.push(`<circle cx="${x + 70 + k * ((w - 140) / Math.max(1, Math.round(w / 120) - 1))}" cy="${Y(sh - 70)}" r="18" class="appl"/>`);
      rect(x + 5, sh, w - 10, 14, 'appl');
      continue;
    }
    if (d.appliance) {
      // Окремий холодильник + антресоль над ним (стандарт, по лінії антресолей)
      const fz = Math.min(1900, lineR - 40);
      rect(x + 15, 0, w - 30, fz, 'frz');
      line(x + 15, fz * 0.38, x + w - 15, fz * 0.38, 'split');
      rect(x + w - 70, fz * 0.38 - 260, 14, 200, 'hdl');
      rect(x + w - 70, fz * 0.38 + 60, 14, 260, 'hdl');
      const a0 = Math.max(fz + 40, lineR);
      rect(x, a0, w, upTop - a0, 'body');
      fronts(x, a0, w, upTop - a0, 1, false, 'upper');
      topRow.push([x, x + w]);
      continue;
    }
    if (d.tall) {
      rect(x, plinth, w, tallH, 'body');
      topRow.push([x, x + w]);
      if (m.type === 'tech') {
        // Як у БАЗИСі: фасад знизу, духовка, мікрохвильовка, фасад до антресолі, антресоль
        const f1 = 300, ov = 595, mw = 390;
        fronts(x, plinth, w, f1, 1, true, 'drawer');
        const o0 = plinth + f1;
        rect(x + 12, o0 + 8, w - 24, ov - 16, 'appl');
        rect(x + 60, o0 + ov - 90, w - 120, 18, 'aplL');
        rect(x + 12, o0 + ov + 8, w - 24, mw - 16, 'appl');
        rect(x + 50, o0 + ov + 60, w * 0.55, mw - 120, 'aplL');
        const y1 = o0 + ov + mw;
        fronts(x, y1, w, upTop - y1, [lineR - y1, upTop - lineR], true, 'tall');
      } else {
        // Холодильник (морозилка / холодильник / антресоль на tip-on), шафа-пенал, вітрина — ті самі лінії
        fronts(x, plinth, w, tallH, [tA, tB, tC], true, 'tall', d.glass ? [false, true, true] : false);
      }
      if (gola) rect(x + w - 26, plinth + 20, 26, tallH - 40, 'gola');
      continue;
    }
    lowXs.push([x, x + w]);
    rect(x, plinth, w, lowH, 'body');
    const fh = lowH - GB;
    if (m.type === 'drawers' || m.type === 'drawers2' || m.type === 'hob') fronts(x, plinth, w, fh, d.fronts, true, 'drawer');
    else if (m.type === 'oven') { rect(x + 20, plinth + 170, w - 40, fh - 190, 'appl'); fronts(x, plinth, w, 160, 1, true, 'drawer'); }
    else if (m.type === 'dish') fronts(x, plinth, w, fh, 1, false, 'lower', false, 'B');
    else if (m.type === 'corner') {
      // Кутовий: фасад зліва, решта корпусу — «сліпа» частина (глухий кут) або плече Г, що йде на сусідню стіну
      const L = m.k === 'L', fw = L ? w - P.cornerDepth : Math.min(w, m.f || 500);
      fronts(x, plinth, fw, fh, !L && m.n === 2 ? 2 : 1, false, 'lower');
      rect(x + fw, plinth, w - fw, lowH, 'cz');
    } else fronts(x, plinth, w, fh, frontsOf(d, w, m.n), false, 'lower', false, m.n === 1 ? m.h || 'L' : null);
    if (gola) {
      rect(x, plinth + lowH - GB, w, GB, 'gola');
      if (m.type === 'drawers' || m.type === 'drawers2' || m.type === 'hob') for (let k = 1; k < d.fronts; k++) rect(x, plinth + (fh * k) / d.fronts - 12, w, 24, 'gola');
    }
  }
  for (const [a, b] of lowXs) rect(a - 2, plinth + lowH, b - a + 4, wt, 'top');
  // Варильна поверхня — темна смуга на стільниці
  for (const p of lay.lower) if (['oven', 'hob', 'hobDoor'].includes(p.m.type)) rect(X(p) + 60, lowTop, p.m.w - 120, 16, 'appl');
  // Мийка: чаша в стільниці + змішувач
  for (const p of lay.lower) {
    if (p.m.type !== 'sink') continue;
    const cx = X(p) + p.m.w / 2;
    rect(X(p) + 70, lowTop - wt + 4, p.m.w - 140, wt - 8, 'sinkB');
    rect(cx - 14, lowTop, 28, 300, 'tap');
    out.push(`<path d="M${cx - 14},${Y(lowTop + 290)} q0,-60 60,-60 h120 v26 h-110 q-40,0 -42,34 z" class="tap"/>`);
    rect(cx - 50, lowTop, 100, 14, 'tap');
  }
  // Верх
  up = UP3 = true;
  for (const p of lay.upper) {
    const m = p.m, d = defOf('upper', m), x = X(p), w = m.w;
    topRow.push([x, x + w]);
    rect(x, upBottom, w, upH, m.type === 'shelf' ? 'shelf' : 'body');
    if (m.type === 'hood') {
      fronts(x, upBottom + upH * 0.45, w, upH * 0.55, 1, false, 'upper');
      out.push(`<path d="M${x + w * 0.2},${Y(upBottom)}L${x + w * 0.8},${Y(upBottom)}L${x + w * 0.65},${Y(upBottom + upH * 0.42)}L${x + w * 0.35},${Y(upBottom + upH * 0.42)}Z" class="appl"/>`);
    } else if (m.type === 'hoodIn') {
      fronts(x, upBottom + 70, w, upH - 70, 1, false, 'upper');
      rect(x + 10, upBottom, w - 20, 70, 'appl');
    } else if (m.type === 'corner') {
      const fw = Math.max(0, w - 320);
      fronts(x, upBottom, fw, upH, fw > 650 ? 2 : 1, false, 'upper');
      rect(x + fw, upBottom, w - fw, upH, 'cz');
    } else if (m.type === 'lift') fronts(x, upBottom, w, upH, 2, true, 'none');
    else if (m.type === 'shelf') for (let k = 1; k < 3; k++) line(x + 6, upBottom + (upH * k) / 3, x + w - 6, upBottom + (upH * k) / 3, 'split');
    else fronts(x, upBottom, w, upH, frontsOf(d, w, m.n), false, 'upper', d.glass, m.n === 1 ? m.h || 'L' : null);
    if (gola && m.type !== 'shelf') rect(x, upBottom, w, 18, 'gola');
  }
  // Друга половина кута на сусідній стіні: планка біля глухого кута, другий фасад Г-подібного (низ і верх)
  lay.walls.forEach((w, i) => {
    if (w.cornL) {
      up = UP3 = false;
      if (w.cornL.k === 'L') fronts(ox[i] + P.cornerDepth, plinth, w.off - P.cornerDepth, lowH - GB, 1, false, 'lower', false, 'R');
      else if (w.off > P.cornerDepth) rect(ox[i] + P.cornerDepth, plinth, w.off - P.cornerDepth, lowH, 'front');
    }
    if (w.cornU?.n === 2) { up = UP3 = true; fronts(ox[i] + 320, upBottom, w.offU - 320, upH, 1, false, 'upper', false, 'R'); }
  });
  // Порожнє місце внизу — червоним, з розміром посередині й під схемою
  for (const g of lay.gaps) {
    const x = ox[g.wall] + g.off + g.a, w = g.b - g.a;
    out.push(`<rect x="${x}" y="${Y(lowTop)}" width="${w}" height="${lowTop}" class="gap" data-gap="${lay.gaps.indexOf(g)}"/>`);
    out.push(`<text x="${x + w / 2}" y="${Y(plinth + lowH / 2)}" class="gt">${w >= 260 ? 'пусто ' : ''}${Math.round(w)}</text>`);
  }
  // Номери модулів — як у списках під схемою
  const badge = (cx, cy, n) => out.push(`<circle cx="${cx}" cy="${Y(cy)}" r="105" class="nb"/><text x="${cx}" y="${Y(cy)}" class="nbt">${n}</text>`);
  for (const p of lay.lower) badge(X(p) + p.m.w / 2, plinth + lowH / 2, tag('lower', p.m, p.i));
  for (const p of lay.upper) badge(X(p) + p.m.w / 2, upBottom + upH / 2, tag('upper', p.m, p.i));
  // Карниз над верхом і пеналами
  if (g.corn) for (const [a, b] of topRow) rect(a, upTop, b - a, g.corn.h, 'corn');
  // Розміри: ширини модулів знизу, загальна довжина, висоти праворуч
  for (const p of lay.lower) dimH(X(p), X(p) + p.m.w, -170, defOf('lower', p.m).facades ? `${p.m.w}` : p.m.w);
  lay.walls.forEach((w, i) => dimH(ox[i], ox[i] + w.len, -360, w.len));
  dimV(DX, 0, lowTop, lowTop);
  dimV(DX, lowTop, upBottom, upBottom - lowTop);
  dimV(DX, upBottom, upTop, upH);
  if (g.corn) dimV(DX, upTop, upTop + g.corn.h, g.corn.h);
  dimV(DX + 330, 0, room, room);
  text(DX + 520, room - 40, `стеля`, 'dt');
  svg.innerHTML = STYLE + decorStyle() + out.join('');
  svg.onclick = (e) => { const t = e.target.closest('[data-gap]'); if (t) fillGap(lay.gaps[+t.dataset.gap], lay); };
}

/** Вид зверху: стіни, нижні модулі й пенали (з номерами), верхні — пунктиром. */
function topView(svg, lay) {
  const out = [];
  const pts = [];
  const P2 = (w, t, dn) => [w.start[0] + w.d[0] * t + w.n[0] * dn, w.start[1] + w.d[1] * t + w.n[1] * dn];
  for (const w of lay.walls) { pts.push(P2(w, 0, -120), P2(w, w.len, -120), P2(w, 0, 700), P2(w, w.len, 700)); }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs) - 200, y0 = Math.min(...ys) - 260, x1 = Math.max(...xs) + 200, y1 = Math.max(...ys) + 420;
  svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
  const poly = (ps, cls) => out.push(`<polygon points="${ps.map((p) => p.join(',')).join(' ')}" class="${cls}"/>`);
  lay.walls.forEach((w, i) => {
    const a = P2(w, 0, -35), b = P2(w, w.len, -35);
    out.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" class="wline"/>`);
    const c = P2(w, w.len / 2, -150);
    out.push(`<text x="${c[0]}" y="${c[1]}" class="wl"${w.d[0] === 0 ? ` transform="rotate(-90 ${c[0]} ${c[1]})"` : ''}>${SHAPES[S.shape].short ? `${SHAPES[S.shape].short[i]} · ` : ''}${w.len}</text>`);
  });
  const rectOn = (p, depth, cls) => {
    const w = lay.walls[p.wall];
    const a = p.off + p.a, b = p.off + p.b;
    const over = b > w.len + 0.5;
    poly([P2(w, a, 0), P2(w, b, 0), P2(w, b, depth), P2(w, a, depth)], over ? 'over' : cls);
    return [P2(w, (a + b) / 2, depth / 2)];
  };
  lay.lower.forEach((p) => {
    const d = defOf('lower', p.m);
    const [c] = rectOn(p, d.tall ? 600 : 560, d.appliance ? 'pa' : d.tall ? (d.glass ? 'pg' : 'pt') : 'pl');
    out.push(`<text x="${c[0]}" y="${c[1]}" class="lbl">${tag('lower', p.m, p.i)}</text>`);
  });
  lay.upper.forEach((p) => rectOn(p, 320, 'pu'));
  // Порожнє місце внизу — червоним із розміром
  for (const g of lay.gaps) {
    const w = lay.walls[g.wall], a = g.off + g.a, b = g.off + g.b;
    poly([P2(w, a, 0), P2(w, b, 0), P2(w, b, 560), P2(w, a, 560)], `gap" data-gap="${lay.gaps.indexOf(g)}`);
    const c = P2(w, (a + b) / 2, 280);
    out.push(`<text x="${c[0]}" y="${c[1]}" class="gt">${Math.round(b - a)}</text>`);
  }
  lay.walls.forEach((w) => {
    if (w.cornL?.k === 'L') poly([P2(w, 0, 0), P2(w, w.off, 0), P2(w, w.off, 560), P2(w, 0, 560)], 'pl');
    if (w.cornU?.n === 2) poly([P2(w, 0, 0), P2(w, w.offU, 0), P2(w, w.offU, 320), P2(w, 0, 320)], 'pu');
  });
  out.push(`<text x="${(x0 + x1) / 2}" y="${y1 - 60}" class="wl">▲ вхід · ви стоїте тут</text>`);
  svg.innerHTML = STYLE + decorStyle() + out.join('');
  svg.onclick = (e) => { const t = e.target.closest('[data-gap]'); if (t) fillGap(lay.gaps[+t.dataset.gap], lay); };
}


// ---------- 3D ----------
// Вид спереду складає прямокутники сюди; стіни розгорнуті — повертаємо кожну на своє місце в плані
let SINK = null, UP3 = false;
function parts3d(lay) {
  SINK = []; UP3 = false;
  let R;
  try { frontView(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), lay); R = SINK; } finally { SINK = null; UP3 = false; }
  const g = heights(S, P);
  const ox = [];
  let acc = 0;
  for (const w of lay.walls) { ox.push(acc); acc += w.len; }
  const wallOf = (r) => { const c = r.x + r.w / 2; let i = ox.findIndex((o, j) => c >= o && c < o + lay.walls[j].len); if (i < 0) i = c < 0 ? 0 : lay.walls.length - 1; return i; };
  const bodyDepth = (r) => (r.cls === 'frz' ? 650 : r.cls === 'shelf' || r.up ? 320 : r.h > 1500 ? 600 : 560);
  const bodies = R.filter((r) => r.cls === 'body' || r.cls === 'shelf' || r.cls === 'frz');
  // Глибина корпусу, на якому висить фасад / ручка / техніка
  const depthAt = (r) => {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const b = bodies.find((q) => cx >= q.x - 1 && cx <= q.x + q.w + 1 && cy >= q.y - 1 && cy <= q.y + q.h + 1);
    return b ? bodyDepth(b) : r.up ? 320 : 560;
  };
  const parts = [];
  const put = (r, z0, z1, mat, extra = {}) => {
    const i = wallOf(r), w = lay.walls[i];
    const t = r.x - ox[i] + r.w / 2, n = (z0 + z1) / 2;
    parts.push({ cx: w.start[0] + w.d[0] * t + w.n[0] * n, cz: w.start[1] + w.d[1] * t + w.n[1] * n, rot: Math.atan2(-w.d[1], w.d[0]), y: r.y, w: r.w, h: r.h, d: z1 - z0, mat, ...extra });
  };
  for (const r of R) {
    const c = r.cls.split(' ')[0];
    if (c === 'wall') put(r, -20, 0, 'wall', { n: lay.walls[wallOf(r)].n });
    else if (c === 'body' || c === 'shelf' || c === 'frz') put(r, 0, bodyDepth(r), c === 'frz' ? '#e4e6e8' : 'c');
    else if (c === 'front' || c === 'frontU' || c === 'glass') { const d = depthAt(r); put(r, d + 1, d + 19, c === 'glass' ? 'glass' : c === 'frontU' ? 'u' : 'f', { front: true }); }
    else if (c === 'hdl') { const d = depthAt(r); put(r, d + 19, d + 40, 'dark', { front: true }); }
    else if (c === 'gola') { const d = depthAt(r); put(r, d - 22, d + 0.6, 'dark'); } // трохи вперед корпусу — без мерехтіння
    else if (c === 'appl' || c === 'aplL') {
      if (r.h <= 20 && r.y >= g.lowTop - 2) put(r, 60, 540, 'dark'); // варильна на стільниці
      else { const d = depthAt(r); put(r, d - 2, d + 16, c === 'aplL' ? '#6b6b6b' : 'dark'); }
    }
    else if (c === 'top') put(r, 0, 600, '#e2d6c2');
    else if (c === 'sinkB') put({ ...r, y: g.lowTop, h: 3 }, 90, 470, '#8f959b');
    else if (c === 'corn') put(r, 0, 340, 'f');
  }
  // Габарит для камери
  const xs = [], zs = [];
  for (const w of lay.walls) for (const t of [0, w.len]) for (const n of [0, 650]) { xs.push(w.start[0] + w.d[0] * t + w.n[0] * n); zs.push(w.start[1] + w.d[1] * t + w.n[1] * n); }
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  return { parts, size: { x: x1 - x0, y: g.room, z: z1 - z0, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 } };
}

function scheme() {
  const lay = layout(S, P, S.shape, lens());
  const svg = $('scheme');
  if (S.view === 'top') topView(svg, lay); else frontView(svg, lay);
  if (S.view === '3d') { const r = parts3d(lay); show3d(svg, r.parts, { c: cdecor(), f: fdecor(), u: fdecorU() }, r.size); } else hide3d();
  svg.setAttribute('aria-label', S.view === 'top' ? 'Схема кухні зверху' : 'Схема кухні спереду');
  const fit = $('fit');
  // Вільне — за сумою ширин: проміжок перед кутовим (його ставимо впритул до кута) теж вільне місце
  const freeL = lay.lowerEnd > lay.cap ? lay.cap - lay.lowerEnd : lay.cap - lay.lowerUsed, overU = lay.upperEnd - lay.capU;
  const bad = freeL < 0 || overU > 0;
  fit.className = 'k-fit' + (bad ? ' bad' : freeL <= 300 ? ' good' : '');
  const hint = lay.gaps.some((g) => g.b - g.a >= 150) ? ' · натисніть на червоне, щоб додати туди модуль' : '';
  fit.textContent = freeL < 0
    ? `Не влазить: низ на ${-freeL} мм довший за стіни (${lay.lowerEnd} з ${lay.cap} мм)`
    : overU > 0
      ? `Верх не влазить на ${overU} мм — приберіть модуль або зменште ширину`
      : `Низ і пенали: ${lay.lowerUsed} з ${lay.cap} мм${freeL ? ` · вільно ${freeL} мм` : ' · рівно в розмір'}${hint}`;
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
  lower: S.lower, upper: S.upper, carcass: S.carcass, facade: S.facade, hardware: S.hardware, drawers: S.drawers, handles: S.handles, worktop: S.worktop,
  cornice: S.cornice, options: S.options, roomH: S.roomH, upperMode: S.upperMode, upperH: S.upperH,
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
      ? `Це безкоштовний прорахунок ${st.free - st.left + 1} з ${st.free}. Ціна буде відкрита 1 годину — можна міняти кухню й дивитися, як змінюється ціна. Далі кожен прорахунок — ${st.price} грн. Рахуємо?`
      : `Використати оплачений прорахунок? Ціна буде відкрита 1 годину.`;
    if (!await ask(t)) return;
  }
  const key = JSON.stringify(cfgOf());
  Q.busy = true;
  Q.err = '';
  gate();
  try {
    const r = await api('/kprice', { action: 'price', start, cfg: cfgOf(), walls: lens().join(' + ') });
    takeStatus(r);
    if (r.ok) Q.res = r; else { Q.err = r.error; if (r.error !== 'empty') Q.res = null; }
  } catch { Q.err = 'net'; }
  Q.key = key;
  Q.busy = false;
  render();
}
async function loadStatus() {
  try { const r = await api('/kprice', { action: 'status' }); takeStatus(r); Q.err = r.ok ? '' : r.error; } catch { Q.err = 'net'; }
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
    // Підписаний контакт — одразу воркеру (бот теж отримає його, але сховище між регіонами оновлюється із затримкою)
    if (resp && typeof resp.response === 'string') {
      try { const r = await api('/kprice', { action: 'contact', contact: resp.response }); takeStatus(r); render(); } catch { /* перевіримо нижче */ }
    }
    if (!Q.st?.phone) pollStatus((st) => !!st.phone, 40, 2500);
  });
}
// Повернулися в конструктор (з чату з ботом) — оновити статус
document.addEventListener('visibilitychange', () => { if (!document.hidden && inTg && !Q.busy) loadStatus(); });
async function pay() {
  Q.busy = true;
  gate();
  let r = null;
  try { r = await api('/kprice', { action: 'pay' }); takeStatus(r); } catch { /* мережа */ }
  Q.busy = false;
  render();
  if (!r || !r.ok) { say(r && r.error === 'card' ? 'Оплата тимчасово недоступна — напишіть менеджеру @turok_yura.' : 'Не вдалося надіслати реквізити. Напишіть менеджеру @turok_yura.'); return; }
  if (!active() && !(Q.st && Q.st.credits > 0)) {
    say('Реквізити для оплати надіслали вам у чат з ботом. Після підтвердження менеджером ціна відкриється тут.');
    pollStatus((st) => st.credits > 0 || st.active, 120, 15000);
  }
}

/** Кнопка в нижній панелі: підтвердити номер / прорахувати / оплатити — або сама ціна. */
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
  // Попередження про ліміт — завжди на виду
  const free = st ? st.free : 2, cost = st ? st.price : 200;
  lim.textContent = !inTg
    ? 'Ціну рахуємо в Telegram-боті М3: підтвердіть номер, і перші 2 прорахунки — безкоштовно.'
    : st && st.phone && !st.left && !active() && st.credits > 0
      ? 'Оплату підтверджено ✅ Натисніть «Дізнатися ціну» — ціна відкриється на 1 годину.'
    : st && st.phone && !st.left && !active() && st.pending
      ? 'Реквізити надіслано в чат з ботом. Щойно менеджер підтвердить оплату — ціна відкриється тут.'
    : st && st.phone && !st.left && !active()
      ? `Безкоштовні прорахунки (${free}) використано. Наступний — ${cost} грн: натисніть «Ціна · ${cost} грн», реквізити прийдуть у чат з ботом.`
      : `⚠️ ${free} прорахунки безкоштовно, далі — ${cost} грн за прорахунок. Кожен відкриває ціну на 1 годину: за цей час можна міняти кухню скільки завгодно.${st && st.phone && st.left < free ? ` Залишилось безкоштовних: ${st.left}.` : ''}`;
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

// Сесія закінчилась — ховаємо ціну
setInterval(() => { if (Q.until && !active() && Q.res) { Q.res = null; Q.until = 0; loadStatus(); } else if (shown()) gate(); }, 30000);

// ---------- PDF: схема + ціна → клієнту в чат з ботом ----------
async function svgImage(draw) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  draw(svg, layout(S, P, S.shape, lens()));
  const vb = (svg.getAttribute('viewBox') || '0 0 100 100').split(/\s+/).map(Number);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', vb[2]);
  svg.setAttribute('height', vb[3]);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  const img = new Image();
  try { await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; }); } finally { URL.revokeObjectURL(url); }
  return { img, ratio: vb[3] / vb[2] };
}
async function pdfPage() {
  const W = 1240, H = 1754, M = 70; // A4 при 150 dpi
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  const font = (w, s) => `${w} ${s}px Manrope, Arial, sans-serif`;
  const text = (t, px, py, w = 400, s = 24, col = '#2b2620', align = 'left') => { x.font = font(w, s); x.fillStyle = col; x.textAlign = align; x.fillText(t, px, py); };
  const wrap = (t, px, py, maxW, s = 22, col = '#4a4237', lh = 1.4, wt = 400) => {
    x.font = font(wt, s); x.fillStyle = col; x.textAlign = 'left';
    let line = '';
    for (const wd of String(t).split(' ')) {
      const test = line ? `${line} ${wd}` : wd;
      if (x.measureText(test).width > maxW && line) { x.fillText(line, px, py); py += s * lh; line = wd; } else line = test;
    }
    if (line) { x.fillText(line, px, py); py += s * lh; }
    return py;
  };
  let y = await brandHeader(x, W, M, 'Прорахунок кухні', [new Date().toLocaleDateString('uk-UA'), Q.st?.phone]);
  const put = async (draw, maxH) => {
    const { img, ratio } = await svgImage(draw);
    let w = W - 2 * M, h = w * ratio;
    if (h > maxH) { h = maxH; w = h / ratio; }
    x.drawImage(img, (W - w) / 2, y, w, h);
    y += h + 24;
  };
  await put(frontView, 500);
  await put(topView, 200);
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
  wrap('Ціна орієнтовна: матеріали й виготовлення. Монтаж — орієнтовно окремим рядком; доставка, мийка та побутова техніка не входять. Точну вартість менеджер порахує після заміру.', M, H - 118, W - 2 * M, 20, '#c0392b', 1.4, 600);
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
    const r = await fetch(`${NOTIFY_URL}/kpdf`, { method: 'POST', body: new Blob([head, pdf]) }).then((z) => z.json());
    say(r.ok ? 'PDF надіслали вам у чат з ботом 📄' : r.error === 'often' ? 'PDF уже надіслано — спробуйте за хвилину.' : r.error === 'locked' ? 'Час прорахунку минув — зробіть новий.' : 'Не вдалося надіслати PDF.');
  } catch { say('Не вдалося зробити PDF.'); }
  b.disabled = false;
  b.textContent = '📄 Отримати PDF з ціною і схемою';
};

/**
 * Верх підтягується під низ: над кожним нижнім модулем (крім пеналів) — верхній тієї ж ширини, над варильною —
 * витяжка. Модуль, змінений вручну (ширина / тип), лишається як є, а різницю забирають наступні автоматичні.
 * Додали чи прибрали верхній модуль — синхронізація вимикається до кнопки «Вирівняти верх по низу».
 */
const HOB = ['oven', 'hob', 'hobDoor', 'stoveFree'];
function syncUpper() {
  if (S.upperManual) return;
  const base = S.lower.filter((m) => P.lower[m.type] && !P.lower[m.type].tall);
  const PLAIN = ['door', 'vitrine', 'shelf'];
  let carry = 0, gapNext = 0, widened = false;
  S.upper = base.map((m, i) => {
    const o = S.upper[i] || {};
    const hood = o.type === 'hood' || o.type === 'hoodIn';
    const corner = m.type === 'corner';
    const type = o.tm ? o.type : corner ? 'corner' : HOB.includes(m.type) ? (hood ? o.type : 'hoodIn') : (!o.type || hood || o.type === 'corner' ? 'door' : o.type);
    const u = { type, w: m.w };
    if (o.tm) u.tm = true;
    if (type === 'corner') { u.n = o.nm ? o.n : corner ? (m.k === 'L' ? 2 : 1) : o.n || 1; if (o.nm) u.nm = true; if (corner && widened) u.w = P.cornerUp ?? 600; }
    else if (o.n) { u.n = o.n; if (o.h) u.h = o.h; } // одні чи двоє дверей і бік петель — вибір клієнта
    // Перший верхній після кута забирає різницю відступів (низ — глибина кута + планка, верх — 320): верх і низ закінчуються разом
    // Верхній кут вужчий за нижній: модуль перед ним забирає різницю, перший після кута — різницю відступів від кута
    // (низ — глибина кута + планка або плече Г, верх — 320 або плече Г), щоб верх і низ закінчувались разом
    // (лише звичайні двері чи полиця; біля витяжки чи ліфта верхній кут лишається на всю ширину нижнього)
    const nx = base[i + 1];
    const ww = nx?.type === 'corner' ? m.w + nx.w - (P.cornerUp ?? 600) : 0;
    if (!o.manual && PLAIN.includes(type) && ww && ww <= 1200) { u.w = ww; widened = true; }
    if (gapNext && !o.manual && type !== 'corner') u.w = Math.min(1200, Math.max(150, u.w + gapNext));
    if (type === 'corner') widened = false;
    gapNext = corner && type === 'corner' ? Math.max(0, (m.k === 'L' ? m.w : P.cornerDepth + (P.cornerFiller ?? 0)) - (u.n === 2 ? u.w : 320)) : 0;
    if (o.manual) { u.w = o.w; u.manual = true; carry += o.w - m.w; } else if (carry) {
      const nw = Math.min(1200, Math.max(150, m.w - carry));
      carry -= m.w - nw;
      u.w = nw;
    }
    return u;
  });
}

function render() {
  // Модулі з фіксованими розмірами (духовка, посудомийка, кут) — лише стандартні ширини
  for (const row of Object.keys(ROWS)) for (const m of S[row]) {
    const d = P[row][m.type];
    if (row === 'lower' && m.type === 'corner') {
      // Г-подібний — фіксований квадрат; глухий — корпус = проріз фасаду + глибина кута (сліпа частина під сусідом)
      if (m.k === 'L') { delete m.n; delete m.f; m.w = P.cornerL; } else {
        m.n = m.n === 2 ? 2 : 1;
        const fl = (m.n === 2 && d.facades2) || d.facades;
        if (!fl.includes(m.f)) m.f = m.n === 2 ? 800 : 500;
        m.w = m.f + P.cornerDepth;
      }
      m.own = false; continue;
    }
    if (d?.fixed && !d.widths.includes(m.w)) { m.w = d.widths[0]; m.own = false; }
  }
  syncUpper();
  $('upper-sync').hidden = !S.upperManual && !S.upper.some((m) => m.manual || m.tm);
  chips($('shape'), Object.entries(SHAPES).map(([k, v]) => [k, v.name]), () => S.shape, (k) => {
    if (S.shape !== k) S.view = 'front';
    if (k === 'line') { S.lower = S.lower.filter((m) => m.type !== 'corner'); S.upper = S.upper.filter((m) => m.type !== 'corner'); }
    S.shape = k;
  });
  chips($('view'), [['front', 'Спереду'], ['top', 'Зверху'], ['3d', '3D']], () => S.view, (k) => { S.view = k; });
  const walls = $('walls');
  const names = SHAPES[S.shape].walls;
  if (walls.dataset.shape !== S.shape) {
    walls.dataset.shape = S.shape;
    walls.innerHTML = '';
    names.forEach((nm, i) => {
      const l = document.createElement('label');
      l.textContent = `${nm}, мм`;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.inputMode = 'numeric';
      inp.min = '600';
      inp.max = '9000';
      inp.step = '10';
      inp.value = S.walls[i];
      inp.oninput = () => { S.walls[i] = Math.min(9000, Math.max(0, +inp.value || 0)); scheme(); save(); };
      l.append(inp);
      walls.append(l);
    });
  }
  $('fridge').checked = !!S.fridge;
  // Висота верху: стандартні або своя
  const hh = heights(S, P);
  chips($('upperH'), [['auto', `Авто до стелі · ${hh.auto ? hh.upH : heights({ ...S, upperMode: 'auto' }, P).upH}`], ...P.upperHeights.map((h) => [String(h), `${h}`]), ['own', 'Своя']],
    () => (S.upperMode === 'auto' ? 'auto' : S.upperMode === 'own' ? 'own' : String(S.upperH)),
    (k) => { if (k === 'auto' || k === 'own') { S.upperMode = k; if (k === 'own') S.upperH = hh.upH; } else { S.upperMode = 'std'; S.upperH = +k; } });
  chips($('cornice'), Object.entries(P.cornice).map(([k, v]) => [k, v.name]), () => S.cornice, (k) => { S.cornice = k; });
  const own = $('upperH-own');
  own.hidden = S.upperMode !== 'own';
  $('heights').textContent = `Низ ${hh.lowTop} (${P.lowerTotal}${hh.gola ? ` + Gola ${hh.gola}` : ''} + стільниця ${hh.wt}) · фартух ${hh.upBottom - hh.lowTop} · верх ${hh.upH} · ${hh.corn ? `карниз ${hh.corn.h} + зазор ${hh.corn.gap}` : `до стелі ${hh.room - hh.upTop}`}`;
  const rh = $('roomH');
  if (document.activeElement !== rh) rh.value = S.roomH;
  const ownInp = own.querySelector('input');
  if (document.activeElement !== ownInp) ownInp.value = S.upperH;
  for (const row of Object.keys(ROWS)) rowList(row);
  // Корпус, фасади й фурнітура — з вилкою ціни цієї кухні
  chips($('carcass'), Object.entries(P.carcass).map(([k, v]) => [k, v.name, chipSub('carcass', k)]), () => S.carcass, (v) => { S.carcass = v; S.cdecor = ''; });
  if (!carcList().some((d) => d.k === S.cdecor)) S.cdecor = carcList()[0].k;
  swatches($('cdecor'), carcList(), () => cdecor().k, (k) => { S.cdecor = k; });
  $('cdecor-name').textContent = `· ${cdecor().name}`;
  chips($('facade'), Object.entries(P.facade).map(([k, v]) => [k, v.name, chipSub('facade', k)]), () => S.facade, (v) => { S.facade = v; });
  if (!fdecors().some((d) => d.k === S.fdecor)) S.fdecor = fdecors()[0]?.k;
  if (!fdecors().some((d) => d.k === S.fdecorU)) S.fdecorU = S.fdecor;
  chips($('fsplit'), [['0', 'Усі фасади одного кольору'], ['1', 'Верх і низ різні']], () => (S.fsplit ? '1' : '0'), (v) => { S.fsplit = v === '1'; });
  $('fdecor-cap').textContent = S.fsplit ? 'Нижні фасади й пенали' : 'Колір фасадів';
  swatches($('fdecor'), fdecors(), () => S.fdecor, (k) => { S.fdecor = k; });
  $('fdecorU-wrap').hidden = !S.fsplit;
  swatches($('fdecorU'), fdecors(), () => S.fdecorU, (k) => { S.fdecorU = k; });
  $('fdecorU-name').textContent = `· ${fdecorU().name}`;
  $('fdecor-name').textContent = fdecor().name ? `· ${fdecor().name}` : '';
  $('fdecor-note').hidden = !/^mdf_paint/.test(S.facade);
  chips($('hardware'), Object.entries(P.hardware).map(([k, v]) => [k, v.name, chipSub('hardware', k)]), () => S.hardware, (v) => { S.hardware = v; });
  chips($('drawers'), Object.entries(P.drawers).map(([k, v]) => [k, v.name, chipSub('drawers', k)]), () => S.drawers, (v) => { S.drawers = v; });
  for (const k of ['handles', 'worktop']) chips($(k), Object.entries(P[k]).map(([kk, v]) => [kk, v.name]), () => S[k], (v) => { S[k] = v; });
  const opts = $('options');
  opts.innerHTML = '';
  for (const [k, o] of Object.entries(P.options)) {
    const l = document.createElement('label');
    l.className = 'k-check';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = !!S.options[k];
    inp.onchange = () => { S.options[k] = inp.checked; render(); };
    const t = document.createElement('span');
    t.textContent = o.name;
    l.append(inp, t);
    opts.append(l);
  }
  scheme();
  price();
  save();
}

$('roomH').onchange = () => { S.roomH = Math.min(4000, Math.max(2000, Math.round(+$('roomH').value || 2700))); render(); };
$('upperH-own').querySelector('input').onchange = (e) => {
  const v = Math.round(+e.target.value || 0);
  S.upperH = Math.min(1400, Math.max(300, v || 720));
  render();
};
$('upper-sync').onclick = () => {
  S.upperManual = false;
  for (const m of S.upper) { delete m.manual; delete m.tm; }
  render();
};
$('fridge').onchange = () => {
  S.fridge = $('fridge').checked;
  for (const m of S.lower) {
    if (S.fridge && m.type === 'fridgeFree') { m.type = 'fridge'; if (m.w > 650) m.w = 600; }
    else if (!S.fridge && m.type === 'fridge') m.type = 'fridgeFree';
  }
  render();
};
$('auto').onclick = () => {
  if ((S.lower.length || S.upper.length) && !confirm('Замінити поточні модулі автоматичним набором?')) return;
  Object.assign(S, autofill(S.shape, lens(), P, { fridge: S.fridge }));
  S.upperManual = false;
  for (const m of S.upper) { delete m.manual; delete m.tm; }
  render();
};
document.querySelectorAll('.k-add').forEach((b) => {
  b.onclick = () => {
    const row = b.dataset.row;
    S[row].push({ type: 'door', w: 600 });
    if (row === 'upper') S.upperManual = true;
    render();
  };
});

// ---------- Заявка ----------
const sheet = $('sheet');
const form = $('form');
const msg = $('form-msg');

// Фото до заявки: до 3, стискаємо на телефоні до 1600 px JPEG — так заявка лишається легкою
const photos = [];
async function shrink(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return null;
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c.toDataURL('image/jpeg', 0.82);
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
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', `Прибрати фото ${i + 1}`);
    x.onclick = () => { photos.splice(i, 1); photoList(); };
    d.append(img, x);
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
  if (!S.lower.length) { say('Додайте хоча б один модуль.'); return; }
  // Люди тиснуть «Надіслати заявку», щоб спитати ціну, — спершу пропонуємо подивитися її самим (безкоштовно)
  const st = Q.st;
  if (inTg && st && !shown() && !Q.busy) {
    if (!st.phone) { if (await ask('Ціну кухні можна побачити одразу тут — безкоштовно. Для цього підтвердіть номер телефону. Показати ціну?')) { askPhone(); return; } }
    else if (active()) { quote(); return; }
    else if (st.left > 0 || st.credits > 0) {
      if (await ask(`Ціну цієї кухні можна побачити одразу — ${st.left > 0 ? `безкоштовно (${st.free - st.left + 1} з ${st.free})` : 'прорахунок уже оплачено'}. Ціна буде відкрита 1 годину, можна міняти кухню. Показати ціну зараз?`)) { quote(true, true); return; }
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
  const list = (row) => S[row].map((m, i) => `${tag(row, m, i)} ${P[row][m.type]?.name || m.type} ${m.type === 'corner' ? (row === 'lower' ? (m.k === 'L' ? `Г ${m.w}×${m.w}, складні петлі` : `${m.w}, глухий, ${m.n === 2 ? 'двоє дверей' : 'одні двері'} (проріз ${m.f || 500})`) : m.n === 2 ? `Г ${m.w}×${m.w}, 2 фасади` : `${m.w}, глухий`) : m.w}${m.type !== 'corner' && m.n ? (m.n === 2 ? ' (двоє дверей)' : ` (одні двері, петлі ${m.h === 'R' ? 'справа' : 'зліва'})`) : ''}${m.own || !widthsFor(row, m.type).includes(m.w) ? '*' : ''}`).join(', ') || '—';
  const on = Object.entries(S.options).filter(([k, v]) => v && P.options[k]).map(([k]) => P.options[k].name);
  const lay = layout(S, P, S.shape, lens());
  return [
    `Форма: ${SHAPES[S.shape].name.toLowerCase()}, стіни ${lens().join(' + ')} мм`,
    `Низ і пенали: ${list('lower')}`,
    `Висоти: приміщення ${heights(S, P).room}, низ ${heights(S, P).lowTop}, фартух ${P.apron}, верх ${heights(S, P).upH}${heights(S, P).corn ? `, ${heights(S, P).corn.name.toLowerCase()}` : ''}`,
    `Верх: ${list('upper')}`,
    `Корпус: ${P.carcass[S.carcass]?.name}, ${cdecor().name}`,
    `Фасади: ${P.facade[S.facade]?.name}${fdecor().name ? (S.fsplit ? ` — низ ${fdecor().name}, верх ${fdecorU().name}` : ` — ${fdecor().name}`) : ''} · Ручки: ${P.handles[S.handles]?.name}`,
    `Стільниця: ${P.worktop[S.worktop]?.name} · Фурнітура: ${P.hardware[S.hardware]?.name} · Ящики: ${P.drawers[S.drawers]?.name}`,
    on.length ? `Додатково: ${on.join(', ')}` : '',
    `Зайнято низом: ${lay.lowerEnd} з ${lay.cap} мм${S.lower.some((m) => m.own) || S.upper.some((m) => m.own) ? ' · * — нестандартна ширина' : ''}`,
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
  // Менеджеру — той самий PDF, що й клієнту (схема, ціна, комплектація)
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
        initData: inTg ? tg.initData : '',
        photos,
        pdf,
        name: form.name.value.trim(),
        phone,
        comment: form.comment.value.trim(),
        total: shown() ? `${money(Q.res.low)} – ${money(Q.res.high)} грн` : '',
        lines: summaryLines(),
      }),
    }).then((x) => x.json());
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

// Клавіатура телефона не закриває схему: ховаємо її після вводу числа (кнопка «Готово» / Enter, зміна, дотик поза полем)
const numInp = (el) => el instanceof HTMLInputElement && el.type === 'number';
document.addEventListener('focusin', (e) => { if (numInp(e.target)) e.target.setAttribute('enterkeyhint', 'done'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && numInp(e.target)) { e.preventDefault(); e.target.blur(); } });
document.addEventListener('change', (e) => { if (numInp(e.target)) e.target.blur(); }, true);
document.addEventListener('touchstart', (e) => {
  const a = document.activeElement;
  if (numInp(a) && !(e.target instanceof Element && e.target.closest('input, select, textarea, label'))) a.blur();
}, { passive: true });

// Схема зверху: згорнути / показати; поки вводять число — не липне до верху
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
document.addEventListener('focusin', (e) => { if (numInp(e.target)) schemeCard.classList.add('typing'); });
document.addEventListener('focusout', (e) => { if (numInp(e.target)) schemeCard.classList.remove('typing'); });

// Лічильник відвідувачів для щоденного підсумку менеджеру (без персональних даних: Telegram id перевіряє воркер)
if (NOTIFY_URL) fetch(`${NOTIFY_URL}/kvisit`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ initData: tg?.initData || '' }), keepalive: true }).catch(() => {});
