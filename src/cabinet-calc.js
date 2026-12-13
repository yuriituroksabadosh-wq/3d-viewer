import { drawerPrice } from './drawer-price.js';
// Розрахунок тумб і комодів (комод, підвісна тумба, приліжкова, навісна у ванну) — спільний для сторінки (схема) і воркера (ціна).
// Розміри в мм. Осі: x — ширина зліва направо, y — висота від підлоги (у навісних — від низу тумби).
// Габарит W×H — загальний, разом з ніжками/цоколем. Фасади накладні на весь корпус.

const T = 18; // ДСП корпусу
const RAIL = 100; // царги замість даху у ванній (під умивальник)
const TOP_OVER = 20; // накладна кришка виступає над фасадами (18 фасад + 2)

/** Межі розмірів і дозволені установки для кожного виду. Перша установка — типова. */
export const KINDS = {
  chest: { W: [400, 2400], H: [500, 1400], D: [300, 650], mounts: ['legs', 'plinth', 'wall'], def: { W: 1200, H: 850, D: 450 } },
  hang: { W: [400, 3600], H: [250, 700], D: [250, 600], mounts: ['wall', 'legs'], def: { W: 1800, H: 400, D: 400 } },
  bedside: { W: [300, 800], H: [300, 800], D: [300, 600], mounts: ['legs', 'wall', 'plinth'], def: { W: 450, H: 500, D: 400 } },
  bath: { W: [400, 1400], H: [300, 900], D: [300, 600], mounts: ['wall', 'legs'], def: { W: 800, H: 500, D: 460 } },
};
export const SEC_TYPES = ['drawers', 'door', 'open', 'flap'];
const kindOf = (c) => (KINDS[c.kind] ? c.kind : 'chest');
/** Висота опори: ніжки 100, цоколь 80, навісна 0. */
export const baseOf = (c) => (c.mount === 'legs' ? 100 : c.mount === 'plinth' ? 80 : 0);

/** Розклад тумби: корпус, секції, полиці, шухляди. */
export function layoutC(c) {
  const kind = kindOf(c);
  const bath = kind === 'bath';
  const base = baseOf(c);
  const { W, H, D } = c;
  const Hb = H - base; // висота корпусу
  // Кришка: накладна (за замовчуванням) — лежить на боковинах на всю ширину, фасади під нею; у ванній — царги
  const topOver = !bath && c.top !== 'in';
  const y0 = base + T; // верх дна
  const y1 = H - T; // низ даху (у ванній — низ царг)
  const ix0 = T;
  const Wi = W - 2 * T;
  const secs = c.sections || [];
  const n = Math.max(1, secs.length);
  const clear = Wi - (n - 1) * T;
  const fixed = secs.filter((s) => s.w > 0);
  const fixedSum = fixed.reduce((a, s) => a + s.w, 0);
  const autoN = n - fixed.length;
  const autoW = autoN ? (clear - fixedSum) / autoN : 0;
  const ws = secs.map((s) => (s.w > 0 ? s.w : autoW));
  const over = Math.round(ws.reduce((a, w) => a + w, 0) - clear);
  const zone = y1 - y0;
  let x = ix0;
  const out = secs.map((s, i) => {
    const w = Math.max(0, ws[i]);
    const type = SEC_TYPES.includes(s.type) ? s.type : 'drawers';
    const sec = { i, type, x, w, n: 0, dr: s.dr || '', shelves: [], drawers: [] };
    if (type === 'drawers') {
      const k = Math.min(6, Math.max(1, Math.round(+s.n || 1)));
      sec.n = k;
      const h = zone / k;
      for (let j = 0; j < k; j++) sec.drawers.push({ y: y0 + j * h, h });
    } else {
      // Полиці всередині (двері, відкрита ніша, відкидний): задана кількість, рівномірно
      const k = Math.min(4, Math.max(0, Math.round(s.n ?? (zone > 380 ? 1 : 0))));
      sec.n = k;
      for (let j = 1; j <= k; j++) sec.shelves.push(Math.round(y0 + (zone * j) / (k + 1) - T / 2));
    }
    x += w + T;
    return sec;
  });
  const parts = out.slice(0, -1).map((s) => s.x + s.w);
  return { T, kind, bath, base, W, H, D, Hb, topOver, y0, y1, ix0, Wi, zone, sections: out, parts, over, clear };
}

/** Фасади: накладні на корпус, зазор 3 мм. Шухляди — стопкою; двері — 1 (до 600) або 2, чи як задав клієнт; відкидний — один. */
export function frontsC(c, lay = layoutC(c)) {
  const fr = [];
  const a = lay.base, b = lay.topOver ? lay.H - T : lay.H; // під накладною кришкою
  for (const s of lay.sections) {
    let x0 = s.x - T / 2, x1 = s.x + s.w + T / 2;
    if (s.i === 0) x0 = 0;
    if (s.i === lay.sections.length - 1) x1 = lay.W;
    const W = x1 - x0;
    if (s.type === 'open') continue;
    if (s.type === 'drawers') {
      const h = (b - a) / s.n;
      for (let j = 0; j < s.n; j++) fr.push({ x: x0 + 1.5, y: a + j * h + 1.5, w: W - 3, h: h - 3, sec: s.i, kind: 'drawer' });
    } else if (s.type === 'flap') {
      fr.push({ x: x0 + 1.5, y: a + 1.5, w: W - 3, h: b - a - 3, sec: s.i, kind: 'flap' });
    } else {
      const k = s.dr === '2' ? 2 : s.dr === 'L' || s.dr === 'R' ? 1 : s.w > 600 ? 2 : 1;
      const w = W / k;
      for (let j = 0; j < k; j++) fr.push({ x: x0 + j * w + 1.5, y: a + 1.5, w: w - 3, h: b - a - 3, sec: s.i, kind: 'door', right: k === 1 ? (s.dr ? s.dr === 'R' : s.i % 2 === 1) : j === 1 });
    }
  }
  return fr;
}

/** Автонабір секцій під вид і ширину. */
export function autofillC(c) {
  const kind = kindOf(c);
  const lay = layoutC({ ...c, sections: [] });
  const Wi = lay.Wi;
  const dn = Math.min(6, Math.max(1, Math.round(lay.zone / 170)));
  if (kind === 'bedside') return [{ type: 'drawers', w: 0, n: Math.min(3, Math.max(1, Math.round(lay.zone / 170))) }];
  if (kind === 'bath') return Wi > 700 ? [{ type: 'drawers', w: 0, n: Math.min(3, Math.max(1, Math.round(lay.zone / 220))) }] : [{ type: 'door', w: 0, n: 0 }];
  if (kind === 'hang') {
    const n = Math.min(6, Math.max(1, Math.round(Wi / 600)));
    const dh = lay.zone > 330 ? 2 : 1;
    return Array.from({ length: n }, (_, i) => (n >= 3 && i === Math.floor(n / 2) ? { type: 'open', w: 0, n: 0 } : { type: 'drawers', w: 0, n: dh }));
  }
  const n = Math.min(4, Math.max(1, Math.round(Wi / 800)));
  return Array.from({ length: n }, () => ({ type: 'drawers', w: 0, n: dn }));
}

/**
 * Ціна від собівартості (як шафа): корпус по Віяру — плита, крайка, порізка, свердління, ХДФ; у ванній — вологостійка (bathK);
 * фасади як на кухні (ДСП/AGT — лист + крайка, МДФ — за м²); шухляди — система (ДСП-ящик з напрямними або метабокс / Blum);
 * петлі за висотою, відкидний — петлі + підйомник, ручки або push-to-open; ніжки / цоколь / навіси; LED. Сума × markup.
 */
export function estimateC(cfg, P, over = {}) {
  const c = { ...cfg, ...over };
  const C = P.cost;
  const V = C.viyar;
  const lay = layoutC(c);
  const A = (a, b) => (Math.max(0, a) * Math.max(0, b)) / 1e6;
  const L = (a, b) => (2 * (Math.max(0, a) + Math.max(0, b))) / 1000;
  const q = { a: 0, p: 0, e: 0, holes: 0, hdf: 0, hdfP: 0, fa: 0, fp: 0, fHoles: 0 };
  const s = { drawers: 0, hinges: 0, handles: 0, base: 0, misc: 0, flaps: 0 };
  // Деталь a×b: перший розмір — лицьовий торець, лише його крайкуємо (edge — інша довжина видимих торців); ріжемо по периметру
  const cp = (a, b, n = 1, edge = a) => { q.a += n * A(a, b); q.p += n * L(a, b); q.e += (n * Math.max(0, edge)) / 1000; };
  const { D, W } = c;
  // Корпус: боковини на всю висоту корпусу, дно, дах (у ванній — дві царги), перегородки, задня ХДФ
  cp(lay.topOver ? lay.Hb - T : lay.Hb, D, 2);
  cp(lay.Wi, D);
  if (lay.bath) cp(lay.Wi, RAIL, 2); else if (lay.topOver) cp(W, D + TOP_OVER, 1, W + 2 * (D + TOP_OVER)); // накладна кришка — видно перед і боки else cp(lay.Wi, D);
  cp(lay.zone, D - 20, lay.parts.length);
  q.holes += V.holesBox + lay.parts.length * 8;
  q.hdf += A(W, lay.Hb); q.hdfP += L(W, lay.Hb);
  // Опора: ніжки, цоколь (планка спереду й ззаду) або навіси на стіну
  if (c.mount === 'plinth') { cp(lay.Wi, 80, 2); s.base += 4 * C.leg; }
  else if (c.mount === 'legs') s.base += (W > 1000 ? 6 : 4) * C.leg;
  else s.base += (W > 1200 ? 3 : 2) * C.hangers;
  const dr = C.drawers[c.drawers] || C.drawers.dsp_ball;
  for (const sec of lay.sections) {
    cp(sec.w - 2, D - 40, sec.shelves.length);
    q.holes += sec.shelves.length * V.holesShelf;
    s.misc += C.fixings * (1 + sec.shelves.length * 0.5);
    if (sec.drawers.length) {
      const n = sec.drawers.length;
      const dd = Math.max(250, D - 60);
      if (dr.box) {
        for (const d of sec.drawers) {
          const hb = Math.max(80, Math.min(200, d.h - 60));
          cp(dd, hb, 2); cp(sec.w - 80, hb, 2);
        }
        q.hdf += n * A(sec.w - 80, dd); q.hdfP += n * L(sec.w - 80, dd);
      } else { q.hdf += n * A(sec.w - 80, dd); q.hdfP += n * L(sec.w - 80, dd); }
      q.holes += n * V.holesDrawer;
      s.drawers += n * drawerPrice(dr, D);
    }
  }
  const dspM2 = (V.dspSheet / V.sheetArea) * V.slabK;
  const hdfM2 = (V.hdfSheet / V.sheetArea) * V.slabK;
  const bk = lay.bath ? C.bathK : 1;
  // Націнка — лише на матеріали (плита, крайка, ХДФ); послуги Віяра (порізка, крайкування, свердління) — як є
  const carcMat = q.a * dspM2 * bk + q.e * V.edgeTape * V.tapeK + q.hdf * hdfM2;
  const carcSrv = q.p * V.cutK * V.cutM + q.e * V.edgingM + q.holes * V.drill + q.hdfP * V.cutK * V.hdfCutM;
  const k = C.markup;
  const lines = [];
  const add = (name, cost, kk = k) => {
    if (!(cost > 0)) return;
    const l = lines.find((x) => x.name === name);
    if (l) l.sum += cost * kk; else lines.push({ name, sum: cost * kk });
  };
  const hk = C.hwK ?? k; // націнка на фурнітуру (менша, ніж на виготовлення)
  const CARC = lay.bath ? 'Корпус (вологостійкий) і полиці' : 'Корпус і полиці';
  add(CARC, carcMat);
  add(CARC, carcSrv, 1);
  // Фасади
  const fronts = frontsC(c, lay);
  const hingesFor = (h) => (h <= 900 ? 2 : h <= 1600 ? 3 : 4);
  for (const f of fronts) {
    q.fa += A(f.w, f.h); q.fp += L(f.w, f.h);
    if (f.kind === 'door') { const kh = hingesFor(f.h); q.fHoles += kh; s.hinges += kh * (C.hinge[c.hardware] ?? C.hinge.mid); }
    if (f.kind === 'flap') { q.fHoles += 2; s.hinges += 2 * (C.hinge[c.hardware] ?? C.hinge.mid); s.flaps += C.flapStay; }
    s.handles += c.handles === 'push' ? C.push : C.handle;
  }
  const fr = C.facades[c.facade] || Object.values(C.facades)[0];
  // ДСП/AGT: лист + крайка по периметру з націнкою, послуги без; МДФ — ціна Віяра за м² як є
  const facadeCost = (i) => {
    if (fr.m2) return q.fa * fr.m2[i] + q.fHoles * (fr.drill || V.drill);
    const m2 = (fr.sheet[i] / fr.area) * V.slabK;
    return (q.fa * m2 + q.fp * fr.tape * V.tapeK) * k + q.fp * (fr.edging + V.cutK * fr.cut) + q.fHoles * fr.drill;
  };
  const dLo = fronts.length ? facadeCost(0) : 0, dHi = fronts.length ? facadeCost(1) : 0;
  add(`Фасади: ${P.facade?.[c.facade]?.name || ''}`, (dLo + dHi) / 2, 1); // націнка вже в facadeCost
  const FUR = 'Фурнітура: напрямні, петлі, кріплення';
  add(FUR, Math.min(C.fixMax, Math.max(C.fixMin, C.fixBase + s.misc)) + s.base, hk);
  add(FUR, s.drawers + s.hinges + s.flaps + s.handles, hk);
  if (c.led) add('Підсвітка', C.ledM * (W / 1000) + C.ledKit);
  const total = lines.reduce((a, l) => a + l.sum, 0);
  const fSpread = (dHi - dLo) / 2;
  const r = P.round || 1;
  return {
    total, lines, fronts: fronts.length, mount: Math.round((total * (C.mountK ?? 0.1)) / 100) * 100,
    low: Math.floor(((total - fSpread) * (1 - C.spread)) / r) * r,
    high: Math.ceil(((total + fSpread) * (1 + C.spread)) / r) * r,
  };
}
