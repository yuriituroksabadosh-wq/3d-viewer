// Обгортка над Telegram Web App. У звичайному браузері тихо нічого не робить.

/**
 * Ініціалізує Telegram WebApp (якщо сторінку відкрито всередині Telegram).
 * Повертає об'єкт WebApp або null.
 */
export function initTelegram() {
  const tg = window.Telegram?.WebApp;
  if (!tg) return null;

  try {
    tg.ready();
    tg.expand();
    // Інакше свайп пальцем униз по моделі Telegram сприймає як «згорнути застосунок» і крутити модель неможливо
    if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
    // Підтвердження перед закриттям, щоб випадковий жест не закрив модель
    if (typeof tg.enableClosingConfirmation === 'function') tg.enableClosingConfirmation();
    // Фірмові кольори М3 завжди однакові, тема Telegram їх не перефарбовує; рамку Telegram — у чорне лого
    try { tg.setHeaderColor?.('#15120f'); tg.setBackgroundColor?.('#15120f'); tg.setBottomBarColor?.('#15120f'); } catch { /* старий клієнт */ }
  } catch (err) {
    console.warn('Telegram WebApp не ініціалізувався:', err);
  }
  return tg;
}

/**
 * Параметр прямого посилання на міні-застосунок: t.me/<бот>/<застосунок>?startapp=<назва>__<ключ КП>.
 * Telegram передає його в initDataUnsafe.start_param (і в адресі як tgWebAppStartParam).
 * Повертає { model, kp } або null.
 */
export function startParam() {
  const tg = window.Telegram?.WebApp;
  const raw = tg?.initDataUnsafe?.start_param || new URLSearchParams(window.location.search).get('tgWebAppStartParam') || '';
  const m = /^([a-zA-Z0-9-]{1,64})(?:__([A-Za-z0-9_-]{43}))?$/.exec(raw);
  return m ? { model: m[1], kp: m[2] || null } : null;
}
