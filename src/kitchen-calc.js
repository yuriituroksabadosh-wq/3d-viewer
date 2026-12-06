// Розрахунок конструктора кухні: модулі → орієнтовна ціна «під ключ» (вилка). Ціни — kitchen-prices.json.

/** Ціна модуля з поправкою на ширину (price — за 600 мм). */
export function modulePrice(def, w, P) {
  const k = 1 - P.widthK + P.widthK * (w / 600);
  return def.price * k;
}

/** Скільки фасадів у модулі (для ручок / push). */
export function frontsOf(def, w) {
  if (def.fronts != null) return def.fronts;
  return w > 650 ? 2 : 1;
}

const sum = (a) => a.reduce((s, x) => s + x, 0);

/**
 * cfg: { lower:[{type,w}], upper:[{type,w}], tall:[{type,w}], upperH, facade, hardware, handles, worktop, options:{led,drying,apron} }
 * Повертає { total, low, high, lines:[{name, sum}], lowerLen, upperLen, fronts }.
 */
export function estimate(cfg, P) {
  const lines = [];
  const facadeK = P.facade[cfg.facade]?.k ?? 1;
  const hwK = P.hardware[cfg.hardware]?.k ?? 1;
  const hK = P.upperHeight[String(cfg.upperH)] ?? 1;
  const rows = [
    ['lower', 'Нижні модулі', 1],
    ['upper', 'Верхні модулі', hK],
    ['tall', 'Пенали', 1],
  ];
  let fronts = 0;
  for (const [row, title, k] of rows) {
    const list = (cfg[row] || []).filter((m) => P[row][m.type]);
    if (!list.length) continue;
    const s = sum(list.map((m) => modulePrice(P[row][m.type], m.w, P) * k * facadeK * hwK));
    fronts += sum(list.map((m) => frontsOf(P[row][m.type], m.w)));
    lines.push({ name: `${title} (${list.length} шт.)`, sum: s });
  }
  const lowerLen = sum((cfg.lower || []).map((m) => m.w)) / 1000;
  const upperLen = sum((cfg.upper || []).map((m) => m.w)) / 1000;
  const wt = P.worktop[cfg.worktop];
  if (wt && lowerLen) lines.push({ name: `Стільниця: ${wt.name}`, sum: wt.perM * lowerLen });
  const hd = P.handles[cfg.handles];
  if (hd) {
    const s = (hd.perM || 0) * lowerLen + (hd.perFront || 0) * fronts;
    if (s) lines.push({ name: hd.name, sum: s });
  }
  for (const [key, on] of Object.entries(cfg.options || {})) {
    const o = P.options[key];
    if (!on || !o) continue;
    const len = o.of === 'upper' ? upperLen : lowerLen;
    const s = o.perM ? o.perM * len : o.price || 0;
    if (s) lines.push({ name: o.name, sum: s });
  }
  const total = sum(lines.map((l) => l.sum));
  const r = P.round || 1;
  const low = Math.floor((total * (1 - P.range)) / r) * r;
  const high = Math.ceil((total * (1 + P.range)) / r) * r;
  return { total, low, high, lines, lowerLen, upperLen, fronts };
}

/** Автозаповнення за довжиною стін: пенал під холодильник, мийка, посудомийка, шухляди, решта — двері. */
export function autofill(wallsMM, P, { fridge = true } = {}) {
  const total = wallsMM.reduce((s, x) => s + (x || 0), 0);
  const corners = Math.max(0, wallsMM.filter((x) => x > 0).length - 1);
  const tall = fridge && total >= 2400 ? [{ type: 'fridge', w: 600 }] : [];
  let free = total - tall.reduce((s, m) => s + m.w, 0) - corners * 1000;
  const lower = [];
  for (let c = 0; c < corners; c++) lower.push({ type: 'corner', w: 1000 });
  const plan = [['sink', 800], ['dish', 600], ['drawers', 600]];
  for (const [type, w] of plan) if (free >= w) { lower.push({ type, w }); free -= w; }
  // Решта — двері по 400–600 (без дрібних залишків)
  while (free >= 300) {
    const w = free >= 1000 ? 600 : free >= 600 ? (free >= 900 ? 450 : 600) : Math.floor(free / 50) * 50;
    const ww = P.widths.includes(w) ? w : P.widths.filter((x) => x <= free).pop();
    if (!ww) break;
    lower.push({ type: free >= 600 && lower.filter((m) => m.type === 'drawers').length < 2 && lower.length % 3 === 2 ? 'drawers' : 'door', w: ww });
    free -= ww;
  }
  const upLen = lower.filter((m) => m.type !== 'corner').reduce((s, m) => s + m.w, 0);
  const upper = [];
  let u = upLen;
  while (u >= 300) {
    const w = u >= 600 ? 600 : P.widths.filter((x) => x <= u).pop();
    if (!w) break;
    upper.push({ type: upper.length === 2 ? 'hood' : 'door', w });
    u -= w;
  }
  return { lower, upper, tall };
}
