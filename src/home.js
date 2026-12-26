// Головна М3: три конструктори, «продовжити, де зупинились», як працюємо, менеджер
import './tg-ui.js';

const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };

// Короткий опис збереженого виробу — щоб людина впізнала свій
const PAGES = {
  'kitchen.html': { name: 'Кухня', key: 'm3-kitchen-2', sum: (s) => { const n = (s.lower?.length || 0) + (s.upper?.length || 0); const sh = { line: 'пряма', corner: 'кутова', u: 'П-подібна' }[s.shape] || ''; return [sh, s.walls?.[0] && `${s.walls[0]} мм`, n && `${n} модулів`].filter(Boolean).join(' · '); } },
  'wardrobe.html': { name: 'Шафа', key: 'm3-wardrobe-1', sum: (s) => [s.type === 'kupe' ? 'купе' : 'розпашна', s.W && `${s.W}×${s.H}×${s.D}`].filter(Boolean).join(' · ') },
  'cabinet.html': { name: 'Тумба / комод', key: 'm3-cabinet-1', sum: (s) => (s.W ? `${s.W}×${s.H}×${s.D}` : '') },
};

const last = read('m3-last');
const pg = last && PAGES[last.page];
const st = pg && read(pg.key);
if (st) {
  const r = $('resume');
  const a = document.createElement('a');
  a.href = last.page;
  a.className = 'h-tile h-tile-resume';
  a.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 10a22 22 0 1 1-20 13"/><path d="M8 12v12h12"/></svg><span><b></b><small></small></span><i aria-hidden="true">→</i>';
  a.querySelector('b').textContent = `Продовжити: ${pg.name}`;
  a.querySelector('small').textContent = pg.sum(st) || 'ваш збережений варіант';
  r.append(a);
  r.hidden = false;
}

// Менеджер: у Telegram — без виходу з застосунку
const mgr = $('manager');
mgr.onclick = (e) => {
  if (!tg?.openTelegramLink) return;
  e.preventDefault();
  tg.openTelegramLink(mgr.href);
};

// «Додати на екран телефона» (Mini Apps 8.0+), лише якщо ще не додано
const add = $('home-add');
if (tg?.isVersionAtLeast?.('8.0') && tg.addToHomeScreen) {
  try {
    tg.checkHomeScreenStatus?.((s) => { add.hidden = s === 'added' || s === 'unsupported'; });
  } catch { add.hidden = false; }
  add.onclick = () => { try { tg.addToHomeScreen(); } catch { /* не підтримується */ } };
  tg.onEvent?.('homeScreenAdded', () => { add.hidden = true; });
}
