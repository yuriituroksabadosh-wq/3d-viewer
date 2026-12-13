import { drawerPrice } from './drawer-price.js';
// Розрахунок шафи (купе або розпашна, окремо стояча або в нішу) — спільний для сторінки (схема) і воркера (ціна).
// Розміри в мм. Осі: x — ширина зліва направо, y — висота від підлоги.
// Габарит W×H — загальний: разом з обрамленням (зліва, справа, зверху) і фасадними боковинами.
// Антресоль — окремий модуль зверху основного корпусу, зі своїми дверима.

const T = 18; // ДСП корпусу
const PLINTH = 70; // цоколь
const SH_STEP = 350; // крок полиць
export const DOOR_MAX = 700; // максимальна ширина фасаду розпашної
const SH_MIN = 180; // мінімальний проміжок між полицями, коли кількість задає клієнт
export const SH_TYPES = ['shelves', 'open', 'rodShelves', 'drawers']; // секції, де можна змінити кількість полиць
const RETURN = 100; // заворот планки обрамлення для кріплення
const STIFF_W = 1000; // ширша секція — полиці з планкою жорсткості спереду
const STIFF_H = 70;
const SHEET_L = 2770; // лист ДСП 2800, чистого після обрізки — 2770: найдовша деталь
export const MOD_MAX = 1500; // модуль (корпус) не ширший за 1500 з боковинами: ширшу шафу ділимо на модулі (2000 → 2×1000)
const MOD_IN = MOD_MAX - 2 * T; // всередині модуля

/** Висота антресолі: число (0 / 350 / 450 / 600); стара галочка true = 450. */
const antOf = (c) => { const v = typeof c.antresol === 'number' ? c.antresol : c.antresol ? 450 : 0; return v > 0 ? Math.min(800, Math.max(300, v)) : 0; };
/** Ширина обрамлення: 18 — панель 18 мм на всю глибину; планка — від 70 мм. */
const frameOf = (c) => (c.frame === 'f18' ? 18 : c.frame === 'f70' ? Math.max(70, Math.round(+c.frameW || 70)) : 0);

/** Розклад шафи: модулі, секції, полиці, штанги, шухляди. Спільний для схеми й ціни. */
export function layoutW(c) {
  const kupe = c.type === 'kupe';
  const fw = frameOf(c);
  const sf = c.sidesF ? T : 0; // накладні фасадні боковини
  const sides = c.mount !== 'niche' || fw > 0 || sf > 0; // свої боковини корпусу (у ніші без обрамлення — стіни)
  const back = c.mount !== 'niche'; // задня стінка ХДФ (у ніші — стіна)
  const bx0 = fw + sf; // ліва грань корпусу
  const BW = c.W - 2 * bx0; // ширина корпусу
  const topY = c.H - fw; // верх модулів (під верхньою планкою)
  const antH = Math.min(800, antOf(c));
  const mainTop = topY - antH; // верх основного корпусу
  const ix0 = bx0 + (sides ? T : 0); // ліва грань внутрішнього простору
  const Wi = BW - (sides ? 2 * T : 0);
  const y0 = PLINTH + T; // верх дна
  const y1 = mainTop - T; // низ даху основного корпусу
  const Hi = y1 - y0;
  const D = c.D;
  const Dsh = kupe ? D - 100 : D - 20; // глибина полиць (у купе — мінус зона дверей)
  const secs = c.sections || [];
  const n = Math.max(1, secs.length);
  // Ширини: задані вручну лишаються, решту ділимо порівну. Модуль — до 1500 мм (як роблять у цеху: 2000 → 2 модулі по 1000),
  // тож широку шафу ділимо на модулі по перегородках — на стику дві боковини (2×18) замість перегородки.
  // s.w — ширина секції з боковинами, як її ввів клієнт (своя боковина на краю / стику — 18, перегородка — навпіл).
  // Тож коли переїжджає стик модулів, задане число не змінюється — змінюється лише чиста ширина всередині.
  const edge = sides ? T : 0;
  const autoN = secs.filter((s) => !(s.w > 0)).length;
  let joints = new Set(), clear = 0, ws = [];
  for (let it = 0; it < 4; it++) {
    clear = Wi - (n - 1) * T - joints.size * T;
    const share = (i) => (i === 0 ? edge : joints.has(i - 1) ? T : T / 2) + (i === n - 1 ? edge : joints.has(i) ? T : T / 2);
    const fixedSum = secs.reduce((a, s, i) => a + (s.w > 0 ? s.w - share(i) : 0), 0);
    const autoW = autoN ? (clear - fixedSum) / autoN : 0;
    ws = secs.map((s, i) => (s.w > 0 ? s.w - share(i) : autoW));
    // Задані вручну ширини не підганяємо (сусіди самі не роздуваються): не влазить чи лишився зазор — лише червона мітка
    // Скільки модулів треба (жадібно), потім стики ставимо на перегородки, найближчі до рівного поділу
    let nj = new Set(), run = 0;
    ws.forEach((w, i) => { if (i > 0 && run + T + w > MOD_IN) { nj.add(i - 1); run = w; } else run += (i > 0 ? T : 0) + w; });
    if (nj.size) {
      const m = nj.size + 1, ends = [];
      let acc = 0;
      ws.forEach((w, i) => { acc += w + (i ? T : 0); ends.push(acc); }); // права грань секції i від ix0
      const bal = new Set();
      for (let k = 1; k < m; k++) {
        const target = (acc * k) / m;
        let best = -1;
        ends.slice(0, -1).forEach((e, i) => { if (!bal.has(i) && (best < 0 || Math.abs(e - target) < Math.abs(ends[best] - target))) best = i; });
        if (best >= 0) bal.add(best);
      }
      const cut = [...bal].sort((p, q) => p - q);
      let ok = cut.length === m - 1, from = 0;
      for (const j of [...cut, ws.length - 1]) { if (ends[j] - from > MOD_IN) ok = false; from = ends[j] + T; }
      if (ok) nj = new Set(cut);
    }
    if ([...nj].join() === [...joints].join()) break;
    joints = nj;
  }
  const over = Math.round(ws.reduce((a, w) => a + w, 0) - clear);
  const gap = !autoN && over < 0 ? -over : 0; // усі задані вручну й не заповнюють шафу
  const tooLong = ws.some((w) => w > MOD_IN); // секція ширша за модуль 1500 — треба ще секцію
  let x = ix0;
  const out = secs.map((s, i) => {
    const w = Math.max(0, ws[i]);
    const top = y1;
    const zone = top - y0;
    const sec = { i, type: s.type, open: s.type === 'open', dr: s.dr || '', x, w, shelves: [], rods: [], drawers: [] };
    const shelf = (y) => sec.shelves.push(Math.round(y));
    const rod = (y) => sec.rods.push(Math.round(y));
    const nSh = Number.isFinite(s.sh) ? s.sh : null; // кількість полиць від клієнта (null — авто)
    const evenShelves = (from, to) => {
      if (nSh != null) { const k = Math.max(0, Math.min(nSh, Math.floor((to - from) / SH_MIN) - 1)); for (let j = 1; j <= k; j++) shelf(from + ((to - from) * j) / (k + 1)); return; }
      const k = Math.max(1, Math.floor((to - from) / SH_STEP)); for (let j = 1; j <= k; j++) { const y = from + ((to - from) * j) / (k + 1); if (to - y > 120) shelf(y); }
    };
    const hat = (h) => { const ys = top - Math.min(h, zone * 0.2); shelf(ys); return ys; }; // полиця для шапок над штангою
    if (s.type === 'shelves' || s.type === 'open') evenShelves(y0, top); // open — відкриті полиці, без дверей
    else if (s.type === 'rod') { const ys = hat(400); rod(ys - 70); }
    else if (s.type === 'rod2') { const ys = hat(350); rod(ys - 70); const ym = y0 + (ys - y0) / 2; shelf(ym); rod(ym - 70); }
    else if (s.type === 'rodShelves') { const ys = hat(350); rod(ys - 70); const yb = Math.max(y0 + 700, ys - 1100); shelf(yb); evenShelves(y0, yb); }
    else if (s.type === 'drawers') {
      const dh = 200;
      for (let j = 0; j < 3; j++) sec.drawers.push({ y: y0 + j * dh, h: dh });
      shelf(y0 + 3 * dh + 10);
      evenShelves(y0 + 3 * dh + 10, top);
    }
    sec.jl = joints.has(i - 1); sec.jr = joints.has(i); // стик модулів зліва / справа
    // Розпашна: на секцію максимум 2 фасади (петлі — на боковину/перегородку). Ширша — ставимо стійки,
    // кожна частина ≤ 2 фасадів по 700; полиці, штанги й шухляди — між стійками
    // (3 фасади → частини 2+1, ширина частин пропорційна кількості фасадів)
    const need = !kupe && !sec.open ? Math.max(1, Math.ceil((w + 2 * T - 3) / DOOR_MAX)) : 1;
    const m = Math.ceil(need / 2);
    const cnt = Array.from({ length: m }, (_, j) => (j < m - 1 ? 2 : need - 2 * (m - 1)));
    sec.subs = []; sec.stands = [];
    let sx = x;
    cnt.forEach((k, j) => { const sw = ((w - (m - 1) * T) * k) / need; sec.subs.push({ x: sx, w: sw }); sx += sw; if (j < m - 1) { sec.stands.push(Math.round(sx)); sx += T; } });
    sec.stiff = Math.max(...sec.subs.map((u) => u.w)) > STIFF_W; // полиці ширші за 1000 прогинаються — спереду під кожною планка 70×18
    x += w + T + (joints.has(i) ? T : 0);
    return sec;
  });
  const parts = out.slice(0, -1).filter((s) => !s.jr).map((s) => s.x + s.w); // ліва грань кожної перегородки
  const jointX = out.filter((s) => s.jr).map((s) => s.x + s.w); // ліва грань подвійної боковини на стику модулів
  // Антресоль: свої секції (antSecs) або як унизу (0)
  const an = Math.min(6, Math.max(0, Math.round(+c.antSecs || 0)));
  let antSections = out.map((s) => ({ i: s.i, x: s.x, w: s.w, dr: s.dr, open: s.open, jl: s.jl, jr: s.jr, msubs: s.subs, mstands: s.stands }));
  // Свої: n секцій, у розпашній — по одному фасаду на секцію (тобто n фасадів)
  if (an) { const aw = (Wi - (an - 1) * T) / an; antSections = Array.from({ length: an }, (_, i) => ({ i, x: ix0 + i * (aw + T), w: aw, one: true })); }
  // Полиця в антресолі — посередині висоти кожної секції (якщо влазить)
  if (antH && c.antShelf && antH - 2 * T >= 280) for (const s of antSections) s.shelf = Math.round(mainTop + antH / 2 - T / 2);
  const aparts = antH ? antSections.slice(0, -1).filter((s) => !s.jr).map((s) => s.x + s.w) : [];
  // Стійки в антресолі: секція ширша за 1000 — ділимо стійками, щоб дах і полиця не провисали
  // Стійка — від дна до даху антресолі; полиця — між стійками (не на всю ширину). Над стійками основного — теж стійки.
  for (const s of antSections) {
    // над стійками основної — ті самі стійки (якщо частини не ширші за 1000)
    if (antH && s.msubs?.length > 1 && s.msubs.every((u) => u.w <= 1000)) { s.subs = s.msubs; s.stands = s.mstands; aparts.push(...s.stands); continue; }
    const k = antH ? Math.max(s.msubs?.length || 1, Math.ceil(s.w / 1000)) : 1, pw = (s.w - (k - 1) * T) / k;
    s.stands = Array.from({ length: k - 1 }, (_, j) => Math.round(s.x + (j + 1) * pw + j * T));
    s.subs = Array.from({ length: k }, (_, j) => ({ x: s.x + j * (pw + T), w: pw }));
    aparts.push(...s.stands);
  }
  // Ширини модулів (зовнішні, з боковинами) — для розміру на схемі
  const edges = [bx0, ...jointX.map((jx) => jx + T), bx0 + BW];
  const modW = edges.slice(1).map((e, k) => ({ x0: edges[k], x1: e }));
  // Купе: двері лише над секціями між крайніми відкритими (відкриті з краю — без дверей, двері до перегородки)
  let a = 0, b = out.length - 1;
  while (a <= b && out[a].open) a++;
  while (b >= a && out[b].open) b--;
  const doorSpan = a > b ? null : { x0: a > 0 ? out[a - 1].x + out[a - 1].w : ix0, x1: b < out.length - 1 ? out[b + 1].x : ix0 + Wi };
  if (doorSpan) doorSpan.w = doorSpan.x1 - doorSpan.x0;
  return {
    T, PLINTH, kupe, fw, sf, sides, back, bx0, BW, topY, antH, mainTop, ix0, Wi, Hi, y0, y1, D, Dsh,
    sections: out, parts, antSections, aparts, over, gap, clear, free: sides, doorSpan,
    jointX, modules: jointX.length + 1, modW, tooLong, tooTall: mainTop > SHEET_L,
  };
}

/** Двері-купе: кількість і розмір (перехлест 30 мм); завжди на всю висоту — антресоль за ними. */
/** Скільки дверей купе можна поставити: ширина дверей 500–1200 мм (з заходженням 30). */
export function kupeDoorRange(Wi) {
  const wOf = (n) => (Wi + 30 * (n - 1)) / n;
  const ns = [];
  for (let n = 2; n <= 6; n++) if (wOf(n) >= 500 && wOf(n) <= 1200) ns.push(n);
  const auto = Math.min(6, Math.max(2, Math.ceil(Wi / 1000)));
  return { ns: ns.length ? ns : [auto], auto };
}
export function kupeDoors(c, lay = layoutW(c)) {
  const sp = lay.doorSpan;
  if (!sp) return { n: 0, x0: lay.ix0, w: 0, span: 0, y: PLINTH + 5, h: lay.topY - T - PLINTH - 10 };
  const { ns, auto } = kupeDoorRange(sp.w);
  const want = Math.round(+c.doorsN || 0);
  const n = ns.includes(want) ? want : ns.includes(auto) ? auto : ns[0];
  return { n, x0: sp.x0, span: sp.w, w: Math.round((sp.w + 30 * (n - 1)) / n), y: PLINTH + 5, h: lay.topY - T - PLINTH - 10 };
}

/** Двері розпашної: фасад не ширший за DOOR_MAX (700) — на секцію 1, 2 або більше, або як задав клієнт (dr: L/R — одні двері з петлями зліва/справа, 2 — дві); антресоль — окремі двері над кожною своєю секцією. Накладні на корпус. */
export function swingDoors(c, lay = layoutW(c)) {
  const doors = [];
  const row = (secs, a, b) => {
    for (const s of secs) {
      if (s.open) continue; // відкрита секція — без фасаду
      let x0 = s.x - (s.jl ? T : T / 2), x1 = s.x + s.w + (s.jr ? T : T / 2);
      if (s.i === 0) x0 = lay.bx0;
      if (s.i === secs.length - 1) x1 = lay.bx0 + lay.BW;
      // межі частин: по центру стійок (фасади кріпляться на стійку)
      const bs = [x0, ...(s.stands || []).map((st) => st + T / 2), x1];
      for (let p = 0; p + 1 < bs.length; p++) {
        const p0 = bs[p], p1 = bs[p + 1];
        const need = Math.max(1, Math.ceil((p1 - p0 - 3) / DOOR_MAX)); // фасад не ширший за 700
        const k = bs.length > 2 || s.one || s.dr === 'L' || s.dr === 'R' || !s.dr ? need : Math.max(2, need);
        const w = (p1 - p0) / k;
        for (let j = 0; j < k; j++) doors.push({ x: p0 + j * w + 1.5, y: a + 1.5, w: w - 3, h: b - a - 3, sec: s.i, top: a > PLINTH, right: k === 1 ? (s.dr && bs.length === 2 ? s.dr === 'R' : (s.i + p) % 2 === 1) : j >= k / 2 });
      }
    }
  };
  row(lay.sections, PLINTH, lay.mainTop);
  if (lay.antH) row(lay.antSections, lay.mainTop, lay.topY);
  return doors;
}

/** Автонабір секцій під ширину: 1–6 секцій по ~500–900 мм, штанги й полиці чергуються. */
export function autofillW(c) {
  const Wi = layoutW({ ...c, sections: [] }).Wi;
  const n = Math.min(6, Math.max(1, Math.round(Wi / 800)));
  const plan = {
    1: ['rodShelves'],
    2: ['shelves', 'rod'],
    3: ['shelves', 'rod', 'drawers'],
    4: ['shelves', 'rod', 'rod2', 'drawers'],
    5: ['shelves', 'rod', 'drawers', 'rod2', 'shelves'],
    6: ['shelves', 'rod', 'drawers', 'rod2', 'rod', 'shelves'],
  }[n];
  return plan.map((type) => ({ type, w: 0 }));
}

/**
 * Ціна від собівартості (як кухня): корпус і антресоль по Віяру — плита, крайка, порізка, свердління, ХДФ; двері-купе —
 * профіль за м.п., ролики, рейки, наповнення (ДСП / дзеркало / лакобель); розпашні — фасади + петлі + ручки;
 * фасадні боковини й обрамлення; штанги, шухляди, кріплення. Націнка — лише на матеріали (× markup) і фурнітуру (× hwK);
 * послуги Віяра (порізка, крайкування, свердління, порізка ХДФ) і МДФ-фасади — як є. Крайка корпусу — лише лицьовий торець,
 * фасади, фасадики ящиків, боковини й обрамлення — по периметру. Монтаж (mountK, 10%) — окремо, у ціну не входить.
 */
export function estimateW(cfg, P, over = {}) {
  const c = { ...cfg, ...over };
  const C = P.cost;
  const V = C.viyar;
  const lay = layoutW(c);
  const A = (a, b) => (Math.max(0, a) * Math.max(0, b)) / 1e6;
  const L = (a, b) => (2 * (Math.max(0, a) + Math.max(0, b))) / 1000;
  // a — м² ДСП, p — периметр під порізку, e — крайка (лицьовий торець, у фасадних деталей — периметр)
  const q = { a: 0, p: 0, e: 0, holes: 0, hdf: 0, hdfP: 0, fa: 0, fp: 0, fHoles: 0 };
  const e = { a: 0, p: 0, e: 0 }; // боковини й обрамлення (ДСП у декор) — окремим рядком
  const s = { rods: 0, drawers: 0, misc: 0, hinges: 0, handles: 0, legs: 0 };
  // Деталь a×b: перший розмір — лицьовий торець; full — усі торці на виду (крайка по периметру)
  const cp = (a, b, n = 1, t = q, full = false) => { t.a += n * A(a, b); t.p += n * L(a, b); t.e += full ? n * L(a, b) : (n * Math.max(0, a)) / 1000; };
  const { D } = c;
  const Dp = D - (lay.kupe ? 100 : 0);
  // Основний корпус
  if (lay.sides) { cp(lay.mainTop, D, 2); q.holes += 16; }
  cp(lay.Wi, D, 2); // дах і дно
  cp(lay.Wi, PLINTH); // цоколь
  if (lay.back) { q.hdf += A(lay.BW, lay.mainTop); q.hdfP += L(lay.BW, lay.mainTop); }
  cp(lay.Hi, Dp, lay.parts.length);
  q.holes += lay.parts.length * 8;
  for (const _ of lay.jointX) { cp(lay.mainTop, D, 2); q.holes += 16; s.misc += C.fixings * 2; if (lay.antH) cp(lay.antH, D, 2); }
  s.legs += Math.max(2, Math.ceil(lay.BW / 600) + 1) * C.leg;
  // Антресоль — окремий корпус: боковини, дах, дно, перегородки над перегородками основного, задня
  if (lay.antH) {
    if (lay.sides) cp(lay.antH, D, 2);
    cp(lay.Wi, D, 2);
    cp(lay.antH - 2 * T, Dp, lay.aparts.length);
    if (lay.back) { q.hdf += A(lay.BW, lay.antH); q.hdfP += L(lay.BW, lay.antH); }
    q.holes += 16 + lay.aparts.length * 4;
    s.misc += C.fixings * (2 + lay.aparts.length);
    for (const as of lay.antSections) if (as.shelf) { const k = as.subs.length; cp(as.subs[0].w - 2, lay.Dsh - 20, k); q.holes += k * V.holesShelf; s.misc += C.fixings * 0.5 * k; }
  }
  for (const sec of lay.sections) {
    const m = sec.subs.length, sw = (sec.w - (m - 1) * T) / m; // частини між стійками (середня ширина — для ціни)
    if (m > 1) { cp(lay.Hi, Dp, m - 1); q.holes += (m - 1) * 8; } // стійки
    cp(sw - 2, lay.Dsh - 20, sec.shelves.length * m);
    if (sec.stiff) cp(sw - 2, STIFF_H, sec.shelves.length * m); // планка жорсткості під полицею
    q.holes += sec.shelves.length * m * V.holesShelf;
    s.misc += C.fixings * (m + sec.shelves.length * m * 0.5);
    for (let j = 0; j < sec.rods.length * m; j++) s.rods += (sw / 1000) * C.rodM + C.rodHolders;
    if (sec.drawers.length) {
      const n = sec.drawers.length * m;
      const dd = lay.Dsh - 60;
      // Ящики як на кухні: ДСП-ящик (коробка з плити + напрямні) або метабокс / Blum (готова коробка)
      const dk = C.drawers?.[c.drawerKit] || C.drawers?.dsp_ball || { price: C.drawer, box: true };
      if (dk.box) {
        cp(dd, 150, 2 * n); cp(sw - 80, 150, 2 * n);
        q.hdf += n * A(sw - 80, dd); q.hdfP += n * L(sw - 80, dd);
      }
      cp(sw - 4, 196, n, q, true); // фасадики ящиків у декор корпусу — крайка по периметру
      q.holes += n * V.holesDrawer;
      s.drawers += n * drawerPrice(dk, lay.Dsh);
    }
  }
  // Обрамлення по 3 сторонах (зліва, справа, зверху): 18 — смуга ДСП торцем наперед (RETURN у глибину);
  // планка ≥70 — та сама смуга RETURN + лицьова планка завширшки fw
  if (lay.fw) {
    const lenH = c.H, lenW = c.W;
    if (c.frame === 'f18') { cp(lenH, RETURN, 2, e, true); cp(lenW, RETURN, 1, e, true); } else { cp(lenH, lay.fw, 2, e, true); cp(lenW, lay.fw, 1, e, true); cp(2 * lenH + lenW, RETURN, 1, e, true); }
    s.misc += C.fixings * 3;
  }
  const dspM2 = (V.dspSheet / V.sheetArea) * V.slabK;
  const hdfM2 = (V.hdfSheet / V.sheetArea) * V.slabK;
  const k = C.markup;
  // Боковини/обрамлення: плита й крайка × markup, порізка й крайкування — послуги без націнки (рядок додаємо з kk = 1)
  const panelCost = (t) => (t.a * dspM2 + t.e * V.edgeTape * V.tapeK) * k + t.p * V.cutK * V.cutM + t.e * V.edgingM;
  // Матеріал корпусу: ДСП Kronospan (як у Віяра), ДСП Egger або «як фасади» (лише розпашна) — плита за м² + крайка з порізкою
  const avg = (x) => (x[0] + x[1]) / 2;
  const matOf = (key) => {
    const m = C.facades?.[key];
    if (!m) return null;
    // МДФ — готовий фасад Віяра за м², без націнки; ДСП/AGT — плита + крайка (матеріал) і порізка/крайкування (послуги)
    return m.m2 ? { m2: avg(m.m2), mdf: true } : { m2: (avg(m.sheet) / m.area) * V.slabK, tape: m.tape * V.tapeK, edging: m.edging, cut: V.cutK * m.cut };
  };
  const cm = c.carcass === 'egger' ? matOf('egger') : c.carcass === 'facade' && !lay.kupe ? matOf(c.facade) : null;
  const carcMat = (cm?.mdf ? 0 : cm ? q.a * cm.m2 + q.e * cm.tape : q.a * dspM2 + q.e * V.edgeTape * V.tapeK) + q.hdf * hdfM2;
  const carcSrv = (cm?.mdf ? q.a * cm.m2 : cm ? q.p * cm.cut + q.e * cm.edging : q.p * V.cutK * V.cutM + q.e * V.edgingM) + q.holes * V.drill + q.hdfP * V.cutK * V.hdfCutM;
  const lines = [];
  const add = (name, cost, kk = k) => {
    if (!(cost > 0)) return;
    const l = lines.find((x) => x.name === name);
    if (l) l.sum += cost * kk; else lines.push({ name, sum: cost * kk });
  };
  const hk = C.hwK ?? k; // націнка на фурнітуру (менша, ніж на виготовлення)
  const CORP = lay.antH ? 'Корпус, антресоль і полиці' : 'Корпус і полиці';
  add(CORP, carcMat);
  add(CORP, carcSrv, 1);
  let dLo = 0, dHi = 0, nDoors = 0;
  const fr = C.facades[c.facade] || Object.values(C.facades)[0];
  const facadeCost = (i) => {
    if (fr.m2) return q.fa * fr.m2[i] + q.fHoles * (fr.drill || V.drill);
    const m2 = (fr.sheet[i] / fr.area) * V.slabK;
    return (q.fa * m2 + q.fp * fr.tape * V.tapeK) * k + q.fp * (fr.edging + V.cutK * fr.cut) + q.fHoles * fr.drill;
  };
  if (lay.kupe) {
    // Двері-купе на всю висоту, як рахує Віяр: система за м² дверей (профіль, збирання, рейки), ролики на двері,
    // дотягувачі комплектами по 2 (з одного боку — 1 на двері, з двох — 2); наповнення окремо
    const pr = C.profiles[c.profile] || C.profiles.combi;
    const pc = ['black', 'white'].includes(c.pcolor) ? c.pcolor : 'silver';
    const kd = kupeDoors(c, lay);
    let prof = 0, fill = 0, cut = 0;
    const door = (h, f) => {
      prof += A(kd.w, h) * (pr.m2[pc] ?? pr.m2.silver) + pr.rollers;
      const a = A(kd.w - 30, h - 60);
      if (f === 'mirror') fill += a * C.mirrorM2 * C.glassK;
      else if (f === 'lacobel') fill += a * C.lacobelM2 * C.glassK;
      else if (f === 'combo') fill += a * 0.5 * (dspM2 + C.mirrorM2 * C.glassK);
      else { fill += a * dspM2; cut += L(kd.w, h) * V.cutK * V.cutM; }
      nDoors++;
    };
    for (let i = 0; i < kd.n; i++) door(kd.h, (c.fills || [])[i] || 'dsp');
    prof += (kd.span / 1000) * (pr.rails?.[pc] || 0);
    const closers = kd.n * (c.closer === 'both' ? 2 : c.closer === 'one' ? 1 : 0);
    // Усе купе — одним рядком: система (профіль, рейки, ролики, дотягувачі) — фурнітура × hwK, наповнення × markup, порізка — як є
    add('Двері-купе', prof + Math.ceil(closers / 2) * C.closerKit, hk);
    add('Двері-купе', fill);
    add('Двері-купе', cut, 1);
    if (lay.sf) cp(lay.topY, D, 2, e); // фасадні боковини — ДСП у декор
  } else {
    // Розпашні: фасади як на кухні (ДСП/AGT — лист «від–до» + крайка; МДФ — за м²), петлі за висотою, ручки
    const doors = swingDoors(c, lay);
    nDoors = doors.length;
    const hingesFor = (h) => (h <= 900 ? 2 : h <= 1600 ? 3 : h <= 2000 ? 4 : h <= 2400 ? 5 : 6);
    for (const d of doors) {
      q.fa += A(d.w, d.h); q.fp += L(d.w, d.h);
      // Антресоль з підйомниками (вгору): підйомник на фасад, як на кухні, без петель
      if (d.top && c.antOpen === 'lift') { q.fHoles += 4; s.hinges += C.lift?.[c.hardware] ?? C.lift?.mid ?? 4250; continue; }
      const kh = hingesFor(d.h);
      q.fHoles += kh;
      s.hinges += kh * (C.hinge[c.hardware] ?? C.hinge.mid);
      // Унизу — довга ручка-релінг; антресоль — без ручок, push-to-open
      s.handles += d.top ? (C.push ?? 250) : (C.handleRail ?? C.handle);
    }
    if (lay.sf) { q.fa += 2 * A(lay.topY, D); q.fp += 2 * L(lay.topY, D); } // фасадні боковини — у матеріалі фасадів
    dLo = facadeCost(0); dHi = facadeCost(1);
    add(`Двері: ${P.facade?.[c.facade]?.name || ''}${lay.sf ? ' + боковини' : ''}`, (dLo + dHi) / 2, 1); // націнка — всередині facadeCost
  }
  add(lay.fw ? (lay.sf && lay.kupe ? 'Фасадні боковини й обрамлення' : 'Обрамлення') : 'Фасадні боковини', panelCost(e), 1);
  const FUR = 'Фурнітура: штанги, ящики, петлі, кріплення';
  add(FUR, Math.min(C.fixMax, Math.max(C.fixMin, C.fixBase + s.misc)) + s.legs, hk);
  add(FUR, s.rods + s.drawers + s.hinges + s.handles, hk);
  if (c.led) add('Підсвітка', C.ledM * (lay.Wi / 1000) + C.ledKit);
  const total = lines.reduce((a, l) => a + l.sum, 0);
  const fSpread = (dHi - dLo) / 2;
  const r = P.round || 1;
  return {
    total, lines, doors: nDoors, mount: Math.round((total * (C.mountK ?? 0.1)) / 100) * 100,
    low: Math.floor(((total - fSpread) * (1 - C.spread)) / r) * r,
    high: Math.ceil(((total + fSpread) * (1 + C.spread)) / r) * r,
  };
}
