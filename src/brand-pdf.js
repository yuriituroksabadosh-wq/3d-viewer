// Фірмова шапка PDF-прорахунків М3: чорна смуга як коло логотипу, кремовий заголовок, золота лінія.
import logoUrl from './assets/logo-m3-round.png';

export const BRAND = { ink: '#15120f', cream: '#eadfcc', gold: '#c9a46a', gold2: '#a8834c' };

let logoP = null;
function logo() {
  logoP ??= new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = logoUrl; });
  return logoP;
}

/** Малює шапку на всю ширину аркуша. Повертає y, з якого можна писати далі. right — рядки праворуч (дата, телефон). */
export async function brandHeader(x, W, M, title, right = []) {
  const H = 190;
  x.fillStyle = BRAND.ink; x.fillRect(0, 0, W, H);
  const g = x.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, BRAND.gold2); g.addColorStop(0.5, '#e6c48a'); g.addColorStop(1, BRAND.gold2);
  x.fillStyle = g; x.fillRect(0, H, W, 5);
  const img = await logo();
  if (img) x.drawImage(img, M, 20, 150, 150);
  x.textAlign = 'left';
  x.fillStyle = BRAND.cream; x.font = '700 40px Manrope, Arial, sans-serif';
  x.fillText(title, M + 190, 100);
  x.fillStyle = BRAND.gold; x.font = '500 20px Manrope, Arial, sans-serif';
  x.fillText('М3 · створюємо комфорт', M + 190, 136);
  x.textAlign = 'right'; x.font = '400 24px Manrope, Arial, sans-serif'; x.fillStyle = 'rgba(234,223,204,0.75)';
  right.filter(Boolean).forEach((t, i) => x.fillText(t, W - M, 92 + i * 40));
  x.textAlign = 'left';
  return H + 34;
}
