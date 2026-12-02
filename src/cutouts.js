// Вирізи деталі (П, Г, дуги, кола, вирізи всередині) — окремий аркуш: загальний вид з прив'язками
// і збільшені вузли з розмірами кожного вирізу (навіть дрібного).
// Контур з експорту: відрізки [x1,y1,x2,y2,номер елемента]; дуги й кола — ламаною з одним номером.

const EPS = 0.3;
const near = (a, b) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;
const r1 = (n) => Math.round(n * 10) / 10;
const LETTERS = 'АБВГДЕЖИКЛМНПРСТУФХЦЧШЩЮЯ';

function circle3(p, q, r) {
  const ax = p[0], ay = p[1], bx = q[0], by = q[1], cx = r[0], cy = r[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const x = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const y = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { cx: x, cy: y, r: Math.hypot(ax - x, ay - y) };
}

/** Елементи контуру: лінії та дуги (центр, радіус), коло — full. */
function elementsOf(panel) {
  const m = new Map();
  (panel.c || []).forEach((s, k) => {
    const key = s.length > 4 ? s[4] : `s${k}`;
    if (!m.has(key)) m.set(key, []);
    m.get(key).push(s);
  });
  return [...m.values()].map((segs) => {
    const pts = [[segs[0][0], segs[0][1]], ...segs.map((s) => [s[2], s[3]])];
    const el = { pts, a: pts[0], b: pts[pts.length - 1] };
    if (segs.length > 1) {
      const n = pts.length - 1;
      el.full = near(el.a, el.b);
      const c = el.full ? circle3(pts[0], pts[Math.round(n / 3)], pts[Math.round(2 * n / 3)]) : circle3(pts[0], pts[Math.round(n / 2)], pts[n]);
      if (c) {
        // Координати в експорті округлені до 0.1 → радіус «9.9»; середній по всіх точках і до кроку 0.5
        const avg = pts.reduce((s, q) => s + Math.hypot(q[0] - c.cx, q[1] - c.cy), 0) / pts.length;
        const snap = Math.round(avg * 2) / 2;
        c.r = Math.abs(avg - snap) < 0.35 ? snap : avg;
        el.arc = c;
      }
    }
    return el;
  });
}

/** Елементи → замкнені контури (кожен — список елементів з напрямком обходу). */
function loopsOf(els) {
  const left = els.slice();
  const loops = [];
  while (left.length) {
    const e = left.shift();
    const loop = [{ ...e }];
    if (e.full) { loops.push(loop); continue; }
    const start = e.a;
    let end = e.b, grown = true;
    while (grown && !near(start, end)) {
      grown = false;
      for (let i = 0; i < left.length; i++) {
        const t = left[i];
        if (near(t.a, end)) { loop.push({ ...t }); end = t.b; }
        else if (near(t.b, end)) { const pts = t.pts.slice().reverse(); loop.push({ ...t, pts, a: pts[0], b: pts[pts.length - 1] }); end = t.a; }
        else continue;
        left.splice(i, 1);
        grown = true;
        break;
      }
    }
    loops.push(loop);
  }
  const box = (l) => bboxOf(l.flatMap((e) => e.pts));
  return loops.map((l) => ({ l, bx: box(l) })).sort((p, q) => (q.bx.x1 - q.bx.x0) * (q.bx.y1 - q.bx.y0) - (p.bx.x1 - p.bx.x0) * (p.bx.y1 - p.bx.y0)).map((o) => o.l);
}

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1 };
}

/** Вирізи деталі: { loops, features:[{els, box, hole, touch:{L,R,B,T}, sig}] }. */
export function cutoutFeatures(panel) {
  const W = panel.w, L = panel.l;
  const loops = loopsOf(elementsOf(panel));
  const features = [];
  if (!loops.length) return { loops, features };
  const onEdge = (e) => {
    if (e.arc) return false;
    const [a, b] = [e.a, e.b];
    return (Math.abs(a[0]) < EPS && Math.abs(b[0]) < EPS) || (Math.abs(a[0] - W) < EPS && Math.abs(b[0] - W) < EPS)
      || (Math.abs(a[1]) < EPS && Math.abs(b[1]) < EPS) || (Math.abs(a[1] - L) < EPS && Math.abs(b[1] - L) < EPS);
  };
  const add = (els, hole) => {
    const pts = els.flatMap((e) => e.pts);
    const box = bboxOf(pts);
    const touch = { L: false, R: false, B: false, T: false };
    if (!hole) for (const [x, y] of pts) {
      if (Math.abs(x) < EPS) touch.L = true;
      if (Math.abs(x - W) < EPS) touch.R = true;
      if (Math.abs(y) < EPS) touch.B = true;
      if (Math.abs(y - L) < EPS) touch.T = true;
    }
    // Підпис форми — однакові вирізи креслимо одним вузлом
    const sig = (hole ? 'h' : 'e') + els.map((e) => (e.arc ? `a${r1(e.arc.r)}` : `l${r1(e.b[0] - e.a[0])},${r1(e.b[1] - e.a[1])}`)).join(';');
    features.push({ els, box, hole, touch, sig });
  };
  // Зовнішній контур: ділянки між відрізками, що лежать на габариті
  const outer = loops[0];
  const n = outer.length;
  const start = outer.findIndex(onEdge);
  if (start >= 0) {
    let run = [];
    for (let k = 1; k <= n; k++) {
      const e = outer[(start + k) % n];
      if (onEdge(e)) { if (run.length) add(run, false); run = []; } else run.push(e);
    }
    if (run.length) add(run, false);
  }
  // Внутрішні контури — вирізи всередині деталі
  for (const l of loops.slice(1)) add(l, true);
  return { loops, features };
}

// ---------------- Креслення ----------------

/** Аркуші вирізів для списку деталей [{p, n}]. env — помічники аркуша з block-sheet. */
export function cutoutPages(list, env) {
  const pages = [];
  for (const { p, n } of list) {
    const { loops, features } = cutoutFeatures(p);
    if (!features.length) continue;
    // Однакові вирізи — один вузол, кілька літер
    const groups = [];
    features.forEach((f, i) => {
      f.letter = LETTERS[i % LETTERS.length] + (i >= LETTERS.length ? Math.floor(i / LETTERS.length) : '');
      const g = groups.find((x) => x.sig === f.sig);
      if (g) g.list.push(f); else groups.push({ sig: f.sig, list: [f] });
    });
    for (let k = 0; k < groups.length; k += 4) pages.push(cutoutPage(p, n, loops, features, groups.slice(k, k + 4), env));
  }
  return pages;
}

function cutoutPage(p, n, loops, features, groups, env) {
  const { W, H, M, stampTop, newPage, FONT, INK, fmt, fit, DPI } = env;
  const ctx = newPage();
  ctx.fillStyle = INK;
  ctx.font = `800 22px ${FONT}`;
  ctx.fillText(fit(ctx, `Вирізи · Поз. ${p.art || '—'} · ${p.name || 'Деталь'}`, W - 2 * M - 200), M, M + 22);
  ctx.textAlign = 'right';
  ctx.fillText(`К-сть ${n}`, W - M, M + 22);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#6f685c';
  ctx.font = `600 14px ${FONT}`;
  ctx.fillText(fit(ctx, `${fmt(p.l)} × ${fmt(p.w)} × ${fmt(p.t)} мм · ${p.mat || ''} · розміри в мм, вигляд з пласті А`, W - 2 * M), M, M + 44);

  const top = M + 60, gap = 14, CW = W - 2 * M, CH = stampTop - top;
  // Загальний вид ліворуч (висока деталь) або смугою зверху (довга — стільниця, цоколь): де він більший
  const ow = Math.round(CW * 0.4), bandH = Math.round(CH * 0.4);
  const sLeft = Math.min((ow - 120) / p.w, (CH - 140) / p.l), sTop = Math.min((CW - 120) / p.w, (bandH - 140) / p.l);
  let area, nodes;
  if (sTop > sLeft * 1.3) {
    area = { x: M, y: top, w: CW, h: bandH };
    nodes = { x: M, y: top + bandH + gap, w: CW, h: CH - bandH - gap, cols: groups.length, rows: 1 };
  } else {
    // Вузли праворуч: 1 — на всю висоту, 2 — один під одним, 3–4 — сіткою 2×2
    area = { x: M, y: top, w: ow, h: CH };
    nodes = { x: M + ow + gap, y: top, w: CW - ow - gap, h: CH, cols: groups.length > 2 ? 2 : 1, rows: groups.length > 1 ? 2 : 1 };
  }
  overview(ctx, p, loops, features, area, env);
  const cw = (nodes.w - (nodes.cols - 1) * gap) / nodes.cols, ch = (nodes.h - (nodes.rows - 1) * gap) / nodes.rows;
  groups.forEach((g, i) => {
    const cx = nodes.x + (i % nodes.cols) * (cw + gap), cy = nodes.y + Math.floor(i / nodes.cols) * (ch + gap);
    detail(ctx, p, loops, g, { x: cx, y: cy, w: cw, h: ch }, env);
  });
  return ctx.canvas;
}

const ACC = '#c0392b';

function shapePath(ctx, loops, T) {
  ctx.beginPath();
  for (const l of loops) {
    let first = true;
    for (const e of l) for (const pt of e.pts) {
      const [x, y] = T(pt);
      if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

function strokeEls(ctx, els, T) {
  ctx.beginPath();
  for (const e of els) e.pts.forEach((pt, i) => { const [x, y] = T(pt); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  ctx.stroke();
}

/** Лінійний розмір: горизонтальний (axis 'h', лінія на висоті at) або вертикальний ('v', на x = at). */
function dim(ctx, env, a, b, axis, at, text) {
  const { FONT, INK } = env;
  ctx.save();
  ctx.strokeStyle = '#4a4a4a';
  ctx.fillStyle = INK;
  ctx.lineWidth = 1;
  const tick = (x, y) => { ctx.moveTo(x - 4, y + 4); ctx.lineTo(x + 4, y - 4); };
  ctx.beginPath();
  if (axis === 'h') {
    const s = Math.sign(at - a[1]) || 1, s2 = Math.sign(at - b[1]) || 1;
    ctx.moveTo(a[0], a[1] + s * 3); ctx.lineTo(a[0], at + s * 5);
    ctx.moveTo(b[0], b[1] + s2 * 3); ctx.lineTo(b[0], at + s2 * 5);
    ctx.moveTo(Math.min(a[0], b[0]) - 6, at); ctx.lineTo(Math.max(a[0], b[0]) + 6, at);
    tick(a[0], at); tick(b[0], at);
  } else {
    const s = Math.sign(at - a[0]) || 1, s2 = Math.sign(at - b[0]) || 1;
    ctx.moveTo(a[0] + s * 3, a[1]); ctx.lineTo(at + s * 5, a[1]);
    ctx.moveTo(b[0] + s2 * 3, b[1]); ctx.lineTo(at + s2 * 5, b[1]);
    ctx.moveTo(at, Math.min(a[1], b[1]) - 6); ctx.lineTo(at, Math.max(a[1], b[1]) + 6);
    tick(at, a[1]); tick(at, b[1]);
  }
  ctx.stroke();
  ctx.font = `700 15px ${FONT}`;
  const tw = ctx.measureText(text).width;
  const len = axis === 'h' ? Math.abs(b[0] - a[0]) : Math.abs(b[1] - a[1]);
  // Короткий розмір — текст за межею розмірної лінії
  const inside = len > tw + 12;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  if (axis === 'h') {
    const mx = inside ? (a[0] + b[0]) / 2 : Math.max(a[0], b[0]) + 10 + tw / 2;
    ctx.fillStyle = '#fff'; ctx.fillRect(mx - tw / 2 - 2, at - 18, tw + 4, 15);
    ctx.fillStyle = INK; ctx.fillText(text, mx, at - 3);
  } else {
    const my = inside ? (a[1] + b[1]) / 2 : Math.min(a[1], b[1]) - 10 - tw / 2;
    ctx.translate(at, my);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#fff'; ctx.fillRect(-tw / 2 - 2, -18, tw + 4, 15);
    ctx.fillStyle = INK; ctx.fillText(text, 0, -3);
  }
  ctx.restore();
}

/** Похилий розмір уздовж відрізка a→b, зсув off px по нормалі. */
function dimAligned(ctx, env, a, b, off, text) {
  const { FONT, INK } = env;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const nx = -(b[1] - a[1]) / L * off, ny = (b[0] - a[0]) / L * off;
  ctx.save();
  ctx.strokeStyle = '#4a4a4a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]); ctx.lineTo(a[0] + nx * 1.15, a[1] + ny * 1.15);
  ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] + nx * 1.15, b[1] + ny * 1.15);
  ctx.moveTo(a[0] + nx, a[1] + ny); ctx.lineTo(b[0] + nx, b[1] + ny);
  ctx.stroke();
  let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
  ctx.translate((a[0] + b[0]) / 2 + nx, (a[1] + b[1]) / 2 + ny);
  ctx.rotate(ang);
  ctx.font = `700 15px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = INK;
  ctx.fillText(text, 0, -3);
  ctx.restore();
}

/** Виноска з текстом (R, Ø) від точки pt у напрямку u. */
function leader(ctx, env, pt, u, text) {
  const { FONT, INK } = env;
  const L = Math.hypot(u[0], u[1]) || 1;
  const ex = pt[0] + u[0] / L * 34, ey = pt[1] + u[1] / L * 34;
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(pt[0], pt[1]); ctx.lineTo(ex, ey);
  ctx.font = `800 15px ${FONT}`;
  const tw = ctx.measureText(text).width;
  const right = u[0] >= 0;
  ctx.lineTo(ex + (right ? tw + 8 : -tw - 8), ey);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(pt[0], pt[1], 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.textAlign = right ? 'left' : 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(text, ex + (right ? 4 : -4), ey - 2);
  ctx.restore();
}

function tag(ctx, env, x, y, text) {
  ctx.save();
  ctx.font = `800 15px ${env.FONT}`;
  const r = Math.max(12, ctx.measureText(text).width / 2 + 6);
  ctx.fillStyle = ACC;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 1);
  ctx.restore();
}

function frame(ctx, a, title, env) {
  ctx.strokeStyle = '#d9d2c5';
  ctx.lineWidth = 1;
  ctx.strokeRect(a.x, a.y, a.w, a.h);
  ctx.fillStyle = env.INK;
  ctx.font = `800 17px ${env.FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(title, a.x + 10, a.y + 22);
}

/** Загальний вид деталі: габарит, вирізи з літерами, прив'язки вирізів від країв. */
function overview(ctx, p, loops, features, a, env) {
  const { fmt } = env;
  frame(ctx, a, 'Загальний вид', env);
  const W = p.w, L = p.l;
  // Скільки ярусів розмірів з кожного боку
  const tiers = { L: 1, R: 0, B: 1, T: 0 };
  for (const f of features) {
    if (f.hole) continue;
    if ((f.touch.T || f.touch.B) && !(f.touch.L || f.touch.R)) tiers[f.touch.T ? 'T' : 'B']++;
    if ((f.touch.L || f.touch.R) && !(f.touch.T || f.touch.B)) tiers[f.touch.R ? 'R' : 'L']++;
  }
  const step = 30, pad = 26;
  const mL = pad + tiers.L * step, mR = pad + tiers.R * step + 10, mT = 40 + tiers.T * step, mB = pad + tiers.B * step;
  const s = Math.min((a.w - mL - mR) / W, (a.h - mT - mB) / L);
  const ox = a.x + mL + ((a.w - mL - mR) - W * s) / 2, oy = a.y + mT + ((a.h - mT - mB) - L * s) / 2;
  const T = ([x, y]) => [ox + x * s, oy + (L - y) * s];
  shapePath(ctx, loops, T);
  ctx.fillStyle = '#f6f2e9';
  ctx.fill('evenodd');
  ctx.strokeStyle = '#2b2b2b';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.strokeStyle = ACC;
  ctx.lineWidth = 2.6;
  for (const f of features) strokeEls(ctx, f.els, T);
  // Габарит
  const used = { L: 1, R: 0, B: 1, T: 0 };
  dim(ctx, env, T([0, 0]), T([W, 0]), 'h', T([0, 0])[1] + pad + (tiers.B - 1) * step, fmt(W));
  dim(ctx, env, T([0, 0]), T([0, L]), 'v', T([0, 0])[0] - pad - (tiers.L - 1) * step, fmt(L));
  // Прив'язки
  for (const f of features) {
    const b = f.box;
    if (f.hole) {
      const round = f.els.length === 1 && f.els[0].full;
      const cx = round ? f.els[0].arc.cx : null, cy = round ? f.els[0].arc.cy : null;
      const yLine = T([0, round ? cy : (b.y0 + b.y1) / 2])[1], xLine = T([round ? cx : (b.x0 + b.x1) / 2, 0])[0];
      const hx = round ? cx : (b.x0 <= W - b.x1 ? b.x0 : b.x1);
      const vy = round ? cy : (b.y0 <= L - b.y1 ? b.y0 : b.y1);
      const ex = hx <= W - hx ? 0 : W, ey = vy <= L - vy ? 0 : L;
      if (Math.abs(hx - ex) > 0.05) dim(ctx, env, [T([ex, 0])[0], yLine], [T([hx, 0])[0], yLine], 'h', yLine, fmt(Math.abs(hx - ex)));
      if (Math.abs(vy - ey) > 0.05) dim(ctx, env, [xLine, T([0, ey])[1]], [xLine, T([0, vy])[1]], 'v', xLine, fmt(Math.abs(vy - ey)));
    } else {
      const onH = f.touch.T || f.touch.B, onV = f.touch.L || f.touch.R;
      if (onH && !onV) {
        const side = f.touch.T ? 'T' : 'B';
        const xe = b.x0 <= W - b.x1 ? 0 : W, xf = xe === 0 ? b.x0 : b.x1;
        const yEdge = side === 'T' ? L : 0;
        const at = T([0, yEdge])[1] + (side === 'T' ? -1 : 1) * (pad + used[side] * step);
        used[side]++;
        dim(ctx, env, T([xe, yEdge]), T([xf, yEdge]), 'h', at, fmt(Math.abs(xf - xe)));
      }
      if (onV && !onH) {
        const side = f.touch.R ? 'R' : 'L';
        const ye = b.y0 <= L - b.y1 ? 0 : L, yf = ye === 0 ? b.y0 : b.y1;
        const xEdge = side === 'R' ? W : 0;
        const at = T([xEdge, 0])[0] + (side === 'R' ? 1 : -1) * (pad + used[side] * step);
        used[side]++;
        dim(ctx, env, T([xEdge, ye]), T([xEdge, yf]), 'v', at, fmt(Math.abs(yf - ye)));
      }
    }
  }
  // Літери вирізів — біля вирізу, всередину від краю
  for (const f of features) {
    const b = f.box;
    let [x, y] = T([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
    if (f.hole) {
      // Над правим верхнім кутом вирізу — не на лініях прив'язок, що йдуть через центр
      [x, y] = T([b.x1, b.y1]);
      x += 16; y -= 16;
    } else {
      const off = 22;
      if (f.touch.R && !f.touch.L) x = T([b.x0, 0])[0] - off; else if (f.touch.L && !f.touch.R) x = T([b.x1, 0])[0] + off;
      if (f.touch.T && !f.touch.B) y = T([0, b.y0])[1] + off; else if (f.touch.B && !f.touch.T) y = T([0, b.y1])[1] - off;
    }
    tag(ctx, env, x, y, f.letter);
  }
}

/** Збільшений вузол: виріз з усіма розмірами (довжини ліній, габарит, R, Ø). */
function detail(ctx, p, loops, g, a, env) {
  const { fmt, DPI } = env;
  const f = g.list[0];
  const b = f.box;
  const fw = b.x1 - b.x0, fh = b.y1 - b.y0;
  const padMM = Math.max(8, Math.max(fw, fh) * 0.35);
  const R = { x0: b.x0 - padMM, x1: b.x1 + padMM, y0: b.y0 - padMM, y1: b.y1 + padMM };
  // Розміри: горизонтальні та вертикальні лінії вирізу, габарит вирізу; дуги — R
  const H = [], V = [], S = [], arcs = [];
  const has = (arr, v) => arr.some((d) => Math.abs(d.len - v) < 0.05);
  for (const e of f.els) {
    if (e.arc) { arcs.push(e); continue; }
    const dx = Math.abs(e.b[0] - e.a[0]), dy = Math.abs(e.b[1] - e.a[1]);
    if (dy < 0.05 && dx > 0.05) { if (!has(H, dx)) H.push({ len: dx, a: e.a, b: e.b }); }
    else if (dx < 0.05 && dy > 0.05) { if (!has(V, dy)) V.push({ len: dy, a: e.a, b: e.b }); }
    else if (dx > 0.05) S.push(e);
  }
  const round = f.els.length === 1 && f.els[0].full;
  if (!round) {
    if (fw > 0.05 && !has(H, fw)) H.push({ len: fw, a: [b.x0, b.y0], b: [b.x1, b.y0], box: true });
    if (fh > 0.05 && !has(V, fh)) V.push({ len: fh, a: [b.x0, b.y0], b: [b.x0, b.y1], box: true });
  }
  H.sort((p1, p2) => p1.len - p2.len);
  V.sort((p1, p2) => p1.len - p2.len);
  // Розміри — з боку порожнечі (з того краю, до якого виріз виходить), інакше — знизу і справа
  const hSide = f.touch.T && !f.touch.B ? 'T' : 'B';
  const vSide = f.touch.L && !f.touch.R ? 'L' : 'R';
  const step = 28, first = 26;
  const head = 34;
  const mB = hSide === 'B' ? first + H.length * step : 20, mT = hSide === 'T' ? first + H.length * step : 20;
  const mR = vSide === 'R' ? first + V.length * step : 20, mL = vSide === 'L' ? first + V.length * step : 20;
  const rw = R.x1 - R.x0, rh = R.y1 - R.y0;
  // Масштаб — найбільший стандартний, що влазить (на папері: px / (DPI/25.4))
  const sFit = Math.min((a.w - mL - mR - 60) / rw, (a.h - head - mT - mB - 30) / rh);
  const STD = [[10, 1], [5, 1], [4, 1], [2.5, 1], [2, 1], [1, 1], [1, 2], [1, 2.5], [1, 4], [1, 5], [1, 10], [1, 15], [1, 20], [1, 25], [1, 50]];
  const pxmm = DPI / 25.4;
  const std = STD.find(([u, v]) => (u / v) * pxmm <= sFit);
  const s = std ? (std[0] / std[1]) * pxmm : sFit;
  const ox = a.x + mL + 30 + ((a.w - mL - mR - 60) - rw * s) / 2, oy = a.y + head + mT + 15 + ((a.h - head - mT - mB - 30) - rh * s) / 2;
  const T = ([x, y]) => [ox + (x - R.x0) * s, oy + (R.y1 - y) * s];
  const scale = std ? `М ${std[0]}:${std[1]}` : `М 1:${Math.round(pxmm / s)}`;
  frame(ctx, a, `Вузол ${g.list.map((x) => x.letter).join(', ')} · ${scale}`, env);
  // Деталь у вікні вузла (обрізана), виріз — червоним
  const [vx0, vy0] = T([R.x0, R.y1]), [vx1, vy1] = T([R.x1, R.y0]);
  ctx.save();
  ctx.beginPath();
  ctx.rect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.clip();
  shapePath(ctx, loops, T);
  ctx.fillStyle = '#f6f2e9';
  ctx.fill('evenodd');
  ctx.strokeStyle = '#2b2b2b';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.strokeStyle = ACC;
  ctx.lineWidth = 2.6;
  strokeEls(ctx, f.els, T);
  ctx.restore();
  ctx.save();
  ctx.setLineDash([6, 5]);
  ctx.strokeStyle = '#a89f8f';
  ctx.lineWidth = 1;
  ctx.strokeRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.restore();
  // Лінійні розміри ярусами
  const [bx0, by1] = T([b.x0, b.y0]), [bx1, by0] = T([b.x1, b.y1]);
  H.forEach((d, i) => {
    const at = hSide === 'B' ? by1 + first + i * step : by0 - first - i * step;
    dim(ctx, env, T(d.a), T(d.b), 'h', at, fmt(d.len));
  });
  V.forEach((d, i) => {
    const at = vSide === 'R' ? bx1 + first + i * step : bx0 - first - i * step;
    dim(ctx, env, T(d.a), T(d.b), 'v', at, fmt(d.len));
  });
  for (const e of S) dimAligned(ctx, env, T(e.a), T(e.b), 22, fmt(Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1])));
  // Радіуси й кола
  const seenR = new Set();
  for (const e of arcs) {
    const c = e.arc;
    const key = `${e.full ? 'd' : 'r'}${fmt(c.r)}`;
    const mid = e.pts[Math.floor(e.pts.length / 2)];
    const pt = e.full ? [c.cx + c.r * Math.SQRT1_2, c.cy + c.r * Math.SQRT1_2] : mid;
    const u = [pt[0] - c.cx, -(pt[1] - c.cy)];
    if (e.full) {
      const [cx, cy] = T([c.cx, c.cy]);
      ctx.save();
      ctx.strokeStyle = '#4a4a4a';
      ctx.lineWidth = 1;
      ctx.setLineDash([8, 3, 2, 3]);
      ctx.beginPath();
      ctx.moveTo(cx - c.r * s - 8, cy); ctx.lineTo(cx + c.r * s + 8, cy);
      ctx.moveTo(cx, cy - c.r * s - 8); ctx.lineTo(cx, cy + c.r * s + 8);
      ctx.stroke();
      ctx.restore();
    }
    if (seenR.has(key)) continue;
    seenR.add(key);
    leader(ctx, env, T(pt), u, e.full ? `Ø${fmt(c.r * 2)}` : `R${fmt(c.r)}`);
  }
}
