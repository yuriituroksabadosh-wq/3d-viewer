// Конструктор кухні: клієнт збирає кухню з модулів, бачить орієнтовну ціну й надсилає заявку менеджеру в бот.
import P from './kitchen-prices.json';
import { estimate, autofill, frontsOf } from './kitchen-calc.js';
import { NOTIFY_URL } from './notify.js';

const $ = (id) => document.getElementById(id);
const tg = window.Telegram?.WebApp;
const inTg = !!tg?.initData;
if (tg) { try { tg.ready(); tg.expand(); } catch { /* поза Telegram */ } }

const SHAPES = { line: { name: 'Пряма', walls: 1 }, corner: { name: 'Кутова', walls: 2 }, u: { name: 'П-подібна', walls: 3 } };
const ROWS = { lower: 'Нижні', upper: 'Верхні', tall: 'Пенали' };
const KEY = 'm3-kitchen';

const DEFAULT = {
  shape: 'line', walls: [3000, 1800, 1800], fridge: true, upperH: 720,
  facade: 'dsp', handles: 'gola', worktop: 'dsp38', hardware: 'blum', options: { led: true, drying: true, apron: false },
};
let S;
try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { S = null; }
if (!S || !Array.isArray(S.lower)) S = { ...DEFAULT, ...autofill([DEFAULT.walls[0]], P, { fridge: true }) };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* без сховища */ } };

const money = (n) => Math.round(n).toLocaleString('uk-UA').replace(/ /g, ' ');
const thousands = (r) => `${money(r.low / 1000)}–${money(r.high / 1000)} тис. грн`; // коротко для вузького екрана
const wallsUsed = () => S.walls.slice(0, SHAPES[S.shape].walls).map((w) => Math.max(0, +w || 0));
const widthsFor = (row, type) => P[row][type]?.widths || (row === 'tall' ? [450, 600] : P.widths);

// ---------- Вибір-«чипи» ----------
function chips(el, items, get, set) {
  el.innerHTML = '';
  for (const [key, label] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'k-chip';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(String(get()) === String(key)));
    b.textContent = label;
    b.onclick = () => { set(key); render(); };
    el.append(b);
  }
}

// ---------- Ряди модулів ----------
function rowList(row) {
  const box = $(`row-${row}`);
  box.innerHTML = '';
  const list = S[row];
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'k-empty';
    p.textContent = row === 'tall' ? 'Без пеналів' : 'Модулів поки немає';
    box.append(p);
    return;
  }
  list.forEach((m, i) => {
    const r = document.createElement('div');
    r.className = 'k-row';
    const idx = document.createElement('span');
    idx.className = 'k-idx';
    idx.textContent = `${row === 'upper' ? 'В' : row === 'tall' ? 'П' : 'Н'}${i + 1}`;
    const type = document.createElement('select');
    type.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: тип`);
    for (const [k, d] of Object.entries(P[row])) type.add(new Option(d.name, k, false, k === m.type));
    type.onchange = () => {
      m.type = type.value;
      const ws = widthsFor(row, m.type);
      if (!ws.includes(m.w)) m.w = ws.reduce((a, b) => (Math.abs(b - m.w) < Math.abs(a - m.w) ? b : a), ws[0]);
      render();
    };
    const w = document.createElement('select');
    w.setAttribute('aria-label', `${ROWS[row]} модуль ${i + 1}: ширина`);
    const ws = widthsFor(row, m.type);
    if (!ws.includes(m.w)) ws.push(m.w);
    for (const v of ws.sort((a, b) => a - b)) w.add(new Option(`${v} мм`, v, false, v === m.w));
    w.onchange = () => { m.w = +w.value; render(); };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'k-del';
    del.textContent = '×';
    del.setAttribute('aria-label', `Прибрати ${ROWS[row].toLowerCase()} модуль ${i + 1}`);
    del.onclick = () => { list.splice(i, 1); render(); };
    r.append(idx, type, w, del);
    box.append(r);
  });
}

// ---------- Схема спереду (розгорнуто: пенали, низ, верх над низом) ----------
function scheme() {
  const svg = $('scheme');
  const plinth = P.plinth, lowH = 720, top = 38;
  const lowTop = plinth + lowH + top;
  const upBottom = lowTop + 600;
  const upH = +S.upperH;
  const tallH = Math.max(2100, upBottom + upH - plinth);
  const wallLen = wallsUsed().reduce((a, b) => a + b, 0);
  const tallLen = S.tall.reduce((a, m) => a + m.w, 0);
  const lowLen = S.lower.reduce((a, m) => a + m.w, 0);
  const W = Math.max(wallLen, tallLen + lowLen, 1200) + 120;
  const H = upBottom + upH + 140;
  svg.setAttribute('viewBox', `-60 ${-H + 60} ${W} ${H}`);
  const y = (v) => -v; // вгору
  const out = [];
  const rect = (x, y0, w, h, cls, extra = '') => out.push(`<rect x="${x}" y="${y(y0 + h)}" width="${w}" height="${h}" class="${cls}" ${extra}/>`);
  const line = (x1, y1, x2, y2, cls) => out.push(`<line x1="${x1}" y1="${y(y1)}" x2="${x2}" y2="${y(y2)}" class="${cls}"/>`);
  // Стіни
  line(-40, 0, W - 80, 0, 'floor');
  let wx = 0;
  wallsUsed().forEach((len, i) => {
    rect(wx, 0, len, upBottom + upH + 40, 'wall');
    if (i) line(wx, 0, wx, upBottom + upH + 40, 'corner');
    wx += len;
  });
  const front = (x, y0, w, h, n, horiz) => {
    rect(x + 3, y0 + 3, w - 6, h - 6, 'front');
    for (let k = 1; k < n; k++) {
      if (horiz) line(x + 3, y0 + (h * k) / n, x + w - 3, y0 + (h * k) / n, 'split');
      else line(x + (w * k) / n, y0 + 3, x + (w * k) / n, y0 + h - 3, 'split');
    }
  };
  let x = 0;
  for (const m of S.tall) {
    rect(x, plinth, m.w, tallH, 'body');
    if (m.type === 'tech') {
      front(x, plinth, m.w, tallH * 0.38, 1);
      rect(x + 20, plinth + tallH * 0.4, m.w - 40, 560, 'appl');
      rect(x + 20, plinth + tallH * 0.4 + 580, m.w - 40, 380, 'appl');
      front(x, plinth + tallH * 0.4 + 980, m.w, tallH - tallH * 0.4 - 980, 1);
    } else front(x, plinth, m.w, tallH, frontsOf(P.tall[m.type] || {}, m.w), true);
    x += m.w;
  }
  const lowX = x;
  for (const m of S.lower) {
    rect(x, plinth, m.w, lowH, 'body');
    if (m.type === 'drawers') front(x, plinth, m.w, lowH, 3, true);
    else if (m.type === 'oven') { rect(x + 20, plinth + 160, m.w - 40, lowH - 200, 'appl'); front(x, plinth, m.w, 150, 1); }
    else if (m.type === 'dish') front(x, plinth, m.w, lowH, 1);
    else front(x, plinth, m.w, lowH, frontsOf(P.lower[m.type] || {}, m.w));
    x += m.w;
  }
  if (S.lower.length) rect(lowX - 10, plinth + lowH, x - lowX + 20, top, 'top');
  let ux = lowX;
  for (const m of S.upper) {
    rect(ux, upBottom, m.w, upH, m.type === 'shelf' ? 'shelf' : 'body');
    if (m.type === 'hood') { front(ux, upBottom + upH * 0.45, m.w, upH * 0.55, 1); out.push(`<path d="M${ux + m.w * 0.2},${y(upBottom)}L${ux + m.w * 0.8},${y(upBottom)}L${ux + m.w * 0.65},${y(upBottom + upH * 0.42)}L${ux + m.w * 0.35},${y(upBottom + upH * 0.42)}Z" class="appl"/>`); }
    else if (m.type === 'lift') front(ux, upBottom, m.w, upH, 1);
    else if (m.type !== 'shelf') front(ux, upBottom, m.w, upH, frontsOf(P.upper[m.type] || {}, m.w));
    else for (let k = 1; k < 3; k++) line(ux + 6, upBottom + (upH * k) / 3, ux + m.w - 6, upBottom + (upH * k) / 3, 'split');
    ux += m.w;
  }
  svg.innerHTML = `<style>
    .floor{stroke:#8d877c;stroke-width:8}.wall{fill:#f7f4ef;stroke:#d8d1c4;stroke-width:4;stroke-dasharray:24 16}
    .corner{stroke:#b9b0a1;stroke-width:6;stroke-dasharray:30 20}.body{fill:#e9dfcf;stroke:#6b5a43;stroke-width:6}
    .front{fill:#d9c6a6;stroke:#6b5a43;stroke-width:3}.split{stroke:#6b5a43;stroke-width:4}
    .appl{fill:#3a3a3a;stroke:#222;stroke-width:3}.top{fill:#b8b1a6;stroke:#6b6357;stroke-width:4}
    .shelf{fill:#efe7da;stroke:#6b5a43;stroke-width:6}</style>${out.join('')}`;
  // Чи влазить
  const fit = $('fit');
  const used = tallLen + lowLen;
  const free = wallLen - used;
  fit.className = 'k-fit' + (free < 0 ? ' bad' : free <= 300 ? ' good' : '');
  fit.textContent = free < 0
    ? `Не влазить: модулі на ${-free} мм довші за стіни (${used} з ${wallLen} мм)`
    : `Низ і пенали: ${used} з ${wallLen} мм${free ? ` · вільно ${free} мм` : ' · рівно в розмір'}`;
}

// ---------- Ціна ----------
function price() {
  const r = estimate(S, P);
  $('price').textContent = r.total ? thousands(r) : '—';
  const box = $('lines');
  box.innerHTML = '';
  for (const l of r.lines) {
    const d = document.createElement('div');
    d.className = 'k-line';
    d.innerHTML = `<span></span><b>~ ${money(Math.round(l.sum / 100) * 100)} грн</b>`;
    d.firstChild.textContent = l.name;
    box.append(d);
  }
  return r;
}

function render() {
  chips($('shape'), Object.entries(SHAPES).map(([k, v]) => [k, v.name]), () => S.shape, (k) => { S.shape = k; });
  const walls = $('walls');
  const n = SHAPES[S.shape].walls;
  if (walls.children.length !== n) {
    walls.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const l = document.createElement('label');
      l.textContent = n === 1 ? 'Довжина стіни, мм' : `Стіна ${i + 1}, мм`;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.inputMode = 'numeric';
      inp.min = '600';
      inp.max = '9000';
      inp.step = '50';
      inp.value = S.walls[i];
      inp.oninput = () => { S.walls[i] = Math.min(9000, Math.max(0, +inp.value || 0)); scheme(); save(); };
      l.append(inp);
      walls.append(l);
    }
  }
  $('fridge').checked = !!S.fridge;
  chips($('upperH'), Object.keys(P.upperHeight).map((h) => [h, `Висота ${h}`]), () => S.upperH, (k) => { S.upperH = +k; });
  for (const row of Object.keys(ROWS)) rowList(row);
  for (const k of ['facade', 'handles', 'worktop', 'hardware']) chips($(k), Object.entries(P[k]).map(([kk, v]) => [kk, v.name]), () => S[k], (v) => { S[k] = v; });
  const opts = $('options');
  opts.innerHTML = '';
  for (const [k, o] of Object.entries(P.options)) {
    const l = document.createElement('label');
    l.className = 'k-check';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = !!S.options[k];
    inp.onchange = () => { S.options[k] = inp.checked; price(); save(); };
    const t = document.createElement('span');
    t.textContent = o.name;
    const em = document.createElement('em');
    em.textContent = o.perM ? `${money(o.perM)} грн/м` : `${money(o.price)} грн`;
    l.append(inp, t, em);
    opts.append(l);
  }
  scheme();
  price();
  save();
}

$('fridge').onchange = () => { S.fridge = $('fridge').checked; save(); };
$('auto').onclick = () => {
  if ((S.lower.length || S.upper.length) && !confirm('Замінити поточні модулі автоматичним набором?')) return;
  Object.assign(S, autofill(wallsUsed(), P, { fridge: S.fridge }));
  render();
};
document.querySelectorAll('.k-add').forEach((b) => {
  b.onclick = () => {
    const row = b.dataset.row;
    const type = Object.keys(P[row])[0];
    S[row].push({ type, w: row === 'lower' || row === 'upper' ? 600 : 600 });
    render();
  };
});

// ---------- Заявка ----------
const sheet = $('sheet');
const form = $('form');
const msg = $('form-msg');
if (inTg) {
  const u = tg.initDataUnsafe?.user;
  if (u) form.name.value = [u.first_name, u.last_name].filter(Boolean).join(' ');
  $('phone-wrap').firstChild.textContent = 'Телефон (необов\'язково — менеджер напише в Telegram)';
}
$('send').onclick = () => {
  const r = estimate(S, P);
  if (!r.total) { alert('Додайте хоча б один модуль.'); return; }
  $('sheet-sum').textContent = `Орієнтовно ${thousands(r)}`;
  msg.textContent = '';
  msg.className = 'k-msg';
  sheet.hidden = false;
  form.name.focus();
};
$('sheet-close').onclick = () => { sheet.hidden = true; };
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet.hidden = true; });

function summaryLines(r) {
  const list = (row) => S[row].map((m) => `${P[row][m.type]?.name || m.type} ${m.w}`).join(', ') || '—';
  const on = Object.entries(S.options).filter(([k, v]) => v && P.options[k]).map(([k]) => P.options[k].name);
  return [
    `Форма: ${SHAPES[S.shape].name.toLowerCase()}, стіни ${wallsUsed().join(' + ')} мм`,
    `Низ: ${list('lower')}`,
    `Верх (висота ${S.upperH}): ${list('upper')}`,
    `Пенали: ${list('tall')}`,
    `Фасади: ${P.facade[S.facade]?.name} · Ручки: ${P.handles[S.handles]?.name}`,
    `Стільниця: ${P.worktop[S.worktop]?.name} · Фурнітура: ${P.hardware[S.hardware]?.name}`,
    on.length ? `Додатково: ${on.join(', ')}` : '',
    `Зайнято: ${S.tall.reduce((a, m) => a + m.w, 0) + S.lower.reduce((a, m) => a + m.w, 0)} мм з ${wallsUsed().reduce((a, b) => a + b, 0)}`,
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
  const r = estimate(S, P);
  const btn = $('form-send');
  btn.disabled = true;
  msg.textContent = 'Надсилаємо…';
  msg.className = 'k-msg';
  try {
    const res = await fetch(`${NOTIFY_URL}/kitchen`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        initData: inTg ? tg.initData : '',
        name: form.name.value.trim(),
        phone,
        comment: form.comment.value.trim(),
        total: `${money(r.low)} – ${money(r.high)} грн`,
        lines: summaryLines(r),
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
      ? 'Заявку вже надіслано. Спробуйте ще раз за хвилину.'
      : 'Не вдалося надіслати. Перевірте інтернет або напишіть менеджеру @turok_yura.';
    msg.className = 'k-msg err';
    btn.disabled = false;
  }
};

render();
