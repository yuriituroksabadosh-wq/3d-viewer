// Разово (або коли треба): записати всі вже опубліковані проєкти у список «📦 3D-проєкти» бота менеджера.
// Використання:  node tools/sync-projects.mjs
// Бере keys/<модель>.txt (посилання з ключем КП) і publish-log.txt (з якої папки модель — номер і клієнт).
// Шле воркеру /register — лише запис у список, підтвердження клієнтів не скидає і нікому не пише.
// Нові публікації потрапляють у список самі (publish-order).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = 'https://m3-notify.yurii-turok-sabadosh.workers.dev';
const KEYS = path.join(ROOT, 'keys');
const key = fs.readFileSync(path.join(KEYS, 'revoke.txt'), 'utf8').trim();

// Модель → папка замовлення (остання публікація)
const folders = {};
const logFile = path.join(ROOT, 'publish-log.txt');
if (fs.existsSync(logFile)) {
  let dir = '';
  for (const line of fs.readFileSync(logFile, 'utf8').split(/\r?\n/)) {
    const d = /Папка замовлення: (.+)$/.exec(line);
    if (d) dir = d[1].trim().replace(/[\\/]+$/, '');
    const s = /Назва в посиланні: ([a-zA-Z0-9-]+)/.exec(line);
    if (s && dir) folders[s[1]] = dir;
  }
}

const readMeta = (dir) => {
  try {
    const raw = fs.readFileSync(path.join(dir, 'm3-viewer.json'));
    let text = new TextDecoder('utf-8').decode(raw);
    if (text.includes('�')) text = new TextDecoder('windows-1251').decode(raw);
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch { return {}; }
};
const TR = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ъ: '', ё: 'io' };
const translit = (s) => String(s || '').toLowerCase().split('').map((c) => (c in TR ? TR[c] : c)).join('').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

let n = 0;
for (const f of fs.readdirSync(KEYS).filter((x) => /^[a-zA-Z0-9-]+[.]txt$/.test(x) && x !== 'revoke.txt' && x !== 'webhook.txt')) {
  const slug = f.slice(0, -4);
  const text = fs.readFileSync(path.join(KEYS, f), 'utf8');
  const m = new RegExp(`https://t[.]me/m3_prodject_bot/view[?]startapp=${slug}(?:__[A-Za-z0-9_-]{43})?`).exec(text);
  const url = m ? m[0] : `https://t.me/m3_prodject_bot/view?startapp=${slug}`;
  const dir = folders[slug] || '';
  let folder = dir ? path.basename(dir) : '';
  if (dir && !/^[0-9]+[.]/.test(folder)) folder = path.basename(path.dirname(dir));
  const num = (/^([0-9]+)/.exec(folder) || /-([0-9]+)$/.exec(slug) || [])[1] || '';
  const client = folder.replace(/^[0-9]+[.\s]*/, '').trim();
  // Назва виробу — з m3-viewer.json папки, лише якщо він саме від цієї моделі (папку могли перезаписати іншим виробом)
  const meta = dir ? readMeta(dir) : {};
  const title = meta.name && slug.startsWith(translit(meta.name).slice(0, 40)) ? meta.name : '';
  const at = fs.statSync(path.join(KEYS, f)).mtimeMs;
  const r = await fetch(`${WORKER}/register`, { method: 'POST', headers: { 'X-M3-Key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, url, title, client, num, at }) });
  console.log(`${r.ok ? '✓' : `✗ ${r.status}`} ${slug}${num ? ` №${num}` : ''}${title ? ` · ${title}` : ''}${client ? ` · ${client}` : ''}`);
  if (r.ok) n++;
}
console.log(`Записано у список бота: ${n}`);
