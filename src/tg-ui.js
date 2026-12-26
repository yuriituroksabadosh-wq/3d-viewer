// Спільне для головної й конструкторів: фірмові кольори Telegram, «Назад» на головну,
// вібровідгук на тапах, без закриття застосунку свайпом униз, кнопка «М3» у шапці.
const tg = window.Telegram?.WebApp;
const INK = '#15120f';
const BG = '#f5efe4';
const page = location.pathname.split('/').pop() || 'index.html';
const isHome = page === 'home.html';
const ver = (v) => { try { return !!tg?.isVersionAtLeast?.(v); } catch { return false; } };

if (tg?.initData !== undefined && tg?.platform && tg.platform !== 'unknown') {
  try { tg.ready(); tg.expand(); } catch { /* поза Telegram */ }
  if (ver('6.1')) { try { tg.setHeaderColor(INK); tg.setBackgroundColor(BG); } catch { /* стара версія */ } }
  if (ver('7.10')) { try { tg.setBottomBarColor(BG); } catch { /* стара версія */ } }
  // Довгі форми гортають униз — щоб застосунок не згортався випадково
  if (ver('7.7')) { try { tg.disableVerticalSwipes(); } catch { /* стара версія */ } }
  // Конструктори: системна «Назад» веде на головну М3
  if (!isHome && ver('6.1')) {
    try { tg.BackButton.show(); tg.BackButton.onClick(() => { location.href = 'home.html'; }); } catch { /* стара версія */ }
  }
  if (isHome && ver('6.1')) { try { tg.BackButton.hide(); } catch { /* стара версія */ } }
}

// Запам'ятати, який конструктор відкривали останнім (для «Продовжити» на головній)
if (!isHome) { try { localStorage.setItem('m3-last', JSON.stringify({ page, t: Date.now() })); } catch { /* без сховища */ } }

// Кнопка «М3» у шапці конструктора — на головну (і поза Telegram теж)
const head = document.querySelector('.k-head');
if (head && !isHome) {
  const logo = head.querySelector('.k-logo');
  const a = document.createElement('a');
  a.href = 'home.html';
  a.className = 'k-home';
  a.setAttribute('aria-label', 'На головну М3');
  if (logo) { logo.replaceWith(a); a.append(logo); } else head.prepend(a);
}

// Вібровідгук: вибір варіанта — легкий «клац», головні кнопки — відчутніший
const hf = ver('6.1') ? tg.HapticFeedback : null;
if (hf) {
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('.k-chip, .k-sw, .k-btn, .k-gate, .k-add, .h-tile, .k-del, .k-link');
    if (!el || el.disabled) return;
    try {
      if (el.matches('.k-chip, .k-sw')) hf.selectionChanged();
      else if (el.matches('.k-btn, .k-gate, .h-tile')) hf.impactOccurred('medium');
      else hf.impactOccurred('light');
    } catch { /* без вібро */ }
  }, true);
}
