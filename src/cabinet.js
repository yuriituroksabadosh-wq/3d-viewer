// Конструктор тумб і комодів (комод, підвісна тумба, приліжкова, навісна у ванну): клієнт задає вид, розміри, секції
// (шухляди / двері / ніша / відкидний), фасади й колір, бачить схему (наповнення / фасади) і орієнтовну ціну.
// Ціну рахує воркер (/cprice) — сайт собівартості не знає. Як у шафі: номер через бота, 2 безкоштовні прорахунки, далі оплата.
import P from './cabinet-prices.json';
import KP from './kitchen-prices.json';
import { KINDS, layoutC, frontsC, autofillC } from './cabinet-calc.js';
import { NOTIFY_URL } from './notify.js';
import { show3d, hide3d, fromFront } from './cfg3d.js';
import { pdfFromCanvases } from './pdf-jpeg.js';
import { brandHeader } from './brand-pdf.js';

const $ = (id) => document.getElementById(id);
const tg = window.Telegram?.WebApp;
const inTg = !!tg?.initData;
if (tg) { try { tg.ready(); tg.expand(); } catch { /* поза Telegram */ } }

const KEY = 'm3-cabinet-1';
const DEFAULT = { v: 1, kind: 'chest', mount: 'legs', ...KINDS.chest.def, facade: 'kronospan', decor: 'k0110', cdecor: '', hardware: 'mid', drawers: 'dsp_ball', handles: 'handles', top: 'over', led: false, view: 'front' };
let S;
try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { S = null; }
if (!S || S.v !== 1 || !Array.isArray(S.sections) || !KINDS[S.kind]) { S = { ...DEFAULT }; S.sections = autofillC(S); }
if (!KP.facade[S.facade]) S.facade = 'kronospan';
if (!KP.drawers[S.drawers]) S.drawers = 'dsp_ball';
if (!KP.hardware[S.hardware]) S.hardware = 'mid';
if (!P.handles[S.handles]) S.handles = 'handles';
if (S.top !== 'in') S.top = 'over';
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* без сховища */ } };

const money = (n) => Math.round(n).toLocaleString('uk-UA').replace(/ /g, ' ');
const thousands = (r) => (r.high < 20000 ? `${money(r.low)}–${money(r.high)} грн` : `${money(r.low / 1000)}–${money(r.high / 1000)} тис. грн`);
const clamp = (v, a, b, d) => Math.min(b, Math.max(a, Math.round(+v || d)));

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

// ---------- Декори: фасади й корпус окремо ----------
const decorList = () => KP.decors[S.facade] || KP.decors.kronospan;
const decor = () => decorList().find((d) => d.k === S.decor) || decorList()[0];
const carcList = [...KP.decors.carcass, ...KP.decors.kronospan].filter((d, i, a) => a.findIndex((x) => x.k === d.k) === i);
const carcDecor = () => carcList.find((d) => d.k === S.cdecor) || carcList[0];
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
  .floor{stroke:#8d877c;stroke-width:5}.wallN{fill:#ece6dc}
  .back{fill:#f7f2ea}.pan{stroke:#6b5a43;stroke-width:3}.plinth{stroke:#6b5a43;stroke-width:3}.leg{fill:#3a3631}
  .drw{stroke:#6b5a43;stroke-width:3}.hdl{fill:#2b2b2b}.door{stroke:#6b5a43;stroke-width:3}
  .sink{fill:#fbfbfa;stroke:#a9a39a;stroke-width:4}.tap{fill:#b9bec3;stroke:#7d8287;stroke-width:3}
  .dim{stroke:#8a7f6c;stroke-width:3}.dt{font:600 46px Manrope,sans-serif;fill:#6b5a43;text-anchor:middle}
  .nb{fill:#a8834c;stroke:#fff;stroke-width:6}.nbt{font:800 56px Manrope,sans-serif;fill:#fff;text-anchor:middle;dominant-baseline:central}
  .ds{font:700 40px Manrope,sans-serif;fill:#2b2620;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#fff;stroke-width:9px;stroke-linejoin:round}
  .push{fill:none;stroke:#8a7f6c;stroke-width:3;stroke-dasharray:10 8}
</style>`;

/** Вид спереду: 'inside' — наповнення, 'front' — фасади. */
function draw(svg, view) {
  const c = S;
  const lay = layoutC(c);
  const out = [];
  const Y = (y) => -y;
  const rect = (x, y, w, h, cls, extra = '') => {
    out.push(`<rect x="${x}" y="${Y(y + h)}" width="${Math.max(0, w)}" height="${Math.max(0, h)}" class="${cls}"${extra}/>`);
    if (SINK) SINK.push({ x, y, w, h, cls, dz: Z3, mat: extra.includes(fd) ? 'f' : extra.includes(fc) ? 'c' : (extra.match(/fill:(#[0-9a-fA-F]{3,6})/) || [])[1] });
  };
  const line = (x1, y1, x2, y2, cls) => out.push(`<line x1="${x1}" y1="${Y(y1)}" x2="${x2}" y2="${Y(y2)}" class="${cls}"/>`);
  const text = (x, y, t, cls = 'dt', rot = false) => out.push(`<text x="${x}" y="${Y(y)}" class="${cls}"${rot ? ` transform="rotate(-90 ${x} ${Y(y)})"` : ''}>${t}</text>`);
  const id = `c${++svgSeq}`;
  let defs = '';
  const fillOf = (d, n) => {
    const u = tex(d);
    if (!u) return d.c;
    defs += `<pattern id="${id}${n}" patternUnits="userSpaceOnUse" width="300" height="300"><rect width="300" height="300" fill="${d.c}"/><image href="${u}" width="300" height="300" preserveAspectRatio="none"/></pattern>`;
    return `url(#${id}${n})`;
  };
  const fc = fillOf(carcDecor(), 'c'), fd = fillOf(decor(), 'd');
  const { W, H } = c;
  const { T, base, y0, y1, Wi } = lay;
  const wall = c.mount === 'wall';
  const sink = lay.bath ? 240 : 0;
  const m = Math.max(160, Math.round(Math.max(W, H) * 0.12));
  svg.setAttribute('viewBox', `${-m} ${-(H + sink + m)} ${W + 2.4 * m} ${H + sink + 2.6 * m}`);
  if (wall) rect(-m, -0.4 * m, W + 2.4 * m, H + sink + 1.2 * m, 'wallN');
  else line(-m * 0.8, 0, W + m * 1.4, 0, 'floor');
  const pan = (x, y, w, h, f = fc) => rect(x, y, w, h, 'pan', ` style="fill:${f}"`);
  // Опора
  if (c.mount === 'legs') { const lw = 40; for (const x of [40, W - 40 - lw, ...(W > 1000 ? [W / 2 - lw / 2] : [])]) rect(x, 0, lw, base, 'leg'); }
  if (c.mount === 'plinth') rect(T, 0, W - 2 * T, base, 'plinth', ` style="fill:${fc}"`);
  // Умивальник зверху (у ванній)
  if (lay.bath) {
    out.push(`<path d="M${-20},${Y(H)} h${W + 40} v${-40} q0,${-60} -60,${-60} h${-(W - 80)} q-60,0 -60,60 z" class="sink"/>`);
    rect(W / 2 - 20, H + 100, 40, 110, 'tap');
    rect(W / 2 - 20, H + 180, 110, 30, 'tap');
  }
  // Корпус
  const box = () => {
    const sh = lay.topOver ? lay.Hb - T : lay.Hb; // під накладною кришкою боковини нижчі
    pan(0, base, T, sh); pan(W - T, base, T, sh);
    pan(T, base, Wi, T);
    if (lay.topOver) rect(-4, H - T, W + 8, T, 'pan', ` style="fill:${fc}"`); // накладна кришка (ДСП корпусу)
    else pan(T, H - T, Wi, T); // дах (у ванній — царги під умивальник)
  };
  if (view === 'inside') {
    rect(T, y0, Wi, lay.zone, 'back');
    box();
    for (const x of lay.parts) pan(x, y0, T, lay.zone);
    for (const s of lay.sections) {
      for (const y of s.shelves) pan(s.x, y, s.w, T);
      for (const d of s.drawers) {
        const hb = Math.max(60, Math.min(200, d.h - 60));
        rect(s.x + 12, d.y + 15, s.w - 24, hb, 'drw', ` style="fill:${fc}"`);
      }
      const cy = y0 + lay.zone / 2;
      const r = Math.min(46, s.w / 4);
      out.push(`<circle cx="${s.x + s.w / 2}" cy="${Y(cy)}" r="${r}" class="nb"/><text x="${s.x + s.w / 2}" y="${Y(cy)}" class="nbt" style="font-size:${r * 1.2}px">${s.i + 1}</text>`);
    }
  } else {
    box();
    for (const s of lay.sections) if (s.type === 'open') { rect(s.x, y0, s.w, lay.zone, 'back'); for (const y of s.shelves) pan(s.x, y, s.w, T); }
    for (const x of lay.parts) pan(x, y0, T, lay.zone);
    const push = c.handles === 'push';
    for (const f of frontsC(c, lay)) {
      rect(f.x, f.y, f.w, f.h, 'door', ` style="fill:${fd}"`);
      if (push) { /* без ручок */ }
      else if (f.kind === 'drawer') { const hw = Math.min(160, f.w * 0.4); rect(f.x + f.w / 2 - hw / 2, f.y + f.h - Math.min(50, f.h * 0.3) - 10, hw, 10, 'hdl'); }
      // Відкидний (Blum HK-XS, відкривається вгору) — ручка внизу по центру
      else if (f.kind === 'flap') { const hw = Math.min(160, f.w * 0.4); rect(f.x + f.w / 2 - hw / 2, f.y + 30, hw, 10, 'hdl'); }
      // Двері тумби (низькі) — ручка вгорі, з боку, протилежного петлям
      else { const hh = Math.min(140, f.h * 0.35); const hx = f.right ? f.x + 30 : f.x + f.w - 40; rect(hx, f.y + f.h - hh - 30, 10, hh, 'hdl'); }
      const big = f.w > 160 && f.h > 90;
      if (big) text(f.x + f.w / 2, f.y + f.h / 2, `${Math.round(f.w)}×${Math.round(f.h)}`, 'ds', f.w < 260 && f.h > f.w);
    }
  }
  // Розміри: секції (знизу), ширина, висота праворуч, глибина
  const dimH = (a, b, y, t) => { line(a, y, b, y, 'dim'); line(a, y - 14, a, y + 14, 'dim'); line(b, y - 14, b, y + 14, 'dim'); text((a + b) / 2, y + 14, t); };
  const lo = wall ? -0.2 * m : 0;
  if (view === 'inside' && lay.sections.length > 1) for (const s of lay.sections) dimH(s.x, s.x + s.w, lo - 0.55 * m, Math.round(s.w));
  dimH(0, W, lo - 1.1 * m, W);
  line(W + 0.5 * m, 0, W + 0.5 * m, H, 'dim');
  text(W + 0.85 * m, H / 2, `${H}`, 'dt', true);
  text(W / 2, H + sink + 0.35 * m, `глибина ${c.D}`);
  out.unshift(`<defs>${defs}</defs>`);
  // Шрифти — під габарит: широка низька тумба не повинна мати дрібних підписів
  const fk = Math.max(1, Math.max(W, H + sink) / 1100);
  svg.innerHTML = STYLE.replace(/(\d+)px/g, (_, n) => `${Math.round(n * fk)}px`) + out.join('');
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
  if (v3) show3d($('scheme'), fromFront(capture('inside'), capture('front'), S.D), { c: carcDecor(), f: decor() }, { x: S.W, y: S.H, z: S.D + 50 });
  else hide3d();
  const fit = $('fit');
  const narrow = lay.sections.filter((s) => s.w < 200);
  const wide = lay.sections.find((s) => s.type !== 'open' && s.type !== 'door' && s.w > 1200);
  const lowDr = lay.sections.find((s) => s.drawers.length && s.drawers[0].h < 100);
  fit.className = 'k-fit' + (lay.over > 0 || narrow.length || wide || lowDr ? ' bad' : ' good');
  const sn = lay.sections.length;
  fit.textContent = lay.over > 0
    ? `Секції ширші за тумбу на ${lay.over} мм — зменште свою ширину`
    : narrow.length ? `Секція ${narrow[0].i + 1} вузька (${Math.round(narrow[0].w)} мм) — приберіть секцію або зменште інші`
      : wide ? `Секція ${wide.i + 1} широка для одного фасаду (${Math.round(wide.w)} мм) — розділіть на дві`
        : lowDr ? `У секції ${lowDr.i + 1} забагато шухляд для такої висоти — зменште кількість`
          : `${P.kinds[S.kind].name} ${S.W}×${S.H}×${S.D} · ${sn} ${sn === 1 ? 'секція' : sn < 5 ? 'секції' : 'секцій'} · ${frontsC(S, lay).length} фасад.`;
}

// ---------- Секції ----------
function rows() {
  const box = $('rows');
  box.innerHTML = '';
  const lay = layoutC(S);
  S.sections.forEach((s, i) => {
    const r = document.createElement('div');
    r.className = 'k-row';
    const idx = document.createElement('span');
    idx.className = 'k-idx';
    idx.textContent = String(i + 1);
    const type = document.createElement('select');
    type.setAttribute('aria-label', `Секція ${i + 1}: що всередині`);
    for (const [k, d] of Object.entries(P.sections)) type.add(new Option(d.name, k, false, k === s.type));
    type.onchange = () => { s.type = type.value; s.n = s.type === 'drawers' ? Math.min(6, Math.max(1, Math.round(lay.zone / 170))) : lay.zone > 380 ? 1 : 0; render(); };
    const w = document.createElement('input');
    w.type = 'number';
    w.inputMode = 'numeric';
    w.min = '150';
    w.max = '1500';
    w.step = '10';
    w.placeholder = `${Math.round(lay.sections[i]?.w || 0)}`;
    w.value = s.w > 0 ? s.w : '';
    w.title = 'Ширина секції, мм (порожньо — авто)';
    w.setAttribute('aria-label', `Секція ${i + 1}: ширина, мм (порожньо — авто)`);
    w.onchange = () => { const v = Math.round(+w.value || 0); s.w = v >= 150 ? Math.min(1500, v) : 0; render(); };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'k-del';
    del.textContent = '×';
    del.setAttribute('aria-label', `Прибрати секцію ${i + 1}`);
    del.disabled = S.sections.length <= 1;
    del.onclick = () => { S.sections.splice(i, 1); render(); };
    r.append(idx, type, w, del);
    // Кількість: шухляд (1–6) або полиць (0–4) — списком, бо числове поле на телефоні незручне
    const n = document.createElement('select');
    n.className = 'k-dr';
    n.setAttribute('aria-label', `Секція ${i + 1}: кількість`);
    const cur = lay.sections[i]?.n ?? 0;
    if (s.type === 'drawers') for (let k = 1; k <= 6; k++) n.add(new Option(`${k} ${k === 1 ? 'шухляда' : k < 5 ? 'шухляди' : 'шухляд'}`, k, false, k === cur));
    else for (let k = 0; k <= 4; k++) n.add(new Option(k ? `${k} ${k === 1 ? 'полиця' : 'полиці'} всередині` : 'Без полиць', k, false, k === cur));
    n.onchange = () => { s.n = +n.value; render(); };
    r.append(n);
    if (s.type === 'door') {
      const dr = document.createElement('select');
      dr.className = 'k-dr';
      dr.setAttribute('aria-label', `Секція ${i + 1}: двері`);
      const auto = (lay.sections[i]?.w || 0) > 600 ? '2 двері' : '1 двері';
      for (const [k, t] of [['', `Двері: авто (${auto})`], ['L', '1 двері, петлі зліва'], ['R', '1 двері, петлі справа'], ['2', '2 двері']]) dr.add(new Option(t, k, false, k === (s.dr || '')));
      dr.onchange = () => { s.dr = dr.value; render(); };
      r.append(dr);
    }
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
  kind: S.kind, mount: S.mount, W: S.W, H: S.H, D: S.D, sections: S.sections, facade: S.facade, hardware: S.hardware, drawers: S.drawers, handles: S.handles, top: S.top, led: S.led,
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
      ? `Це безкоштовний прорахунок тумби ${st.free - st.left + 1} з ${st.free}. Ціна буде відкрита 1 годину — можна міняти тумбу й дивитися, як змінюється ціна. Далі кожен прорахунок — ${st.price} грн. Рахуємо?`
      : 'Використати оплачений прорахунок? Ціна буде відкрита 1 годину.';
    if (!await ask(t)) return;
  }
  const key = JSON.stringify(cfgOf());
  Q.busy = true;
  Q.err = '';
  gate();
  try {
    const r = await api('/cprice', { action: 'price', start, cfg: cfgOf() });
    takeStatus(r);
    if (r.ok) Q.res = r; else { Q.err = r.error; if (r.error !== 'empty') Q.res = null; }
  } catch { Q.err = 'net'; }
  Q.key = key;
  Q.busy = false;
  render();
}
async function loadStatus() {
  try { const r = await api('/cprice', { action: 'status' }); takeStatus(r); Q.err = r.ok ? '' : r.error; } catch { Q.err = 'net'; }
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
      try { const r = await api('/cprice', { action: 'contact', contact: resp.response }); takeStatus(r); render(); } catch { /* перевіримо нижче */ }
    }
    if (!Q.st?.phone) pollStatus((st) => !!st.phone, 40, 2500);
  });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && inTg && !Q.busy) loadStatus(); });
async function pay() {
  Q.busy = true;
  gate();
  let r = null;
  try { r = await api('/cprice', { action: 'pay' }); takeStatus(r); } catch { /* мережа */ }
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
  const ERR = { calc: 'Не вдалося порахувати цю тумбу — напишіть менеджеру @turok_yura.', net: 'Немає зв\x27язку з сервером — спробуйте ще раз.', empty: 'Додайте хоча б одну секцію.', locked: 'Час прорахунку минув — натисніть «Дізнатися ціну».', big: 'Забагато даних — приберіть кілька секцій.', tg: 'Відкрийте конструктор кнопкою в боті.' };
  const errT = inTg && st && Q.err && !/^(pay|phone|contact)$/.test(Q.err) && !shown() ? `⚠️ ${ERR[Q.err] || `Помилка: ${Q.err}`} ` : '';
  lim.textContent = errT + (!inTg
    ? `Ціну рахуємо в Telegram-боті М3: підтвердіть номер, і перші 2 прорахунки тумб — безкоштовно.`
    : st && st.phone && !st.left && !active() && st.credits > 0
      ? 'Оплату підтверджено ✅ Натисніть «Дізнатися ціну» — ціна відкриється на 1 годину.'
    : st && st.phone && !st.left && !active() && st.pending
      ? 'Реквізити надіслано в чат з ботом. Щойно менеджер підтвердить оплату — ціна відкриється тут.'
    : st && st.phone && !st.left && !active()
      ? `Безкоштовні прорахунки тумб (${free}) використано. Наступний — ${cost} грн: натисніть «Ціна · ${cost} грн», реквізити прийдуть у чат з ботом.`
      : `⚠️ ${free} прорахунки тумб безкоштовно, далі — ${cost} грн за прорахунок. Кожен відкриває ціну на 1 годину: за цей час можна міняти тумбу скільки завгодно.${st && st.phone && st.left < free ? ` Залишилось безкоштовних: ${st.left}.` : ''}`);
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
  let y = await brandHeader(x, W, M, `Прорахунок: ${P.kinds[S.kind].name.toLowerCase()}`, [new Date().toLocaleDateString('uk-UA'), Q.st?.phone]);
  // Наповнення і двері поруч
  const colW = (W - 2 * M - 30) / 2, maxH = 560;
  let hMax = 0;
  for (const [k, view] of ['inside', 'front'].entries()) {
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
    const r = await fetch(`${NOTIFY_URL}/cpdf`, { method: 'POST', body: new Blob([head, pdf]) }).then((z) => z.json());
    say(r.ok ? 'PDF надіслали вам у чат з ботом 📄' : r.error === 'often' ? 'PDF уже надіслано — спробуйте за хвилину.' : r.error === 'locked' ? 'Час прорахунку минув — зробіть новий.' : 'Не вдалося надіслати PDF.');
  } catch { say('Не вдалося зробити PDF.'); }
  b.disabled = false;
  b.textContent = '📄 Отримати PDF з ціною і схемою';
};

// ---------- Рендер ----------
function render() {
  const K = KINDS[S.kind];
  if (!K.mounts.includes(S.mount)) S.mount = K.mounts[0];
  S.W = clamp(S.W, K.W[0], K.W[1], K.def.W);
  S.H = clamp(S.H, K.H[0], K.H[1], K.def.H);
  S.D = clamp(S.D, K.D[0], K.D[1], K.def.D);
  chips($('view'), [['front', 'Фасади'], ['inside', 'Наповнення'], ['3d', '3D']], () => S.view, (k) => { S.view = k; });
  chips($('kind'), Object.entries(P.kinds).map(([k, v]) => [k, v.name]), () => S.kind, (k) => {
    if (S.kind === k) return;
    S.kind = k;
    Object.assign(S, KINDS[k].def);
    S.mount = KINDS[k].mounts[0];
    S.sections = autofillC(S);
  });
  $('kind-hint').textContent = P.kinds[S.kind].hint;
  chips($('mount'), K.mounts.map((k) => [k, P.mounts[k].name]), () => S.mount, (k) => { S.mount = k; });
  $('top').hidden = S.kind === 'bath';
  chips($('top'), [['over', 'Кришка накладна'], ['in', 'Фасади на всю висоту']], () => S.top, (k) => { S.top = k; });
  for (const k of ['W', 'H', 'D']) { const el = $(k); el.min = K[k][0]; el.max = K[k][1]; if (document.activeElement !== el) el.value = S[k]; }
  $('dims-hint').textContent = `Ширина ${K.W[0]}–${K.W[1]}, висота ${K.H[0]}–${K.H[1]}${S.mount === 'legs' ? ' (разом з ніжками 100 мм)' : S.mount === 'plinth' ? ' (разом з цоколем 80 мм)' : ''}, глибина ${K.D[0]}–${K.D[1]} мм.`;
  $('led').checked = !!S.led;
  $('led-cap').textContent = S.kind === 'bath' || S.mount === 'wall' ? 'LED-підсвітка знизу (м\'яке світло на стіну чи підлогу)' : 'LED-підсвітка';
  rows();
  const lay = layoutC(S);
  const hasDr = lay.sections.some((s) => s.drawers.length);
  const hasDoor = lay.sections.some((s) => s.type === 'door' || s.type === 'flap');
  chips($('facade'), Object.entries(KP.facade).map(([k, v]) => [k, v.name, chipSub('facade', k)]), () => S.facade, (k) => { S.facade = k; });
  if (!decorList().some((d) => d.k === S.decor)) S.decor = decorList()[0].k;
  swatches($('decor'), decorList(), () => S.decor, (k) => { S.decor = k; });
  $('decor-name').textContent = `· ${decor().name}`;
  $('decor-note').hidden = !/^mdf_paint/.test(S.facade);
  if (!S.cdecor) S.cdecor = carcList[0].k;
  swatches($('cdecor'), carcList, () => carcDecor().k, (k) => { S.cdecor = k; });
  $('cdecor-name').textContent = `· ${carcDecor().name}`;
  chips($('handles'), Object.entries(P.handles).map(([k, v]) => [k, v.name, chipSub('handles', k)]), () => S.handles, (k) => { S.handles = k; });
  $('drawers-box').hidden = !hasDr;
  chips($('drawers'), Object.entries(KP.drawers).map(([k, v]) => [k, v.name, chipSub('drawers', k)]), () => S.drawers, (k) => { S.drawers = k; });
  $('hardware-box').hidden = !hasDoor;
  chips($('hardware'), Object.entries(KP.hardware).map(([k, v]) => [k, v.name, chipSub('hardware', k)]), () => S.hardware, (k) => { S.hardware = k; });
  scheme();
  price();
  save();
}

for (const k of ['W', 'H', 'D']) $(k).onchange = () => { S[k] = +$(k).value; render(); };
$('led').onchange = () => { S.led = $('led').checked; render(); };
$('auto').onclick = () => {
  if (S.sections.length && !confirm('Замінити секції автоматичним набором під розмір?')) return;
  S.sections = autofillC(S);
  render();
};
$('add').onclick = () => { if (S.sections.length >= 6) return; S.sections.push({ type: 'drawers', w: 0, n: Math.min(6, Math.max(1, Math.round(layoutC(S).zone / 170))) }); render(); };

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
    if (!st.phone) { if (await ask('Ціну тумби можна побачити одразу тут — безкоштовно. Для цього підтвердіть номер телефону. Показати ціну?')) { askPhone(); return; } }
    else if (active()) { quote(); return; }
    else if (st.left > 0 || st.credits > 0) {
      if (await ask(`Ціну цієї тумби можна побачити одразу — ${st.left > 0 ? `безкоштовно (${st.free - st.left + 1} з ${st.free})` : 'прорахунок уже оплачено'}. Ціна буде відкрита 1 годину, можна міняти тумбу. Показати ціну зараз?`)) { quote(true, true); return; }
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
  const lay = layoutC(S);
  const fr = frontsC(S, lay);
  const hasDr = lay.sections.some((s) => s.drawers.length);
  const hasDoor = lay.sections.some((s) => s.type === 'door' || s.type === 'flap');
  const secT = (s) => (s.type === 'drawers' ? `${s.n} шухл.` : `${P.sections[s.type].name.toLowerCase()}${s.n ? `, ${s.n} пол.` : ''}`);
  return [
    `${P.kinds[S.kind].name}, ${P.mounts[S.mount].name.toLowerCase()}: ${S.W}×${S.H}×${S.D} мм${S.kind === 'bath' ? '' : S.top === 'in' ? ', фасади на всю висоту' : ', кришка накладна'}`,
    `Секції: ${lay.sections.map((s) => `${s.i + 1} ${secT(s)} ${Math.round(s.w)}${S.sections[s.i].w > 0 ? '*' : ''}`).join(', ')}`,
    `Фасади: ${fr.length} шт, ${KP.facade[S.facade]?.name}, ${decor().name} · корпус: ${carcDecor().name}`,
    [P.handles[S.handles].name, hasDr ? `шухляди: ${KP.drawers[S.drawers]?.name}` : '', hasDoor ? `петлі: ${KP.hardware[S.hardware]?.name}` : '', S.led ? 'LED-підсвітка' : ''].filter(Boolean).join(' · '),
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
        product: 'c',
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
document.addEventListener('focusin', (e) => { if (numInp(e.target)) schemeCard.classList.add('typing'); });
document.addEventListener('focusout', (e) => { if (numInp(e.target)) schemeCard.classList.remove('typing'); });
// «Готово» над схемою: pointerdown без фокусу, щоб поле не втрачало значення до blur
$('done').addEventListener('pointerdown', (e) => e.preventDefault());
$('done').onclick = () => { if (numInp(document.activeElement)) document.activeElement.blur(); };


// Лічильник відвідувачів за день (без особистих даних)
if (NOTIFY_URL) fetch(`${NOTIFY_URL}/kvisit`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ initData: tg?.initData || '', product: 'c' }), keepalive: true }).catch(() => {});
