import { drawerPrice } from './drawer-price.js';
// Розрахунок конструктора кухні: модулі → орієнтовна ціна «під ключ» (вилка) і розкладка по стінах.
// Ціни — kitchen-prices.json.

const sum = (a) => a.reduce((s, x) => s + x, 0);
const RETURN = 100; // заворот планки / карниза в глибину для кріплення

/** Ціна модуля з поправкою на ширину (price — за 600 мм). */
export function modulePrice(def, w, P) {
  return def.price * (1 - P.widthK + P.widthK * (w / 600));
}

/** Множник ціни верхнього модуля за висотою (720 — базова). */
export function upperK(h, P) {
  return Math.max(0.6, 1 + (h - P.upperBase) * P.upperPerMM);
}

/**
 * Висоти кухні, мм від підлоги: низ = 820 (+51 Gola) + стільниця, фартух 600, верх «авто» — до стелі
 * (мінус опуск 10 мм або карниз від 70 мм із зазором 3–5 мм), пенали — до верху верхніх.
 */
export function heights(c, P) {
  const plinth = P.plinth;
  const wt = P.worktop[c.worktop]?.t ?? 38;
  const gola = c.handles === 'gola' ? P.golaH : 0;
  const lowTop = P.lowerTotal + gola + wt;
  const lowBody = P.lowerTotal - plinth + gola;
  const upBottom = lowTop + P.apron;
  const room = Math.min(4000, Math.max(2000, +c.roomH || P.roomH));
  const cc = P.cornice?.[c.cornice];
  const corn = cc && cc.h ? { ...cc, gap: P.corniceGap } : null;
  const gap = corn ? corn.h + corn.gap : P.ceilGap;
  const auto = !c.upperMode || c.upperMode === 'auto';
  const upH = Math.max(300, Math.round(auto ? room - upBottom - gap : +c.upperH || 720));
  const upTop = upBottom + upH;
  return { plinth, wt, gola, lowTop, lowBody, upBottom, upH, upTop, room, gap, corn, auto, tallH: upTop - plinth };
}

/** Скільки фасадів у модулі (для ручок). */
export function frontsOf(def, w) {
  if (!def) return 0;
  if (def.fronts != null) return def.fronts;
  return w > 650 ? 2 : 1;
}

/**
 * Ціна від собівартості, як у «Кошторис_<N>.xlsx»: деталі рахуються по Віяру — плита (ціна листа / площа × slabK),
 * порізка (периметр × cutK × ціна м.п.), крайка 0,8 по периметру (стрічка × 1,2 + крайкування), свердління (шт),
 * ХДФ з порізкою. Фасади з ДСП/AGT — так само за листом виробника «від–до»; МДФ (плівка, фарба) — готовий фасад за м².
 * Сума матеріалів × націнка (1,5) = ціна «під ключ».
 * cfg: { lower, upper, facade, hardware, drawers, handles, worktop, cornice, options, roomH, upperMode, upperH }
 * Повертає { total, low, high, lines:[{name, sum}], lowerLen, upperLen, fronts, area }.
 */
export function estimate(cfg, P, over = {}) {
  const c = { ...cfg, ...over };
  const C = P.cost;
  const V = C.viyar;
  const g = heights(c, P);
  const A = (a, b) => (Math.max(0, a) * Math.max(0, b)) / 1e6;
  const L = (a, b) => (2 * (Math.max(0, a) + Math.max(0, b))) / 1000;
  const tier = C.hinge[c.hardware] != null ? c.hardware : 'mid';
  const dr = C.drawers[c.drawers] || C.drawers.metabox;
  const fr = C.facades[c.facade] || Object.values(C.facades)[0];
  const lowH = g.lowBody, fH = lowH - g.gola, D = 560, UD = 300;
  const hingesFor = (h) => (h <= 900 ? 2 : h <= 1600 ? 3 : 4);
  // q — кількості: ДСП корпусу (м², периметр під порізку, e — крайка лише по лицьовому торцю), ХДФ, фасади, отвори
  const q = { a: 0, p: 0, e: 0, holes: 0, hdf: 0, hdfP: 0, fa: 0, fp: 0, fHoles: 0, glass: 0 };
  const s = { hinges: 0, lifts: 0, drawers: 0, misc: 0, kits: 0 };
  let fronts = 0, drawerMods = 0, lowerLen = 0, tallLen = 0, nTall = 0;
  // Деталь корпусу a×b: перший розмір — лицьовий (видимий) торець, тільки його крайкуємо; ріжемо по всьому периметру
  const cp = (a, b, n = 1) => { q.a += n * A(a, b); q.p += n * L(a, b); q.e += (n * Math.max(0, a)) / 1000; };
  const back = (w, h, n = 1) => { q.hdf += n * A(w, h); q.hdfP += n * L(w, h); };
  const fp = (w, h, n = 1) => { q.fa += n * A(w, h); q.fp += n * L(w, h); };
  const box = (w, h, d, shelves = 0) => { cp(h, d, 2); cp(w, d, 2); cp(w, d - 20, shelves); back(w, h); q.holes += V.holesBox + V.holesShelf * shelves; };
  const doors = (n, w, h, glass = false) => {
    const k = hingesFor(h);
    if (glass) q.glass += n * A(w, h); else { fp(w, h, n); q.fHoles += n * k; }
    q.holes += n * k * 2; // планка петлі на боковині
    s.hinges += n * k * C.hinge[tier];
    fronts += n;
  };
  for (const m of c.lower || []) {
    const d = P.lower[m.type];
    if (!d) continue;
    const w = m.w;
    if (d.appliance) {
      if (d.tall) { box(w, 450, D); doors(1, w, 450); s.misc += C.fixings; tallLen += w; nTall++; }
      continue;
    }
    if (d.tall) {
      const H = g.tallH;
      nTall++; tallLen += w;
      box(w, H, D, 3);
      s.misc += C.legs + C.fixings;
      if (m.type === 'tech') { doors(1, w, 300); doors(1, w, Math.max(300, H - 1285)); cp(w, D, 2); }
      else {
        const a = fH, top = Math.min(450, Math.max(300, (H - a) * 0.25)), mid = H - a - top;
        doors(1, w, a); doors(1, w, mid, !!d.glass); doors(1, w, top, !!d.glass);
        if (m.type === 'fridge') s.kits += C.fridgeKit;
      }
      continue;
    }
    lowerLen += w;
    if (m.type === 'dish') { doors(1, w, fH); s.hinges -= 2 * C.hinge[tier]; q.fHoles -= 2; s.kits += C.dishKit; continue; }
    const bw = m.type === 'corner' ? d.widths[0] : w;
    cp(lowH, D, 2); cp(bw, D); cp(bw, 100, 2);
    back(bw, lowH);
    q.holes += V.holesBox;
    s.misc += C.legs + C.fixings;
    const n = d.fronts ?? (w > 650 ? 2 : 1);
    if (['drawers', 'drawers2', 'hob'].includes(m.type)) {
      drawerMods++;
      fp(w, fH / n, n);
      fronts += n;
      q.holes += n * V.holesDrawer;
      s.drawers += n * drawerPrice(dr, D);
      if (dr.box) { cp(D - 60, 150, 2 * n); cp(w - 80, 150, 2 * n); back(w - 80, D - 60, n); }
    } else if (m.type === 'oven') { fp(w, 160); fronts++; q.holes += V.holesDrawer; s.drawers += drawerPrice(dr, D); }
    else if (m.type === 'corner') { cp(bw, D - 20); q.holes += V.holesShelf; doors(1, m.f || 500, fH); }
    else if (m.type === 'cargo') { doors(1, w, fH); s.hinges -= 2 * C.hinge[tier]; q.fHoles -= 2; s.kits += C.cargo[tier]; }
    else { if (m.type !== 'sink') { cp(w, D - 20); q.holes += V.holesShelf; } doors(n, w / n, fH); }
  }
  const H = g.upH;
  let upperLen = 0;
  for (const m of c.upper || []) {
    const d = P.upper[m.type];
    if (!d) continue;
    const w = m.w;
    upperLen += w;
    s.misc += C.hangers + C.fixings;
    const n = d.fronts ?? (w > 650 ? 2 : 1);
    if (m.type === 'hood' || m.type === 'hoodIn') {
      const h = m.type === 'hood' ? H * 0.55 : H - 70;
      box(w, h, UD, 1); doors(1, w, h);
    } else if (m.type === 'shelf') box(w, H, UD - 20, Math.max(1, Math.floor(H / 360) - 1));
    else {
      box(w, H, UD, Math.max(1, Math.floor(H / 360) - 1));
      if (m.type === 'lift') { fp(w, H / 2, 2); fronts += 2; q.fHoles += 4; s.lifts += C.lift[tier]; }
      else doors(n, w / n, H, !!d.glass);
    }
  }
  // Цоколь у декор фасаду + видимі бокові панелі на двох кінцях кухні (низ + верх або пенал)
  if (lowerLen + tallLen > 0) {
    fp(lowerLen + tallLen, 100);
    if (nTall) fp(D, g.tallH, 2);
    else { fp(D, lowH, 2); if (upperLen) fp(UD, H, 2); }
  }
  // Корпус по Віяру: плита + крайка (матеріал) і порізка + крайкування + свердління (послуги)
  const dspM2 = (V.dspSheet / V.sheetArea) * V.slabK;
  const hdfM2 = (V.hdfSheet / V.sheetArea) * V.slabK;
  // Матеріал корпусу: ДСП Kronospan (плита Віяра) або Egger (як у фасадів Egger — плита за м², крайка з порізкою)
  const eg = c.carcass === 'egger' && C.facades?.egger;
  // Націнка — лише на матеріали (плита, крайка, ХДФ); послуги Віяра (порізка, крайкування, свердління) — як є
  const carcMat = eg
    ? q.a * (((eg.sheet[0] + eg.sheet[1]) / 2 / eg.area) * V.slabK) + q.e * eg.tape * V.tapeK + q.hdf * hdfM2
    : q.a * dspM2 + q.e * V.edgeTape * V.tapeK + q.hdf * hdfM2;
  const carcSrv = q.p * V.cutK * (eg ? eg.cut : V.cutM) + q.e * (eg ? eg.edging : V.edgingM) + q.holes * V.drill + q.hdfP * V.cutK * V.hdfCutM;
  // Фасади: ДСП/AGT — лист «від–до» + крайка по периметру (матеріал, з націнкою) + порізка, крайкування, отвори (послуги, без);
  // МДФ — готовий фасад Віяра за м² за повною ціною, без націнки
  const k = C.markup;
  const facadeCost = (i) => {
    if (fr.m2) return q.fa * fr.m2[i] + q.fHoles * (fr.drill || V.drill);
    const m2 = (fr.sheet[i] / fr.area) * V.slabK;
    return (q.fa * m2 + q.fp * fr.tape * V.tapeK) * k + q.fp * (fr.edging + V.cutK * fr.cut) + q.fHoles * fr.drill;
  };
  const fLo = facadeCost(0), fHi = facadeCost(1);
  const lines = [];
  const add = (name, cost, kk = k) => {
    if (!(cost > 0)) return;
    const l = lines.find((x) => x.name === name);
    if (l) l.sum += cost * kk; else lines.push({ name, sum: cost * kk });
  };
  const hk = C.hwK ?? k; // націнка на фурнітуру (менша, ніж на виготовлення)
  const FUR = 'Фурнітура: петлі, ящики, кріплення';
  add(eg ? 'Корпуси (ДСП Egger)' : 'Корпуси', carcMat);
  add(eg ? 'Корпуси (ДСП Egger)' : 'Корпуси', carcSrv, 1);
  // Кріплення на кухню — у межах fixMin…fixMax (з націнкою це ~4–6 тис.), росте з кількістю модулів
  if (s.misc > 0) add(FUR, Math.min(C.fixMax, Math.max(C.fixMin, C.fixBase + s.misc * C.fixK)), hk);
  add(FUR, s.kits, hk);
  const FAC = `Фасади: ${P.facade[c.facade]?.name || ''}`;
  add(FAC, (fLo + fHi) / 2, 1); // націнка вже всередині facadeCost
  add(FAC, q.glass * C.glassM2);
  add(FUR, s.hinges, hk);
  add(FUR, s.lifts, hk);
  add(FUR, s.drawers, hk);
  const wt = C.worktop[c.worktop];
  add('Стільниця', (wt || 0) * (lowerLen / 1000), c.worktop === 'hpl' ? 1 : k); // HPL — за собівартістю
  if (c.handles === 'gola') add('Профіль Gola', C.golaM * (lowerLen / 1000 + drawerMods * 0.6 + nTall * 0.3), hk);
  else add(FUR, C.handle * fronts, hk); // ручки — у фурнітурі, окремим рядком не показуємо
  // Опції одним рядком, назва перелічує вибране: «Підсвітка, сушка, лоток, карниз»
  // Планка до стелі / карниз — як обрамлення шафи: 18 — смуга ДСП торцем наперед (RETURN у глибину);
  // карниз h — та сама смуга RETURN + лицьова планка завширшки h. ДСП, крайка й порізка — по Віяру
  const ch = P.cornice?.[c.cornice]?.h || 0, cLen = upperLen + tallLen;
  const e = { a: 0, p: 0 };
  if (ch && cLen) { e.a += A(cLen, RETURN); e.p += L(cLen, RETURN); if (ch > 18) { e.a += A(cLen, ch); e.p += L(cLen, ch); } }
  // планка/карниз: усі торці на виду — крайка по периметру; послуги (порізка, крайкування) без націнки — тому ділимо на k
  const cn = e.a * dspM2 + e.p * V.edgeTape * V.tapeK + (e.a ? C.fixings : 0) + (e.p * (V.cutK * V.cutM + V.edgingM)) / k;
  const o = c.options || {};
  const ex = [];
  if (o.led && upperLen) ex.push(['підсвітка', C.ledM * (upperLen / 1000)]);
  if (o.drying) ex.push(['сушка', C.drying]);
  if (o.tray) ex.push(['лоток для приборів', C.tray * Math.max(1, drawerMods)]);
  if (cn > 0) ex.push([ch > 18 ? 'карниз' : 'планка до стелі', cn]);
  if (ex.length) {
    const t = ex.map((e) => e[0]).join(', ');
    add(t[0].toUpperCase() + t.slice(1), ex.reduce((a, e) => a + e[1], 0));
  }
  const rank = (n) => ['Корпуси', 'Фасади', 'Фурнітура', 'Стільниця'].findIndex((p) => n.startsWith(p)) + 1 || 9;
  lines.sort((x, y) => rank(x.name) - rank(y.name));
  const total = lines.reduce((a, l) => a + l.sum, 0);
  const fSpread = (fHi - fLo) / 2;
  const r = P.round || 1;
  return {
    total, lines, fronts, mount: Math.round((total * (C.mountK ?? 0.1)) / 100) * 100, lowerLen: lowerLen / 1000, upperLen: upperLen / 1000, area: q.a + q.hdf,
    low: Math.floor(((total - fSpread) * (1 - C.spread)) / r) * r,
    high: Math.ceil(((total + fSpread) * (1 + C.spread)) / r) * r,
  };
}

/**
 * Стіни кухні в плані (мм, x праворуч, y до глядача): пряма — одна задня; Г — задня + права;
 * П — ліва (знизу вгору) + задня + права. Кожна: start, d (напрям уздовж), n (від стіни в кімнату), len, off (зайнято кутом).
 */
export function wallsOf(shape, lens, P) {
  const L = lens.map((x) => Math.max(0, +x || 0));
  const cd = P.cornerDepth;
  if (shape === 'corner') {
    return [
      { start: [0, 0], d: [1, 0], n: [0, 1], len: L[0], off: 0 },
      { start: [L[0], 0], d: [0, 1], n: [-1, 0], len: L[1], off: cd },
    ];
  }
  if (shape === 'u') {
    return [
      { start: [0, L[0]], d: [0, -1], n: [1, 0], len: L[0], off: 0 },
      { start: [0, 0], d: [1, 0], n: [0, 1], len: L[1], off: cd },
      { start: [L[1], 0], d: [0, 1], n: [-1, 0], len: L[2], off: cd },
    ];
  }
  return [{ start: [0, 0], d: [1, 0], n: [0, 1], len: L[0], off: 0 }];
}

/**
 * Розкладка модулів по стінах: низ (з пеналами) іде підряд від початку першої стіни; верх — так само,
 * але оминає пенали. Позиція s — уздовж «шляху» (сума корисних довжин стін).
 * Повертає { walls, cap, lower:[{m,i,wall,a,b}], upper:[…], lowerEnd, upperEnd }.
 */
export function layout(cfg, P, shape, lens) {
  const walls = wallsOf(shape, lens, P);
  let acc = 0;
  for (const w of walls) { w.cap = Math.max(0, w.len - w.off); w.s0 = acc; acc += w.cap; }
  const cap = acc;
  const at = (s, len) => {
    // На якій стіні модуль (за початком); a, b — від початку корисної частини стіни
    let wi = walls.findIndex((w) => s < w.s0 + w.cap - 0.5);
    if (wi < 0) wi = walls.length - 1;
    const w = walls[wi];
    return { wall: wi, a: s - w.s0, b: s - w.s0 + len };
  };
  const lower = [];
  let s = 0;
  const tallSpans = [];
  (cfg.lower || []).forEach((m, i) => {
    // Модуль, що не влазить у залишок стіни, переходить на наступну (кут)
    const wi = walls.findIndex((w) => s < w.s0 + w.cap - 0.5);
    if (wi >= 0 && wi < walls.length - 1 && s + m.w > walls[wi].s0 + walls[wi].cap + 0.5) s = walls[wi + 1].s0;
    lower.push({ m, i, ...at(s, m.w), s });
    if (P.lower[m.type]?.tall) tallSpans.push([s, s + m.w]);
    s += m.w;
  });
  const lowerEnd = s;
  const upper = [];
  s = 0;
  (cfg.upper || []).forEach((m, i) => {
    for (let guard = 0; guard < 20; guard++) {
      const wi = walls.findIndex((w) => s < w.s0 + w.cap - 0.5);
      if (wi >= 0 && wi < walls.length - 1 && s + m.w > walls[wi].s0 + walls[wi].cap + 0.5) { s = walls[wi + 1].s0; continue; }
      const hit = tallSpans.find(([a, b]) => s < b - 0.5 && s + m.w > a + 0.5);
      if (hit) { s = hit[1]; continue; }
      break;
    }
    upper.push({ m, i, ...at(s, m.w), s });
    s += m.w;
  });
  return { walls, cap, lower, upper, lowerEnd, upperEnd: s };
}

/** Найближча стандартна ширина з тих, що влазять. */
const fitW = (free, list) => list.filter((x) => x <= free).pop();

/**
 * Автозаповнення за довжиною стін: холодильник (вбудований у пеналі або окремий) на початку першої стіни,
 * мийка + посудомийка, духовка з варильною (на іншій стіні, якщо є), шухляди, решта — двері; кути — кутові.
 * Верх повторює ширини низу (над пеналами нічого), над духовкою / варильною — витяжка.
 */
export function autofill(shape, lens, P, { fridge = true } = {}) {
  const walls = wallsOf(shape, lens, P);
  const n = walls.length;
  const CW = P.lower.corner.widths[0];
  const W = walls.map((w, wi) => {
    let free = Math.max(0, w.len - w.off);
    const corner = wi < n - 1 && free >= CW;
    if (corner) free -= CW;
    return { free, corner, head: [], mid: [], tail: [] };
  });
  if (W[0].free >= (n > 1 ? 600 : 1200)) { W[0].head.push({ type: fridge ? 'fridge' : 'fridgeFree', w: 600 }); W[0].free -= 600; }
  // Мийка — на стіну з найбільшим вільним місцем (для П за рівності — центральна)
  let sw = n === 3 ? 1 : 0;
  W.forEach((x, i) => { if (x.free > W[sw].free) sw = i; });
  const sinkW = W[sw].free >= 1400 ? 800 : 600;
  if (W[sw].free >= sinkW) { W[sw].head.push({ type: 'sink', w: sinkW }); W[sw].free -= sinkW; }
  // Духовка з варильною — на іншу стіну з найбільшим місцем, інакше на ту ж
  let ow = -1;
  W.forEach((x, i) => { if (i !== sw && x.free >= 1200 && (ow < 0 || x.free > W[ow].free)) ow = i; });
  if (ow < 0) ow = sw;
  if (W[ow].free >= 600) { W[ow].tail.push({ type: 'oven', w: 600 }); W[ow].free -= 600; }
  // Посудомийка поруч з мийкою
  const dishW = W[sw].free >= 600 ? 600 : W[sw].free >= 450 ? 450 : 0;
  if (dishW) { W[sw].head.push({ type: 'dish', w: dishW }); W[sw].free -= dishW; }
  // Шухляди — одна тумба, ближче до варильної
  const dw = W[ow].free >= 600 ? ow : W.findIndex((x) => x.free >= 600);
  if (dw >= 0) { W[dw].mid.push({ type: 'drawers', w: 600 }); W[dw].free -= 600; }
  const lower = [];
  W.forEach((x, wi) => {
    let free = x.free;
    const doors = [];
    while (free >= 300) {
      const ww = free >= 1050 ? 600 : free >= 900 ? 450 : fitW(free, P.widths);
      if (!ww) break;
      doors.push({ type: 'door', w: ww });
      free -= ww;
    }
    // Залишок до 300 мм — у ширину дверей чи шухляд (нестандартний розмір)
    const adj = doors[doors.length - 1] || x.mid[0] || x.head.find((m) => m.type === 'sink');
    if (free > 0 && adj) adj.w += free;
    // Порядок на стіні: холодильник, мийка, посудомийка, шухляди, двері, духовка; кут — у кінці
    const row = [...x.head, ...x.mid, ...(x.tail.length ? doors : []), ...x.tail, ...(x.tail.length ? [] : doors)];
    if (x.corner) row.push({ type: 'corner', w: CW, f: 500 });
    lower.push(...row);
  });
  const upper = [];
  for (const m of lower) {
    const d = P.lower[m.type];
    if (!d || d.tall) continue;
    upper.push({ type: ['oven', 'hob', 'hobDoor'].includes(m.type) ? 'hoodIn' : 'door', w: m.w });
  }
  return { lower, upper };
}

/** Чи можна модулю міняти ширину при підгонці (двері, шухляди, мийка, полиці — без свого списку ширин). */
export const adjustable = (def) => !!def && !def.fixed && !def.tall && !def.widths;

/**
 * Підгонка в розмір: модуль i ряду row змінив ширину з oldW — різницю забирають наступні модулі
 * на тій самій стіні (зліва направо), а якщо їх нема — попередні. Мінімум 150 мм.
 */
export function refit(cfg, P, shape, lens, row, i, oldW) {
  const list = cfg[row];
  const m = list[i];
  let delta = m.w - oldW;
  if (!delta) return;
  const newW = m.w;
  m.w = oldW;
  const lay = layout(cfg, P, shape, lens);
  m.w = newW;
  const wall = lay[row].find((p) => p.i === i)?.wall;
  const same = lay[row].filter((p) => p.wall === wall && p.i !== i && adjustable(P[row][p.m.type])).map((p) => p.i);
  const order = [...same.filter((j) => j > i), ...same.filter((j) => j < i).reverse()];
  for (const j of order) {
    if (!delta) break;
    const o = list[j];
    const nw = Math.min(1200, Math.max(150, o.w - delta));
    delta -= o.w - nw;
    if (nw !== o.w) { o.w = nw; o.own = !P.widths.includes(nw); }
  }
}
