// Розрахунок шафи (купе або розпашна, окремо стояча або в нішу) — спільний для сторінки (схема) і воркера (ціна).
// Розміри в мм. Осі: x — ширина зліва направо, y — висота від підлоги.

const T = 18; // ДСП корпусу
const PLINTH = 70; // цоколь
const SH_STEP = 350; // крок полиць

/** Двері-купе: кількість і розмір (перехлест 30 мм). */
export function kupeDoors(c) {
  const n = Math.min(6, Math.max(2, Math.ceil(c.W / 1000)));
  const open = c.mount === 'niche' ? c.W : c.W - 2 * T;
  return { n, w: Math.round((open + 30 * (n - 1)) / n), h: c.H - PLINTH - T - 10 };
}

/** Розклад шафи: секції (x, ширина), полиці, штанги, шухляди, двері. Спільний для схеми й ціни. */
export function layoutW(c) {
  const free = c.mount !== 'niche';
  const kupe = c.type === 'kupe';
  const Wi = free ? c.W - 2 * T : c.W; // між боковинами (або стінами)
  const y0 = PLINTH + T; // верх дна
  const y1 = c.H - T; // низ даху
  const Hi = y1 - y0;
  const D = c.D;
  const Dsh = kupe ? D - 100 : D - 20; // глибина полиць (у купе — мінус зона дверей)
  const secs = c.sections || [];
  const n = Math.max(1, secs.length);
  const clear = Wi - (n - 1) * T;
  // Ширини: задані вручну лишаються, решту ділимо порівну
  const fixed = secs.filter((s) => s.w > 0);
  const fixedSum = fixed.reduce((a, s) => a + s.w, 0);
  const autoN = n - fixed.length;
  const autoW = autoN ? (clear - fixedSum) / autoN : 0;
  const ws = secs.map((s) => (s.w > 0 ? s.w : autoW));
  const over = Math.round(ws.reduce((a, w) => a + w, 0) - clear);
  const anTop = c.antresol ? Math.min(500, Math.max(350, Math.round(Hi * 0.18))) : 0; // висота антресолі
  const yA = y1 - anTop; // низ антресолі (полиця)
  let x = free ? T : 0;
  const out = secs.map((s, i) => {
    const w = Math.max(0, ws[i]);
    const top = c.antresol ? yA - T : y1; // робоча зона секції: y0..top
    const zone = top - y0;
    const sec = { i, type: s.type, x, w, shelves: [], rods: [], drawers: [] };
    const shelf = (y) => sec.shelves.push(Math.round(y));
    const rod = (y) => sec.rods.push(Math.round(y));
    if (c.antresol) shelf(yA - T);
    const evenShelves = (from, to) => { const k = Math.max(1, Math.floor((to - from) / SH_STEP)); for (let j = 1; j <= k; j++) { const y = from + ((to - from) * j) / (k + 1); if (to - y > 120) shelf(y); } };
    if (s.type === 'shelves') evenShelves(y0, top);
    // Під антресоллю штанга кріпиться одразу під її полицею; без антресолі — полиця для шапок над штангою
    const hat = (h) => { if (c.antresol) return top; const ys = top - Math.min(h, zone * 0.2); shelf(ys); return ys; };
    if (s.type === 'rod') { const ys = hat(400); rod(ys - 70); }
    else if (s.type === 'rod2') { const ys = hat(350); rod(ys - 70); const ym = y0 + (ys - y0) / 2; shelf(ym); rod(ym - 70); }
    else if (s.type === 'rodShelves') { const ys = hat(350); rod(ys - 70); const yb = Math.max(y0 + 700, ys - 1100); shelf(yb); evenShelves(y0, yb); }
    else if (s.type === 'drawers') {
      const dh = 200;
      for (let j = 0; j < 3; j++) sec.drawers.push({ y: y0 + j * dh, h: dh });
      shelf(y0 + 3 * dh + 10);
      evenShelves(y0 + 3 * dh + 10, top);
    }
    x += w + T;
    return sec;
  });
  const parts = out.slice(0, -1).map((s) => s.x + s.w); // ліва грань кожної перегородки
  return { T, PLINTH, free, kupe, Wi, Hi, y0, y1, yA: c.antresol ? yA : 0, D, Dsh, sections: out, parts, over, clear };
}

/** Двері розпашної: на секцію 1 (до 600) або 2; при антресолі — окремі верхні. */
export function swingDoors(c, lay = layoutW(c)) {
  const doors = [];
  const yBot = PLINTH, yTop = c.H;
  for (const s of lay.sections) {
    const k = s.w > 600 ? 2 : 1;
    const x0 = s.x - T / 2, w = (s.w + T) / k;
    const cuts = lay.yA ? [[yBot, lay.yA - T / 2], [lay.yA - T / 2, yTop]] : [[yBot, yTop]];
    for (const [a, b] of cuts) for (let j = 0; j < k; j++) doors.push({ x: x0 + j * w + 1.5, y: a + 1.5, w: w - 3, h: b - a - 3, sec: s.i, right: k === 1 ? s.i % 2 === 1 : j === 1 });
  }
  // Крайні двері — на всю товщину боковини
  if (lay.free && doors.length) {
    for (const d of doors) {
      if (d.x < T) { d.w += d.x; d.x = 1.5; }
      if (d.x + d.w > c.W - T) d.w = c.W - 1.5 - d.x;
    }
  }
  return doors;
}

/** Автонабір секцій під ширину: 1–6 секцій по ~500–900 мм, штанги й полиці чергуються. */
export function autofillW(c) {
  const free = c.mount !== 'niche';
  const Wi = free ? c.W - 2 * T : c.W;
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
 * Ціна від собівартості (як кухня): корпус по Віяру — плита, крайка, порізка, свердління, ХДФ; двері-купе — профіль за м.п.,
 * ролики, рейки, наповнення (ДСП / дзеркало / лакобель); розпашні — фасади + петлі + ручки; штанги, шухляди, кріплення.
 * Сума × markup. P — { cost, facade, profile, fill, ... } (у воркері cost — з wardrobe-cost.json + viyar з кухні).
 */
export function estimateW(cfg, P, over = {}) {
  const c = { ...cfg, ...over };
  const C = P.cost;
  const V = C.viyar;
  const lay = layoutW(c);
  const A = (a, b) => (Math.max(0, a) * Math.max(0, b)) / 1e6;
  const L = (a, b) => (2 * (Math.max(0, a) + Math.max(0, b))) / 1000;
  const q = { a: 0, p: 0, holes: 0, hdf: 0, hdfP: 0, fa: 0, fp: 0, fHoles: 0 };
  const s = { rods: 0, drawers: 0, misc: 0, hinges: 0, handles: 0, legs: 0 };
  const cp = (a, b, n = 1) => { q.a += n * A(a, b); q.p += n * L(a, b); };
  const { W, H, D } = c;
  // Корпус
  if (lay.free) { cp(H, D, 2); q.holes += 16; }
  cp(lay.Wi, D, 2); // дах і дно
  cp(lay.Wi, PLINTH); // цоколь
  if (lay.free) { q.hdf += A(W, H); q.hdfP += L(W, H); }
  const nParts = lay.parts.length;
  cp(lay.Hi, D - (lay.kupe ? 100 : 0), nParts);
  q.holes += nParts * 8;
  s.legs += Math.max(2, Math.ceil(W / 600) + 1) * C.leg;
  for (const sec of lay.sections) {
    cp(sec.w - 2, lay.Dsh - 20, sec.shelves.length);
    q.holes += sec.shelves.length * V.holesShelf;
    s.misc += C.fixings * (1 + sec.shelves.length * 0.5);
    for (let j = 0; j < sec.rods.length; j++) s.rods += (sec.w / 1000) * C.rodM + C.rodHolders;
    if (sec.drawers.length) {
      const n = sec.drawers.length;
      const dd = lay.Dsh - 60;
      cp(dd, 150, 2 * n); cp(sec.w - 80, 150, 2 * n);
      q.hdf += n * A(sec.w - 80, dd); q.hdfP += n * L(sec.w - 80, dd);
      cp(sec.w - 4, 196, n); // фасадики ящиків у декор корпусу
      q.holes += n * V.holesDrawer;
      s.drawers += n * C.drawer;
    }
  }
  if (c.antresol) s.misc += C.fixings * lay.sections.length;
  const dspM2 = (V.dspSheet / V.sheetArea) * V.slabK;
  const hdfM2 = (V.hdfSheet / V.sheetArea) * V.slabK;
  const carcMat = q.a * dspM2 + q.p * V.edgeTape * V.tapeK + q.hdf * hdfM2;
  const carcSrv = q.p * V.cutK * V.cutM + q.p * V.edgingM + q.holes * V.drill + q.hdfP * V.cutK * V.hdfCutM;
  const k = C.markup;
  const lines = [];
  const add = (name, cost) => {
    if (!(cost > 0)) return;
    const l = lines.find((x) => x.name === name);
    if (l) l.sum += cost * k; else lines.push({ name, sum: cost * k });
  };
  add('Корпус і полиці', carcMat + carcSrv);
  let dLo = 0, dHi = 0, nDoors = 0;
  if (lay.kupe) {
    // Двері-купе: профіль (2 вертикалі + верх і низ), ролики, наповнення; рейки на всю ширину
    const pr = C.profiles[c.profile] || C.profiles.mid;
    const kd = kupeDoors(c);
    nDoors = kd.n;
    let prof = 0, fill = 0;
    for (let i = 0; i < kd.n; i++) {
      prof += (2 * kd.h / 1000) * pr.vert + (kd.w / 1000) * (pr.hTop + pr.hBot) + pr.rollers + C.doorMisc;
      const a = A(kd.w - 30, kd.h - 60);
      const f = (c.fills || [])[i] || 'dsp';
      if (f === 'mirror') fill += a * C.mirrorM2 * C.glassK;
      else if (f === 'lacobel') fill += a * C.lacobelM2 * C.glassK;
      else if (f === 'combo') fill += a * 0.5 * (dspM2 + C.mirrorM2 * C.glassK);
      else fill += a * dspM2 + L(kd.w, kd.h) * V.cutK * V.cutM;
    }
    prof += (c.W / 1000) * (pr.railTop + pr.railBot);
    add(`Двері-купе: ${P.profile?.[c.profile]?.name || 'профіль'}`, prof + C.doorWork * kd.n);
    add('Наповнення дверей', fill);
    dLo = dHi = 0;
  } else {
    // Розпашні: фасади як на кухні (ДСП/AGT — лист «від–до» + крайка; МДФ — за м²), петлі за висотою, ручки
    const fr = C.facades[c.facade] || Object.values(C.facades)[0];
    const doors = swingDoors(c, lay);
    nDoors = doors.length;
    const hingesFor = (h) => (h <= 900 ? 2 : h <= 1600 ? 3 : h <= 2000 ? 4 : 5);
    for (const d of doors) {
      q.fa += A(d.w, d.h); q.fp += L(d.w, d.h);
      const kh = hingesFor(d.h);
      q.fHoles += kh;
      s.hinges += kh * (C.hinge[c.hardware] ?? C.hinge.mid);
      s.handles += C.handle;
    }
    const facadeCost = (i) => {
      if (fr.m2) return q.fa * fr.m2[i] + q.fHoles * (fr.drill || V.drill);
      const m2 = (fr.sheet[i] / fr.area) * V.slabK;
      return q.fa * m2 + q.fp * (fr.tape * V.tapeK + fr.edging + V.cutK * fr.cut) + q.fHoles * fr.drill;
    };
    dLo = facadeCost(0); dHi = facadeCost(1);
    add(`Двері: ${P.facade?.[c.facade]?.name || ''}`, (dLo + dHi) / 2);
  }
  const FUR = 'Фурнітура: штанги, ящики, петлі, кріплення';
  add(FUR, Math.min(C.fixMax, Math.max(C.fixMin, C.fixBase + s.misc)) + s.legs);
  add(FUR, s.rods + s.drawers + s.hinges + s.handles);
  if (c.led) add('Підсвітка', C.ledM * (lay.Wi / 1000) + C.ledKit);
  const total = lines.reduce((a, l) => a + l.sum, 0);
  const fSpread = ((dHi - dLo) / 2) * k;
  const r = P.round || 1;
  return {
    total, lines, doors: nDoors,
    low: Math.floor(((total - fSpread) * (1 - C.spread)) / r) * r,
    high: Math.ceil(((total + fSpread) * (1 + C.spread)) / r) * r,
  };
}
