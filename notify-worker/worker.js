// Cloudflare Worker: сайт 3D-перегляду повідомляє сюди, що клієнт відкрив модель / КП / натиснув «Замовити»
// чи «Відмовитись», а воркер пише про це менеджеру в Telegram від імені бота. Токен бота — лише тут
// (секрет BOT_TOKEN), на сайт він не потрапляє. Секрети: BOT_TOKEN, CHAT_ID, REVOKE_KEY.
//
// «Замовити»: з міні-апки Telegram (iPhone) не пускає клієнта в особистий чат з людиною.
// Тому заявка йде через бота: менеджеру — повідомлення про заявку, клієнту (якщо дозволив боту писати) —
// повідомлення в чаті з ботом з кнопкою «Написати менеджеру» (кнопка-посилання в чаті відкриває чат завжди).
// Хто клієнт — беремо лише з підписаних Telegram даних (initData), щоб бота не можна було змусити писати чужим.
//
// Також:
//  • статистика по кожній моделі в KV (stat:<назва>) — відкриття, КП, заявка, відмова;
//  • щодня о 10:00 (Київ) — нагадування «клієнт мовчить», якщо 3 дні тому відкрив і нічого не натиснув;
//  • вебхук бота (/tg): менеджер пише «стат 46» або /stat — бот відповідає статистикою;
//    повідомлення клієнтів боту пересилаються менеджеру;
//  • ціна конструктора кухні (/kprice) — рахується тут, сайт собівартості не бачить; номер телефону через бота,
//    2 безкоштовні прорахунки, далі оплата на картку (секрет CARD) з підтвердженням менеджером; PDF (/kpdf).

import KP from '../src/kitchen-prices.json';
import KC from '../src/kitchen-cost.json';
import { estimate } from '../src/kitchen-calc.js';
import WP from '../src/wardrobe-prices.json';
import WC from '../src/wardrobe-cost.json';
import { estimateW, kupeDoors } from '../src/wardrobe-calc.js';
import CP from '../src/cabinet-prices.json';
import CC from '../src/cabinet-cost.json';
import { estimateC, KINDS, SEC_TYPES } from '../src/cabinet-calc.js';

const ALLOWED_ORIGINS = ['https://yuriituroksabadosh-wq.github.io', 'http://localhost:5173'];
const MANAGER = 'turok_yura';
const SILENT_DAYS = 3;
const EVENTS = {
  open: '👀 Відкрили 3D-модель',
  kp: '📄 Відкрили КП',
  order: '🛒 ЗАЯВКА: хоче замовити',
  decline: '❌ Відмовився від проєкту',
  expired: '⌛ Відкрили прострочену пропозицію — клієнт повернувся!',
  confirm: '✅ ПРОЄКТ ПІДТВЕРДЖЕНО клієнтом',
  remark: '✏️ Клієнт хоче внести КОРЕКТИВИ — зв\'яжись',
};
// Підтвердження проєкту: у 3D-перегляді завжди дві кнопки — «Підтверджую проєкт і КП» та «Є корективи».
// Стан у KV conf:<модель> = { ver, updated, done?: {at, uid, name, signed, ver}, remark?: {at, uid, name, note},
//   uids: [перевірені Telegram id, хто натискав — їм бот пише «проєкт оновлено»], history: [...] }.
// Версія — pubver:<модель> (хеш моделі й КП, пише publish-order через /republished); нова версія скидає стан.
async function getConf(env, model) {
  return env.M3 ? JSON.parse((await env.M3.get(`conf:${model}`)) || 'null') : null;
}
const confState = (c) => ({
  state: c && c.done ? 'done' : c && c.remark ? 'remark' : null,
  at: c ? (c.done || c.remark || {}).at || 0 : 0,
  updated: (c && c.updated) || 0,
});
const VIEW_APP = 'https://t.me/m3_prodject_bot/view';

/** Нова версія моделі/КП (publish-order): якщо змінилась — скинути підтвердження й написати клієнтам. */
async function republished(request, env) {
  if (!env.REVOKE_KEY || request.headers.get('X-M3-Key') !== env.REVOKE_KEY) return new Response('Forbidden', { status: 403 });
  let d;
  try { d = await request.json(); } catch { return new Response('Bad request', { status: 400 }); }
  const slug = String(d.slug || '');
  const ver = String(d.ver || '').slice(0, 64);
  if (!/^[a-zA-Z0-9-]{1,64}$/.test(slug) || !ver) return new Response('Bad request', { status: 400 });
  // Посилання для клієнта — лише на міні-застосунок цього бота (з ключем КП, як у картці)
  const url = String(d.url || '').startsWith(`${VIEW_APP}?startapp=${slug}`) ? String(d.url).slice(0, 300) : `${VIEW_APP}?startapp=${slug}`;
  await savePub(env, slug, url, d);
  const prev = await env.M3.get(`pubver:${slug}`);
  await env.M3.put(`pubver:${slug}`, ver);
  const c = await getConf(env, slug);
  if (!c || prev === ver || (c.ver && c.ver === ver)) return json({ ok: true, reset: false });
  const title = ((await getStat(env, slug)) || {}).title || slug;
  const was = c.done ? 'підтверджено' : c.remark ? 'корективи' : '';
  const next = { ver, updated: Date.now(), uids: c.uids || [], history: [...(c.history || []), ...(c.done ? [{ ...c.done, kind: 'done' }] : []), ...(c.remark ? [{ ...c.remark, kind: 'remark' }] : [])].slice(-20) };
  await env.M3.put(`conf:${slug}`, JSON.stringify(next));
  // Клієнтам, які вже натискали «Підтверджую»/«Є корективи» (дозволили боту писати)
  let sent = 0;
  for (const uid of next.uids) {
    const r = await tgApi(env, 'sendMessage', {
      chat_id: uid,
      text: `🔄 Проєкт «${title}» оновлено.\n\nПерегляньте, будь ласка, нову версію і підтвердьте її — або напишіть, якщо ще щось змінити.`,
      reply_markup: { inline_keyboard: [[{ text: 'Відкрити оновлений проєкт', url }], [{ text: '✉️ Написати менеджеру', url: `https://t.me/${MANAGER}` }]] },
    });
    if (r.ok) { sent++; await rememberMsg(env, slug, uid, r.result.message_id); }
  }
  await toManager(env, `🔄 <b>${esc(title)}</b> — нова версія, підтвердження скинуто${was ? ` (було: ${was})` : ''}.\nКлієнтам «оновлено» надіслано: ${sent} з ${next.uids.length}.`, true);
  return json({ ok: true, reset: true, sent });
}
// ---------- Список опублікованих 3D-проєктів (лише менеджеру в боті) ----------
// pub:<модель> = { url (посилання як у картці, з ключем КП), title, client (назва папки замовлення), num, at }.
// Пише publish-order (через /republished) і tools/sync-projects.mjs (/register — лише запис, без скидання підтверджень).
async function savePub(env, slug, url, d) {
  if (!env.M3) return;
  const old = JSON.parse((await env.M3.get(`pub:${slug}`)) || 'null') || {};
  const rec = {
    url,
    title: clean(d.title, 80) || old.title || '',
    client: clean(d.client, 80) || old.client || '',
    num: clean(d.num, 10) || old.num || ((/-([0-9]+)(?:-test)?$/.exec(slug) || [])[1] || ''),
    at: Number(d.at) > 0 ? Number(d.at) : Date.now(),
  };
  await env.M3.put(`pub:${slug}`, JSON.stringify(rec));
}
async function register(request, env) {
  if (!env.REVOKE_KEY || request.headers.get('X-M3-Key') !== env.REVOKE_KEY) return new Response('Forbidden', { status: 403 });
  let d;
  try { d = await request.json(); } catch { return new Response('Bad request', { status: 400 }); }
  const slug = String(d.slug || '');
  if (!/^[a-zA-Z0-9-]{1,64}$/.test(slug)) return new Response('Bad request', { status: 400 });
  const url = String(d.url || '').startsWith(`${VIEW_APP}?startapp=${slug}`) ? String(d.url).slice(0, 300) : `${VIEW_APP}?startapp=${slug}`;
  await savePub(env, slug, url, d);
  return json({ ok: true });
}
/** Менеджер: «проєкти» — останні 15; «проєкти 49» чи просто «49» — за номером замовлення; «проєкти оля» — за назвою/клієнтом. */
async function projectsReply(env, q) {
  if (!env.M3) return { text: 'KV не підключено.' };
  const keys = (await env.M3.list({ prefix: 'pub:' })).keys.map((k) => k.name.slice(4));
  const revoked = new Set((await env.M3.list({ prefix: 'revoked:' })).keys.map((k) => k.name.slice(8)));
  let all = (await Promise.all(keys.filter((k) => !revoked.has(k)).map(async (k) => {
    const p = JSON.parse((await env.M3.get(`pub:${k}`)) || 'null');
    if (!p) return null;
    const s = await getStat(env, k);
    return { slug: k, ...p, title: p.title || ((s && s.title) || k).replace(/^№?\s*[0-9]+\s*·\s*/, '') };
  }))).filter(Boolean);
  q = String(q || '').trim().toLowerCase();
  if (q) {
    all = /^[0-9]+$/.test(q)
      ? all.filter((p) => p.num === q || p.slug.endsWith(`-${q}`))
      : all.filter((p) => `${p.slug} ${p.title} ${p.client}`.toLowerCase().includes(q));
  }
  all.sort((a, b) => (Number(b.num) || 0) - (Number(a.num) || 0) || b.at - a.at);
  if (!all.length) return { text: q ? `Проєктів за «${esc(q)}» немає.` : 'Опублікованих проєктів поки немає (або ще не синхронізовано: node tools/sync-projects.mjs).' };
  const shown = all.slice(0, 15);
  const line = (p) => `${p.num ? `<b>№${esc(p.num)}</b> · ` : ''}${esc(p.title)}${p.client ? ` · ${esc(p.client)}` : ''} · ${when(p.at)}`;
  return {
    text: `📦 <b>3D-проєкти</b>${q ? ` за «${esc(q)}»` : ''} (${all.length}${all.length > shown.length ? `, показано ${shown.length}` : ''}):\n\n${shown.map(line).join('\n')}\n\nПошук: «проєкти 49» або «проєкти оля».`,
    extra: { reply_markup: { inline_keyboard: shown.map((p) => [{ text: `${p.num ? `№${p.num} · ` : ''}${p.title}`.slice(0, 60), url: p.url }]) } },
  };
}

const managerBtn = { inline_keyboard: [[{ text: '✉️ Написати менеджеру', url: `https://t.me/${MANAGER}` }]] };
// Конструктор кухні (міні-застосунок): клієнт збирає кухню з модулів і бачить орієнтовну ціну
const KITCHEN_URL = 'https://yuriituroksabadosh-wq.github.io/3d-viewer/kitchen.html';
// Конструктор шафи — у меню клієнта й менеджера (команда «шафа» теж)
const WARDROBE_URL = 'https://yuriituroksabadosh-wq.github.io/3d-viewer/wardrobe.html';
// Щоразу нова адреса: Telegram на iPhone тримає стару сторінку в кеші й не бачить оновлень
// Конструктор тумб і комодів
const CABINET_URL = 'https://yuriituroksabadosh-wq.github.io/3d-viewer/cabinet.html';
const cUrl = () => `${CABINET_URL}?v=${Date.now().toString(36)}`;
const wUrl = () => `${WARDROBE_URL}?v=${Date.now().toString(36)}`;
// Те саме для кухні: унікальна адреса в кожній кнопці, щоб iOS не показував стару сторінку з кешу
const kUrl = () => `${KITCHEN_URL}?v=${Date.now().toString(36)}`;
// Постійна клавіатура під полем вводу: кухня, шафа (текстові — присилають inline-кнопку з ціною) і менеджер
const BTN_CALC = '🧮 Прорахунок кухні';
const BTN_MANAGER = '✉️ Написати менеджеру';
const BTN_WARDROBE = '🚪 Конструктор шафи';
const BTN_CABINET = '🗄 Тумби і комоди';
const BTN_PROJECTS = '📦 3D-проєкти'; // лише в меню менеджера
const mainKb = { keyboard: [[{ text: BTN_CALC }], [{ text: BTN_WARDROBE }], [{ text: BTN_CABINET }], [{ text: BTN_MANAGER }]], resize_keyboard: true, is_persistent: true };
// Меню менеджера/розробника (CHAT_ID): як у клієнтів + «3D-проєкти» (список усіх опублікованих моделей)
const devKb = () => ({ keyboard: [[{ text: BTN_PROJECTS }], [{ text: BTN_CALC }], [{ text: BTN_WARDROBE }], [{ text: BTN_CABINET }], [{ text: BTN_MANAGER }]], resize_keyboard: true, is_persistent: true });
const startBtns = () => ({ inline_keyboard: [[{ text: '🧮 Порахувати кухню', web_app: { url: kUrl() } }], [{ text: '✉️ Написати менеджеру', url: `https://t.me/${MANAGER}` }]] });

const cors = (origin) => ({
  'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
});
const json = (obj, headers = {}) => new Response(JSON.stringify(obj), { headers: { ...headers, 'Content-Type': 'application/json' } });

const clean = (s, n = 60) => String(s ?? '').replace(/[<>&\u0000-\u001f]/g, ' ').trim().slice(0, n);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const when = (ms) => new Date(ms).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Перевірка підпису Telegram WebApp initData. Повертає користувача або null. */
async function verifiedUser(initData, botToken) {
  const params = await verifiedParams(initData, botToken);
  if (!params) return null;
  try { return JSON.parse(params.get('user') || 'null'); } catch { return null; }
}
/** Підписаний Telegram рядок (initData або відповідь requestContact) → параметри або null. Не старіше доби. */
async function verifiedParams(initData, botToken) {
  if (!initData || typeof initData !== 'string' || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const enc = new TextEncoder();
  const hmac = async (key, msg) => {
    const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  };
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  const sig = await hmac(secret, check);
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== hash) return null;
  // Не старіше доби
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Date.now() / 1000 - authDate > 86400) return null;
  return params;
}

const tgApi = (env, method, body) => fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}).then((r) => r.json()).catch(() => ({ ok: false }));
const toManager = (env, text, quiet = false) => tgApi(env, 'sendMessage', { chat_id: env.CHAT_ID, text, parse_mode: 'HTML', disable_notification: quiet, disable_web_page_preview: true });

const STALE = 'Ця пропозиція від М3 більше не актуальна. З питаннями — звертайтеся до менеджера.';

/** Прибрати повідомлення бота: видалити (до 48 год), інакше — переписати на «не актуальна» без кнопок. */
async function retract(env, chat, id) {
  const del = await tgApi(env, 'deleteMessage', { chat_id: chat, message_id: id });
  if (del.ok) return 'deleted';
  const t = await tgApi(env, 'editMessageText', { chat_id: chat, message_id: id, text: STALE, reply_markup: { inline_keyboard: [] } });
  if (t.ok) return 'edited';
  const c = await tgApi(env, 'editMessageCaption', { chat_id: chat, message_id: id, caption: STALE, reply_markup: { inline_keyboard: [] } });
  return c.ok ? 'edited' : `fail: ${c.description || t.description || del.description || ''}`;
}

/** Запам'ятати повідомлення бота клієнту — щоб відміна проєкту могла його прибрати. */
async function rememberMsg(env, model, chat, id) {
  if (!env.M3) return;
  const k = `msg:${model}`;
  const list = JSON.parse((await env.M3.get(k)) || '[]');
  list.push({ chat, id });
  await env.M3.put(k, JSON.stringify(list.slice(-200)));
}

// ---------- Статистика ----------
async function getStat(env, model) {
  return env.M3 ? JSON.parse((await env.M3.get(`stat:${model}`)) || 'null') : null;
}
async function bumpStat(env, model, what, event, reason, uid) {
  if (!env.M3) return null;
  const now = Date.now();
  const s = (await getStat(env, model)) || { title: what, opens: 0, kp: 0, orders: 0, declines: 0, expired: 0, first: now, last: now, viewers: [] };
  if (what && what !== model) s.title = what;
  if (event === 'open') s.opens++;
  if (event === 'kp') s.kp++;
  if (event === 'order') s.orders++;
  if (event === 'decline') { s.declines++; s.reason = reason || ''; }
  if (event === 'expired') s.expired++;
  if (event === 'confirm') s.confirmed = now;
  if (event === 'remark') s.remarks = (s.remarks || 0) + 1;
  if (event === 'open' || event === 'kp') s.last = now;
  if (uid && !s.viewers.includes(uid)) s.viewers = [...s.viewers, uid].slice(-20);
  await env.M3.put(`stat:${model}`, JSON.stringify(s));
  return s;
}
const statText = (model, s) => [
  `📊 <b>${esc(s.title || model)}</b>`,
  `Відкриття: ${s.opens} · КП: ${s.kp} · людей: ${s.viewers.length || '?'}`,
  `Заявка: ${s.orders ? 'так ✅' : 'ні'}${s.declines ? ` · Відмова ❌ ${esc(s.reason || '')}` : ''}${s.expired ? ` · після терміну: ${s.expired}` : ''}`,
  s.confirmed || s.remarks ? `Підтвердження: ${s.confirmed ? `✅ ${when(s.confirmed)}` : 'ні'}${s.remarks ? ` · корективи: ${s.remarks}` : ''}` : '',
  `Вперше: ${when(s.first)} · востаннє: ${when(s.last)}`,
].filter(Boolean).join('\n');

/** Менеджер: «підтвердження 48» — скинути стан (підтвердження/корективи) вручну, клієнт знову бачить обидві кнопки;
 *  «підтвердження 48 вимк» — стерти запис повністю. Модель — за повною назвою або хвостом «-48» серед статистики. */
async function confCommand(env, q, off) {
  if (!env.M3) return 'KV не підключено.';
  const keys = (await env.M3.list({ prefix: 'stat:' })).keys.map((k) => k.name.slice(5));
  let found = keys.filter((k) => k === q || k.endsWith(`-${q}`));
  if (!found.length && /[a-z]/i.test(q)) found = [q]; // повна назва, модель ще ніхто не відкривав
  if (!found.length) return `Модель «${esc(q)}» не знайдено — дай повну назву з посилання (напр. sanvuzol-k7f2q-48).`;
  if (found.length > 1) return `Під «${esc(q)}» кілька моделей: ${found.map(esc).join(', ')} — уточни повною назвою.`;
  const model = found[0];
  const c = await getConf(env, model);
  const title = esc(((await getStat(env, model)) || {}).title || model);
  if (off) {
    if (!c) return `У «${title}» ще ніхто нічого не підтверджував.`;
    await env.M3.delete(`conf:${model}`);
    return `Запис підтвердження «${title}» стерто повністю.`;
  }
  if (!c || (!c.done && !c.remark)) return `У «${title}» скидати нічого — клієнт ще не підтверджував і не просив корективів.`;
  const was = c.done ? `підтвердження (${when(c.done.at)}, ${esc(c.done.name || 'клієнт')})` : `корективи (${when(c.remark.at)})`;
  const history = [...(c.history || []), ...(c.done ? [{ ...c.done, kind: 'done' }] : []), ...(c.remark ? [{ ...c.remark, kind: 'remark' }] : [])].slice(-20);
  await env.M3.put(`conf:${model}`, JSON.stringify({ ver: c.ver, updated: c.updated, uids: c.uids || [], history }));
  return `Скинуто ${was} у «${title}». Клієнт знову бачить «Підтверджую» і «Є корективи».\n\nПісля перепублікації моделі це відбувається само.`;
}

/** Щоденно: хто відкрив ≥3 дні тому і мовчить — нагадати менеджеру (один раз на модель). */
async function remindSilent(env) {
  if (!env.M3) return;
  const keys = await env.M3.list({ prefix: 'stat:' });
  for (const { name } of keys.keys) {
    const model = name.slice(5);
    const s = await getStat(env, model);
    if (!s || s.reminded || s.orders || s.declines || s.confirmed || s.remarks) continue;
    if (Date.now() - s.first < SILENT_DAYS * 86400e3) continue;
    if (await env.M3.get(`revoked:${model}`)) continue;
    const r = await toManager(env, [`🤔 <b>Клієнт мовчить</b> вже ${Math.floor((Date.now() - s.first) / 86400e3)} дн.`, statText(model, s), '', 'Час дзвонити!'].join('\n'));
    if (r.ok) { s.reminded = Date.now(); await env.M3.put(name, JSON.stringify(s)); }
    console.log(JSON.stringify({ remind: model, ok: r.ok }));
  }
}

// ---------- Відміна проєкту ----------
/** Відміна проєкту (з комп'ютера менеджера, з ключем): прибрати всі повідомлення бота клієнтам по цій моделі. */
async function revoke(request, env) {
  if (!env.REVOKE_KEY || request.headers.get('X-M3-Key') !== env.REVOKE_KEY) return new Response('Forbidden', { status: 403 });
  let data;
  try { data = await request.json(); } catch { return new Response('Bad request', { status: 400 }); }
  const slug = String(data.slug || '');
  if (!/^[a-zA-Z0-9-]{1,64}$/.test(slug)) return new Response('Bad request', { status: 400 });
  const list = JSON.parse((await env.M3.get(`msg:${slug}`)) || '[]');
  const results = [];
  for (const m of list) results.push({ ...m, result: await retract(env, m.chat, m.id) });
  await env.M3.delete(`msg:${slug}`);
  await env.M3.put(`revoked:${slug}`, new Date().toISOString());
  console.log(JSON.stringify({ revoke: slug, results }));
  return json({ ok: true, results });
}

// ---------- Бот: команди менеджера і повідомлення клієнтів ----------
/** Секрет вебхука: HMAC від токена бота — однаково рахують воркер і tools/setup-bot.mjs, окремо зберігати не треба. */
async function webhookSecret(env) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(env.BOT_TOKEN), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('m3-webhook')));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function onUpdate(request, env) {
  if (!env.BOT_TOKEN || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== await webhookSecret(env)) {
    return new Response('Forbidden', { status: 403 });
  }
  let upd;
  try { upd = await request.json(); } catch { return new Response('ok'); }
  if (upd.callback_query) { await onPayButton(env, upd.callback_query); return new Response('ok'); }
  const m = upd.message;
  if (!m || !m.chat || m.chat.type !== 'private') return new Response('ok');
  if (m.contact) { await onContact(env, m); return new Response('ok'); }
  const text = (m.text || '').trim();
  const reply = (t, extra = {}) => tgApi(env, 'sendMessage', { chat_id: m.chat.id, text: t, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

  // Менеджер
  if (String(m.from.id) === String(env.CHAT_ID)) {
    const ul = /^\/?(безліміт|unlimited)\s+(.+)$/i.exec(text);
    if (ul) { await reply(await toggleTester(env, ul[2])); return new Response('ok'); }
    // Кнопка меню внизу — текстова: web_app з reply-клавіатури відкривається без initData (без ціни), тому шлемо inline-кнопку
    if (text === BTN_WARDROBE) { await reply('Тисни — відкриється з ціною:', { reply_markup: wardrobeBtn() }); return new Response('ok'); }
    if (/^\/?(шафа|wardrobe)$/i.test(text)) { await reply('Конструктор шафи:', { reply_markup: wardrobeBtn() }); await reply('Кнопка шафи є й у меню внизу — і в тебе, і в клієнтів.', { reply_markup: devKb() }); return new Response('ok'); }
    if (text === BTN_CABINET) { await reply('Тисни — відкриється з ціною:', { reply_markup: cabinetBtn() }); return new Response('ok'); }
    if (/^\/?(тумби|тумба|комод|cabinet)$/i.test(text)) { await reply('Конструктор тумб і комодів:', { reply_markup: cabinetBtn() }); await reply('Кнопка тумб є й у меню внизу — і в тебе, і в клієнтів.', { reply_markup: devKb() }); return new Response('ok'); }
    // «3D-проєкти» (кнопка), «проєкти [пошук]», або просто номер «49» / «№49»
    const pjCmd = /^\/?(?:проєкти|проекти|projects|3д|3d)(?:@\w+)?\s*(.*)$/i.exec(text);
    const pjNum = /^№?\s*([0-9]{1,5})$/.exec(text);
    if (text === BTN_PROJECTS || pjCmd || pjNum) {
      const r = await projectsReply(env, text === BTN_PROJECTS ? '' : pjCmd ? pjCmd[1] : pjNum[1]);
      await reply(r.text, r.extra || {});
      return new Response('ok');
    }
    if (/^\/?(безкоштовно|free)$/i.test(text)) { await reply(await toggleFreeDay(env)); return new Response('ok'); }
    const dr = /^\/?(сьогодні|вчора|today|yesterday)$/i.exec(text);
    if (dr) { await reply(await dayReport(env, kyivDay(Date.now() - (/вчора|yesterday/i.test(dr[1]) ? 86400e3 : 0)))); return new Response('ok'); }
    const rs = /^\/?(скинути|reset)\s*(.*)$/i.exec(text);
    if (rs) { await reply(await resetLimits(env, m.from, rs[2])); return new Response('ok'); }
    const cf = /^\/?(підтвердження|підтвердити|confirm)\s+([a-zA-Z0-9-]{1,64})(\s+(вимк|викл|off|ні|прибрати))?$/i.exec(text);
    if (cf) { await reply(await confCommand(env, cf[2], !!cf[3])); return new Response('ok'); }
    const cmd = /^\/?(stat|стат|статистика)(?:@\w+)?\s*([a-zA-Z0-9-]*)/i.exec(text);
    if (cmd) {
      const q = cmd[2];
      const keys = (await env.M3.list({ prefix: 'stat:' })).keys.map((k) => k.name.slice(5));
      if (q) {
        const found = keys.filter((k) => k === q || k.endsWith(`-${q}`));
        if (!found.length) { await reply(`Статистики по «${esc(q)}» немає — модель ще ніхто не відкривав.`); return new Response('ok'); }
        for (const k of found) await reply(statText(k, await getStat(env, k)));
      } else {
        const all = (await Promise.all(keys.map(async (k) => [k, await getStat(env, k)]))).filter(([, s]) => s)
          .sort((a, b) => b[1].last - a[1].last).slice(0, 10);
        await reply(all.length
          ? all.map(([k, s]) => `<b>${esc(s.title || k)}</b> — 👀 ${s.opens} · 📄 ${s.kp}${s.orders ? ' · ✅ заявка' : ''}${s.declines ? ' · ❌ відмова' : ''} · ${when(s.last)}`).join('\n')
            + '\n\nДетально: «стат 46»'
          : 'Поки що ніхто нічого не відкривав.');
      }
      return new Response('ok');
    }
    // Кнопка кухні в меню внизу — текстова, як у шафи: reply-web_app відкривається без initData (без ціни)
    if (text === BTN_CALC) { await reply('Тисни — відкриється з ціною:', { reply_markup: kitchenBtn() }); return new Response('ok'); }
    if (/^\/?(kitchen|кухня|конструктор)$/i.test(text)) { await reply('Конструктор кухні:', { reply_markup: kitchenBtn() }); await reply('Кнопка кухні є й у меню внизу — вона присилає кнопку з ціною.', { reply_markup: devKb() }); return new Response('ok'); }
    // Менеджеру — те саме меню, що й клієнту (перевірити, як бачить клієнт): постійні кнопки під полем вводу
    if (/^\/start\b/i.test(text) || text === BTN_MANAGER) {
      await reply('Меню внизу, під полем вводу: клієнт бачить «Прорахунок кухні», «Конструктор шафи», «Тумби і комоди» й «Написати менеджеру». Кнопка «📦 3D-проєкти» — лише у тебе.', { reply_markup: devKb() });
      return new Response('ok');
    }
    await reply('Команди:\n• <b>проєкти</b> — усі опубліковані 3D-моделі з посиланнями (або кнопка «📦 3D-проєкти»); <b>проєкти 49</b> чи просто <b>49</b> — за номером, <b>проєкти оля</b> — за назвою/клієнтом\n• <b>стат</b> — останні 10 проєктів\n• <b>стат 46</b> — детально по замовленню №46\n• <b>кухня</b> — кнопка конструктора кухні\n• <b>скинути</b> — ваші ліміти прорахунків (кухня, шафа, тумби)\n• <b>скинути +380…</b> — ліміти клієнта\n• <b>безліміт +380…</b> — без ліміту для тестів (ще раз — вимкнути)\n• <b>сьогодні</b> / <b>вчора</b> — скільки заходили в конструктор кухні (підсумок і так приходить о 21:00)\n• <b>безкоштовно</b> — до кінця дня прорахунки всім без оплати (ще раз — вимкнути)\n• <b>шафа</b> — кнопка конструктора шафи\n• <b>тумби</b> — кнопка конструктора тумб і комодів', { reply_markup: startBtns() });
    return new Response('ok');
  }

  // Клієнт: /start — привітання; інше — передаємо менеджеру
  if (/^\/start\b/.test(text)) {
    // Постійні кнопки під полем вводу — клієнтові не треба нічого писати
    await reply('Вітаємо! Це бот М3 🙂\n\n🧮 <b>Прорахунок кухні</b> — зберіть кухню з модулів і одразу побачите орієнтовну ціну.\n🚪 <b>Конструктор шафи</b> — шафа-купе чи розпашна, теж з ціною.\n🗄 <b>Тумби і комоди</b> — комод, приліжкова, підвісна чи у ванну, теж з ціною.\n✉️ <b>Написати менеджеру</b> — з будь-яким питанням.\n\nКнопки — внизу екрана. Тут також з\'являтимуться ваші 3D-проєкти.', { reply_markup: mainKb });
    return new Response('ok');
  }
  if (text === BTN_MANAGER) {
    await reply('Натисніть кнопку, щоб відкрити чат з менеджером. Або просто напишіть сюди — я передам.', { reply_markup: managerBtn });
    return new Response('ok');
  }
  // Шафа: текстова кнопка меню або «шафа» → inline web_app (з initData — є ціна)
  if (text === BTN_WARDROBE || /^\/?(шафа|wardrobe)$/i.test(text)) {
    await reply('Конструктор шафи: купе чи розпашна, з наповненням і дверима — ціна рахується одразу.', { reply_markup: wardrobeBtn() });
    return new Response('ok');
  }
  // Тумби й комоди: кнопка меню або «тумби» → inline web_app з ціною
  if (text === BTN_CABINET || /^\/?(тумби|тумба|комод|cabinet)$/i.test(text)) {
    await reply('Конструктор тумб і комодів: комод, приліжкова, підвісна чи у ванну — ціна рахується одразу.', { reply_markup: cabinetBtn() });
    return new Response('ok');
  }
  // Текстова кнопка меню «Прорахунок кухні» → inline web_app (лише так Mini App отримує initData і показує ціну)
  if (/^(\/kitchen|кухня|конструктор)/i.test(text) || text === BTN_CALC) {
    await reply('Конструктор кухні: оберіть модулі, фасади й стільницю — ціна рахується одразу.', { reply_markup: startBtns() });
    return new Response('ok');
  }
  const f = m.from;
  const who = [`<a href="tg://user?id=${f.id}">${esc([f.first_name, f.last_name].filter(Boolean).join(' ') || 'клієнт')}</a>`, f.username ? `@${esc(f.username)}` : ''].filter(Boolean).join(' ');
  let r = await toManager(env, `💬 Клієнт написав боту\nХто: ${who}\n\n${text ? esc(text.slice(0, 3000)) : '(фото/файл — пересилаю нижче)'}`);
  if (!r.ok) r = await toManager(env, `💬 Клієнт написав боту\nХто: ${esc(f.first_name || '')} ${f.username ? '@' + esc(f.username) : ''} (id ${f.id})\n\n${text ? esc(text.slice(0, 3000)) : '(фото/файл — пересилаю нижче)'}`);
  if (!text) await tgApi(env, 'forwardMessage', { chat_id: env.CHAT_ID, from_chat_id: m.chat.id, message_id: m.message_id });
  await reply('Дякуємо! Передали ваше повідомлення менеджеру — він відповість найближчим часом.', { reply_markup: managerBtn });
  return new Response('ok');
}

// ---------- Події з сайту ----------
async function onEvent(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
  if (request.method !== 'POST' || !ALLOWED_ORIGINS.includes(origin)) {
    return new Response('Forbidden', { status: 403 });
  }
  let data;
  try {
    data = await request.json();
  } catch {
    return new Response('Bad request', { status: 400, headers: cors(origin) });
  }
  const event = EVENTS[data.event];
  const model = clean(data.model, 64);
  if (!event || !/^[a-zA-Z0-9-]{1,64}$/.test(model)) {
    return new Response('Bad request', { status: 400, headers: cors(origin) });
  }

  // Клієнт: перевірений підписом Telegram (якщо є initData), інакше — як надіслала сторінка (лише для тексту)
  const tgUser = await verifiedUser(data.initData, env.BOT_TOKEN);
  const u = tgUser
    ? { id: tgUser.id, name: [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' '), username: tgUser.username || '' }
    : (data.user || null);
  const log = (result) => console.log(JSON.stringify({ event: data.event, model, v: clean(data.v, 20), p: clean(data.p, 30), tg: !!data.telegram, uid: u && u.id, signed: !!tgUser, result }));
  // Стан підтвердження проєкту — у кожній відповіді: сторінка показує «Підтверджую» або «Підтверджено»
  let conf = await getConf(env, model);
  const ok = (client) => json({ ok: true, client, confirm: confState(conf) }, cors(origin));
  const isConf = data.event === 'confirm' || data.event === 'remark';
  if (data.event === 'confirm' && conf && conf.done) { log('already'); return ok('already'); }
  // Проєкт підтверджено, а термін ціни минув — модель лишається відкритою, «⌛» менеджеру не шлемо
  if (data.event === 'expired' && conf && conf.done) { log('expired-conf'); return ok('conf'); }

  // Свої відкриття (менеджер дивиться сам) — не повідомляємо і не рахуємо (підтвердження — пропускаємо, для перевірки)
  // manager: true — лише за підписом Telegram: сторінка пускає менеджера в прострочені пропозиції
  if (u && String(u.id) === String(env.CHAT_ID) && !isConf) {
    log('own');
    return json({ ok: true, client: 'own', manager: !!tgUser && String(tgUser.id) === String(env.CHAT_ID), confirm: confState(conf) }, cors(origin));
  }

  // Клієнт уже відмовився від цього проєкту — доступу більше немає (сторінка покаже «Доступ закрито»)
  const closedKey = tgUser && env.M3 ? `closed:${model}:${tgUser.id}` : '';
  if (closedKey && data.event === 'open' && await env.M3.get(closedKey)) { log('closed'); return json({ ok: true, closed: true }, cors(origin)); }

  // Повтори того самого (оновив сторінку) — не частіше разу на 2 хв від одного клієнта.
  // Ключ — Telegram-користувач, а не IP: інакше вся сім'я на одному Wi-Fi «зливається» в одного.
  const who = (u && u.id) || request.headers.get('CF-Connecting-IP') || '';
  const cache = caches.default;
  const key = new Request(`https://notify.local/${data.event}/${model}/${encodeURIComponent(who)}`);
  if (!isConf) {
    if (await cache.match(key)) { log('repeat'); return ok('repeat'); }
    await cache.put(key, new Response('1', { headers: { 'Cache-Control': 'max-age=120' } }));
  }

  // «Санвузол · №460» → «№460 · Санвузол»: спершу номер замовлення
  const parts = clean(data.title, 80).split(' · ').filter(Boolean);
  let what = parts.length > 1 ? `${parts.slice(1).join(' · ')} · ${parts[0]}` : (parts[0] || model);
  const uid = u && /^[0-9]{1,15}$/.test(String(u.id)) ? String(u.id) : '';
  const reasonText = data.event === 'decline' ? clean(data.reason, 300)
    : data.event === 'remark' ? String(data.reason ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 1500) : '';

  const stat = await bumpStat(env, model, what === model ? '' : what, data.event, reasonText, uid);
  if (what === model && stat && stat.title) what = stat.title; // прострочена: назви на сторінці немає — беремо зі статистики

  const uname = u ? clean(u.name, 60) : '';
  const unick = u && u.username ? `@${clean(u.username, 40)}` : '';
  const whoLine = !u ? `невідомо (${data.telegram ? 'у Telegram' : 'у браузері'})`
    : [uid ? `<a href="tg://user?id=${uid}">${uname || 'клієнт'}</a>` : uname, unick].filter(Boolean).join(' ');
  const reason = !reasonText ? ''
    : data.event === 'remark' ? `${reasonText ? `Пише: ${esc(reasonText)}\n` : ''}\nПісля правок перепублікуй модель — клієнт отримає «проєкт оновлено» і знову побачить кнопки.`
      : `Причина: ${reasonText}`;
  const counts = stat && data.event !== 'open' && !isConf ? `👀 ${stat.opens} · 📄 ${stat.kp}` : '';

  // Підтвердження: записуємо хто й коли (особа точна лише з підписаних Telegram даних)
  // Підтвердження / корективи: хто й коли (особа точна лише з підписаних Telegram даних), до якої версії
  let confirmedAt = 0;
  if (isConf && env.M3) {
    confirmedAt = Date.now();
    if (!conf) conf = { ver: (await env.M3.get(`pubver:${model}`)) || '', updated: 0, uids: [], history: [] };
    const rec = { at: confirmedAt, uid, name: [uname, unick].filter(Boolean).join(' '), signed: !!tgUser, ver: conf.ver || '' };
    if (data.event === 'confirm') { conf.done = rec; delete conf.remark; } else conf.remark = { ...rec, note: reasonText };
    if (tgUser && uid && !conf.uids.includes(uid)) conf.uids = [...conf.uids, uid].slice(-10);
    await env.M3.put(`conf:${model}`, JSON.stringify(conf));
  }
  const signedLine = data.event === 'confirm'
    ? (tgUser ? `Коли: ${when(confirmedAt)} · особу підтверджено Telegram` : `Коли: ${when(confirmedAt)} · ⚠️ з браузера, не з Telegram — особа не підтверджена`)
      + (conf && conf.updated ? ` · версія від ${when(conf.updated)}` : '')
    : '';

  // Клікабельне ім'я Telegram приймає не для кожного клієнта — тоді шлемо без посилання
  const quiet = data.event === 'open';
  let res = await toManager(env, [event, `<b>${what}</b>`, `Хто: ${whoLine}`, signedLine, reason, counts].filter(Boolean).join('\n'), quiet);
  if (!res.ok) {
    const plain = !u ? whoLine : [uname, unick, uid ? `(id ${uid})` : ''].filter(Boolean).join(' ');
    res = await toManager(env, [event, `<b>${what}</b>`, `Хто: ${plain}`, signedLine, reason, counts].filter(Boolean).join('\n'), quiet);
  }

  // Клієнту в чат з ботом (лише перевіреному): після «Замовити», відмови «Дорого», підтвердження й зауважень
  let clientText = '';
  if (data.event === 'confirm') {
    clientText = `✅ Ви підтвердили проєкт «${what}» (${when(confirmedAt)}).\n\nДякуємо! Менеджер зв'яжеться з вами щодо договору та передоплати — після неї запускаємо виробництво.`;
  } else if (data.event === 'remark') {
    clientText = `Ми отримали, що у проєкті «${what}» потрібні корективи.\n\nМенеджер зв'яжеться з вами — обговоримо зміни в чаті чи телефоном. Після правок надішлемо оновлений проєкт.`;
  } else if (data.event === 'order') {
    clientText = `Дякуємо! Вашу заявку на «${what}» передано менеджеру.\n\nМенеджер напише вам найближчим часом. Або напишіть самі — натисніть кнопку нижче.`;
  } else if (data.event === 'decline' && reasonText === 'Дорого') {
    clientText = `Дякуємо, що переглянули «${what}»!\n\nМи можемо підібрати дешевші матеріали чи фурнітуру — вигляд майже не зміниться, а ціна стане приємнішою. Напишіть менеджеру — порахуємо варіант під ваш бюджет.`;
  }
  let toClient = null;
  if (clientText && tgUser && uid) {
    const r = await tgApi(env, 'sendMessage', { chat_id: uid, text: clientText, reply_markup: managerBtn });
    toClient = r.ok ? 'sent' : `fail: ${r.description || ''}`;
    if (r.ok) await rememberMsg(env, model, uid, r.result.message_id);
  }

  // Відмова: цьому клієнтові доступ до моделі закривається (повторна публікація замовлення його не відкриває —
  // це окремий запис на клієнта; щоб повернути доступ, видаліть ключ closed:<модель>:<id> у KV)
  if (data.event === 'decline' && closedKey) await env.M3.put(closedKey, new Date().toISOString());

  log(`${res.ok ? 'sent' : `fail: ${res.description || ''}`}${toClient ? ` / client: ${toClient}` : ''}`);
  return json({ ok: !!res.ok || !!confirmedAt, client: toClient, confirm: confState(conf) }, cors(origin));
}

// ---------- Присадка: ключ лише менеджеру ----------
// Файл data/<назва>.drill.bin зашифровано ключем HMAC-SHA256(токен бота, "m3-drill") (tools/convert-dae.mjs).
// Віддаємо ключ, лише якщо підписані Telegram дані (initData) належать менеджеру (CHAT_ID).
async function drillKey(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
  let data;
  try { data = await request.json(); } catch { return new Response('Bad request', { status: 400, headers: cors(origin) }); }
  const u = await verifiedUser(data.initData, env.BOT_TOKEN);
  if (!u || String(u.id) !== String(env.CHAT_ID)) return json({ ok: false }, cors(origin));
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(env.BOT_TOKEN), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const raw = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('m3-drill')));
  const key = btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return json({ ok: true, key }, { ...cors(origin), 'Cache-Control': 'no-store' });
}

// ---------- Аркуші блоків PDF: у Telegram завантаження з сайту не працює — надсилаємо менеджеру документом ----------
// Тіло: перший рядок — JSON { initData, name }, далі байти PDF. Лише менеджеру (CHAT_ID), за підписом Telegram.
async function sheetPdf(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
  const buf = new Uint8Array(await request.arrayBuffer());
  const nl = buf.indexOf(10);
  if (nl < 0 || nl > 8192 || buf.length > 45 * 1024 * 1024) return new Response('Bad request', { status: 400, headers: cors(origin) });
  let head;
  try { head = JSON.parse(new TextDecoder().decode(buf.subarray(0, nl))); } catch { return new Response('Bad request', { status: 400, headers: cors(origin) }); }
  const u = await verifiedUser(head.initData, env.BOT_TOKEN);
  if (!u || String(u.id) !== String(env.CHAT_ID)) return json({ ok: false }, cors(origin));
  const pdf = buf.subarray(nl + 1);
  if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') return json({ ok: false, error: 'not pdf' }, cors(origin));
  const name = String(head.name || 'Аркуші.pdf').replace(/[\\/:*?"<>|\r\n]+/g, ' ').slice(0, 120);
  const fd = new FormData();
  fd.append('chat_id', String(env.CHAT_ID));
  fd.append('document', new Blob([pdf], { type: 'application/pdf' }), /\.pdf$/i.test(name) ? name : name + '.pdf');
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd });
  return json({ ok: r.ok }, { ...cors(origin), 'Cache-Control': 'no-store' });
}

// ---------- Заявка з конструктора кухні ----------
// Клієнт з Telegram — перевірений initData (телефон не обов'язковий), з браузера — телефон обов'язково.
// Не частіше раза на хвилину від одного клієнта / адреси.
async function kitchenOrder(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
  const h = { ...cors(origin), 'Cache-Control': 'no-store' };
  const raw = await request.text();
  if (raw.length > 6_000_000) return json({ ok: false, error: 'big' }, h);
  let d;
  try { d = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad' }, h); }
  const u = await verifiedUser(d.initData, env.BOT_TOKEN);
  const pr = PROD[d.product === 'w' || d.product === 'c' ? d.product : 'k'];
  const ku = u ? await kuGet(env, String(u.id)) : null;
  const phone = clean(d.phone, 30) || (ku && ku.phone) || '';
  if (!u && phone.replace(/\D/g, '').length < 9) return json({ ok: false, error: 'phone' }, h);
  const rl = `kq:${u ? u.id : request.headers.get('CF-Connecting-IP') || 'x'}`;
  if (await env.M3.get(rl)) return json({ ok: false, error: 'often' }, h);
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 20).map((l) => clean(l, 400)).filter(Boolean);
  const name = clean(d.name, 60), comment = clean(d.comment, 500), total = clean(d.total, 60);
  const uid = u && /^[0-9]{1,15}$/.test(String(u.id)) ? String(u.id) : '';
  const nick = u && u.username ? `@${clean(u.username, 40)}` : '';
  // PDF зі схемою й комплектацією (з конструктора) — тоді в тексті лише головне, без списку модулів
  let pdfBin = null;
  const pm = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/.exec(String(d.pdf || ''));
  if (pm && pm[1].length < 4_000_000) {
    try { pdfBin = Uint8Array.from(atob(pm[1]), (c) => c.charCodeAt(0)); } catch { pdfBin = null; }
    if (pdfBin && new TextDecoder().decode(pdfBin.subarray(0, 5)) !== '%PDF-') pdfBin = null;
  }
  const body = (who) => [`🧮 ЗАЯВКА з конструктора ${pr.gen}`, `Хто: ${who || 'без імені'}`, phone ? `Телефон: ${phone}${ku && ku.phone && phone === ku.phone ? ' ✅ підтверджено' : ''}` : '',
    total ? `<b>Орієнтовно: ${total}</b>` : 'Ціну клієнт не відкривав', ...(pdfBin ? [] : ['—', ...lines]), comment ? `Коментар: ${esc(comment)}` : '',
    pdfBin ? '📄 Схема, ціна й комплектація — у PDF нижче' : ''].filter(Boolean).join('\n');
  let r = await toManager(env, body([uid ? `<a href="tg://user?id=${uid}">${name || clean(u.first_name, 60) || 'клієнт'}</a>` : name, nick].filter(Boolean).join(' ')));
  if (!r.ok) r = await toManager(env, body([name, nick, uid ? `(id ${uid})` : ''].filter(Boolean).join(' ')));
  // Пауза на хвилину — лише після заявки, що дійшла: невдала спроба не блокує повтор
  if (r.ok) await env.M3.put(rl, '1', { expirationTtl: 60 });
  if (r.ok) await dayAdd(env, (t) => { t.orders++; }, undefined, pr.key);
  if (r.ok && pdfBin) {
    const fd = new FormData();
    fd.append('chat_id', String(env.CHAT_ID));
    fd.append('caption', `Заявка: ${name || 'клієнт'}${phone ? ` · ${phone}` : ''}`);
    fd.append('document', new Blob([pdfBin], { type: 'application/pdf' }), `Заявка ${pr.key === 'w' ? 'шафа' : pr.key === 'c' ? 'тумба' : 'кухня'} ${(name || 'клієнт').replace(/[\\/:*?"<>|]+/g, ' ')}.pdf`);
    await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd });
  }
  // Фото / референси (до 3 JPEG, стиснуті на сторінці) — окремими повідомленнями менеджеру
  if (r.ok) {
    const photos = (Array.isArray(d.photos) ? d.photos : []).slice(0, 3);
    for (const [k, p] of photos.entries()) {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(p));
      if (!m || m[1].length > 2_000_000) continue;
      let bin;
      try { bin = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)); } catch { continue; }
      if (bin[0] !== 0xff || bin[1] !== 0xd8) continue;
      const fd = new FormData();
      fd.append('chat_id', String(env.CHAT_ID));
      fd.append('caption', `📎 Фото ${k + 1} до заявки${name ? ` · ${name}` : ''}`);
      fd.append('photo', new Blob([bin], { type: 'image/jpeg' }), `kitchen-${k + 1}.jpg`);
      await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd });
    }
  }
  if (r.ok && uid) {
    await tgApi(env, 'sendMessage', { chat_id: uid, text: `Дякуємо! Ваш розрахунок ${pr.gen}${total ? ` (орієнтовно ${total})` : ''} передано менеджеру. Він напише вам найближчим часом — уточнить розміри й домовиться про замір.`, reply_markup: managerBtn });
  }
  return json({ ok: !!r.ok }, h);
}

// ---------- Ціна кухні: рахує лише воркер ----------
// Сайт не знає собівартості (kitchen-cost.json тут, у воркері). Клієнт підтверджує номер телефону через бота
// (кнопка «Поділитися номером»), далі FREE_CALCS безкоштовних прорахунків; кожен відкриває сесію SESSION_MS,
// у якій можна міняти кухню й бачити ціну. Далі — CALC_PRICE грн на картку (секрет CARD), менеджер
// підтверджує кнопкою в боті, клієнт отримує ще один прорахунок. KV: ku:<id> — { phone, used, credits, until, pay },
// kphone:<цифри> — id (для «скинути +380…»).
const FREE_CALCS = 2;
const CALC_PRICE = 200;
const SESSION_MS = 3600e3; // 1 година
const KPC = { ...KP, cost: KC };

const kuGet = async (env, id) => ({ phone: '', used: 0, credits: 0, until: 0, ...JSON.parse((await env.M3.get(`ku:${id}`, { cacheTtl: 30 })) || '{}') });
const kuPut = (env, id, u) => env.M3.put(`ku:${id}`, JSON.stringify(u));
const kuStatus = (u, s = u) => ({
  phone: u.phone, left: u.tester ? FREE_CALCS : Math.max(0, FREE_CALCS - (s.used || 0)), free: FREE_CALCS, credits: s.credits || 0,
  active: (s.until || 0) > Date.now(), rest: Math.max(0, (s.until || 0) - Date.now()), pending: !!s.pay, price: CALC_PRICE,
});
const kitchenBtn = (text = '🧮 Відкрити конструктор') => ({ inline_keyboard: [[{ text, web_app: { url: kUrl() } }]] });
const wardrobeBtn = (text = '🚪 Відкрити конструктор шафи') => ({ inline_keyboard: [[{ text, web_app: { url: wUrl() } }]] });
const cabinetBtn = (text = '🗄 Відкрити конструктор тумб') => ({ inline_keyboard: [[{ text, web_app: { url: cUrl() } }]] });
const thousandsK = (r) => `${Math.round(r.low / 1000)}–${Math.round(r.high / 1000)} тис. грн`;
const whoK = (tgUser, phone) => [
  `<a href="tg://user?id=${tgUser.id}">${esc(clean([tgUser.first_name, tgUser.last_name].filter(Boolean).join(' '), 60) || 'клієнт')}</a>`,
  tgUser.username ? `@${esc(clean(tgUser.username, 40))}` : '', phone ? esc(phone) : '',
].filter(Boolean).join(' ');

/** Конфігурація кухні від клієнта — лише потрібні поля й розумні межі. */
function kitchenCfg(c) {
  if (!c || typeof c !== 'object') return null;
  const mods = (a) => (Array.isArray(a) ? a.slice(0, 40) : []).map((m) => ({
    type: clean(m && m.type, 20), w: Math.min(3000, Math.max(0, +m.w || 0)), f: Math.min(1000, Math.max(0, +m.f || 0)) || undefined, n: [1, 2].includes(+m.n) ? +m.n : undefined, k: m.k === 'L' ? 'L' : undefined,
  }));
  const s = (v) => clean(v, 20);
  const o = c.options && typeof c.options === 'object' ? c.options : {};
  return {
    lower: mods(c.lower), upper: mods(c.upper), carcass: s(c.carcass), facade: s(c.facade), hardware: s(c.hardware), drawers: s(c.drawers),
    handles: s(c.handles), worktop: s(c.worktop), cornice: s(c.cornice), upperMode: s(c.upperMode),
    roomH: +c.roomH || 2700, upperH: +c.upperH || 720,
    options: Object.fromEntries(Object.keys(KP.options || {}).map((k) => [k, !!o[k]])),
  };
}

/** Ціна + вилки для кнопок вибору (фасади, фурнітура, ящики) — все з сервера. */
function kitchenQuote(cfg) {
  const r = estimate(cfg, KPC);
  const range = (over) => { const e = estimate(cfg, KPC, over); return { low: e.low, high: e.high }; };
  const chips = {};
  for (const [key, list] of [['carcass', KP.carcass], ['facade', KP.facade], ['hardware', KP.hardware], ['drawers', KP.drawers]]) {
    chips[key] = Object.fromEntries(Object.keys(list || {}).map((k) => [k, range({ [key]: k })]));
  }
  return { low: r.low, high: r.high, total: Math.round(r.total), mount: r.mount, lines: r.lines.map((l) => ({ name: l.name, sum: Math.round(l.sum / 100) * 100 })), chips };
}

/** Конфігурація шафи від клієнта — лише потрібні поля й розумні межі. */
function wardrobeCfg(c) {
  if (!c || typeof c !== 'object') return null;
  const s = (v) => clean(v, 20);
  const num = (v, a, b, d) => Math.min(b, Math.max(a, Math.round(+v || d)));
  const cfg = {
    type: c.type === 'swing' ? 'swing' : 'kupe', mount: c.mount === 'niche' ? 'niche' : 'free',
    W: num(c.W, 800, 4800, 2400), H: num(c.H, 1800, 3000, 2600), D: num(c.D, 350, 800, 600),
    antresol: c.antresol === true ? 450 : Math.min(800, Math.max(0, Math.round(+c.antresol || 0))), antSecs: Math.min(6, Math.max(0, Math.round(+c.antSecs || 0))), antShelf: !!c.antShelf, antOpen: c.antOpen === 'lift' ? 'lift' : 'push', carcass: ['egger', 'facade'].includes(c.carcass) ? c.carcass : 'kronospan', sidesF: !!c.sidesF,
    frame: ['f18', 'f70'].includes(c.frame) ? c.frame : 'none', frameW: Math.min(300, Math.max(70, Math.round(+c.frameW || 70))), led: !!c.led, profile: s(c.profile), closer: ['one', 'both'].includes(c.closer) ? c.closer : 'none', pcolor: ['black', 'white'].includes(c.pcolor) ? c.pcolor : 'silver', doorsN: Math.min(6, Math.max(0, Math.round(+c.doorsN || 0))), facade: s(c.facade), hardware: s(c.hardware), drawerKit: s(c.drawerKit),
    sections: (Array.isArray(c.sections) ? c.sections.slice(0, 8) : []).map((x) => ({ type: s(x && x.type), w: Math.min(1500, Math.max(0, +(x && x.w) || 0)), dr: ['L', 'R', '2'].includes(x && x.dr) ? x.dr : '', sh: x && x.sh != null && x.sh !== '' && Number.isFinite(+x.sh) ? Math.min(12, Math.max(0, Math.round(+x.sh))) : null })),
    fills: (Array.isArray(c.fills) ? c.fills.slice(0, 6) : []).map((x) => s(x)),
  };
  return cfg;
}
const WPC = { ...WP, cost: { ...WC, viyar: KC.viyar, facades: KC.facades, hinge: KC.hinge, handle: KC.handle, lift: KC.lift } };
function wardrobeQuote(cfg) {
  const r = estimateW(cfg, WPC);
  const range = (over) => { const e = estimateW(cfg, WPC, over); return { low: e.low, high: e.high }; };
  const chips = {};
  const lists = cfg.type === 'kupe' ? [['profile', WP.profile], ['pcolor', WP.pcolor], ['closer', WP.closer]] : [['facade', WP.facade], ['hardware', WP.hardware]];
  if (cfg.sections.some((x) => x.type === 'drawers')) lists.push(['drawerKit', WP.drawerKit]);
  lists.push(['carcass', WP.carcass]);
  for (const [key, list] of lists) chips[key] = Object.fromEntries(Object.keys(list || {}).map((k) => [k, range({ [key]: k })]));
  return { low: r.low, high: r.high, total: Math.round(r.total), mount: r.mount, lines: r.lines.map((l) => ({ name: l.name, sum: Math.round(l.sum / 100) * 100 })), chips };
}
/** Конфігурація тумби від клієнта — лише потрібні поля й межі виду. */
function cabinetCfg(c) {
  if (!c || typeof c !== 'object') return null;
  const kind = KINDS[c.kind] ? c.kind : 'chest';
  const K = KINDS[kind];
  const num = (v, [a, b], d) => Math.min(b, Math.max(a, Math.round(+v || d)));
  return {
    kind, mount: K.mounts.includes(c.mount) ? c.mount : K.mounts[0],
    W: num(c.W, K.W, K.def.W), H: num(c.H, K.H, K.def.H), D: num(c.D, K.D, K.def.D),
    sections: (Array.isArray(c.sections) ? c.sections.slice(0, 6) : []).map((x) => ({ type: SEC_TYPES.includes(x && x.type) ? x.type : 'drawers', w: Math.min(1500, Math.max(0, +(x && x.w) || 0)), n: Math.min(6, Math.max(0, Math.round(+(x && x.n) || 0))), dr: ['L', 'R', '2'].includes(x && x.dr) ? x.dr : '' })),
    facade: KP.facade[c.facade] ? c.facade : 'kronospan', hardware: KP.hardware[c.hardware] ? c.hardware : 'mid', drawers: KP.drawers[c.drawers] ? c.drawers : 'dsp_ball', handles: c.handles === 'push' ? 'push' : 'handles', top: c.top === 'in' ? 'in' : 'over', led: !!c.led,
  };
}
const CPC = { ...CP, facade: KP.facade, cost: { viyar: KC.viyar, facades: KC.facades, drawers: KC.drawers, hinge: KC.hinge, handle: KC.handle, hangers: KC.hangers, ...CC } }; // фурнітура тумб — своя (cabinet-cost.json), інше — з кухні
function cabinetQuote(cfg) {
  const r = estimateC(cfg, CPC);
  const range = (over) => { const e = estimateC(cfg, CPC, over); return { low: e.low, high: e.high }; };
  const chips = {};
  for (const [key, list] of [['facade', KP.facade], ['hardware', KP.hardware], ['drawers', KP.drawers], ['handles', CP.handles]]) chips[key] = Object.fromEntries(Object.keys(list || {}).map((k) => [k, range({ [key]: k })]));
  return { low: r.low, high: r.high, total: Math.round(r.total), mount: r.mount, lines: r.lines.map((l) => ({ name: l.name, sum: Math.round(l.sum / 100) * 100 })), chips };
}
/** Продукти з однаковою схемою «номер → 2 безкоштовні → оплата»: кухня (поля ku:) і шафа (ku.w), ліміти окремі. */
const PROD = {
  k: { key: 'k', gen: 'кухні', acc: 'кухню', cb: 'kp', slot: (u) => u, cfg: (c) => kitchenCfg(c), empty: (c) => !c.lower.length, quote: (c) => kitchenQuote(c), btn: (t) => kitchenBtn(t), file: 'Прорахунок кухні М3.pdf', note: '' },
  w: { key: 'w', gen: 'шафи', acc: 'шафу', cb: 'wp', slot: (u) => (u.w ||= { used: 0, credits: 0, until: 0 }), cfg: (c) => wardrobeCfg(c), empty: (c) => !c.sections.length, quote: (c) => wardrobeQuote(c), btn: (t) => wardrobeBtn(t), file: 'Прорахунок шафи М3.pdf' },
  c: { key: 'c', gen: 'тумби', acc: 'тумбу', cb: 'cp', slot: (u) => (u.c ||= { used: 0, credits: 0, until: 0 }), cfg: (c) => cabinetCfg(c), empty: (c) => !c.sections.length, quote: (c) => cabinetQuote(c), btn: (t) => cabinetBtn(t), file: 'Прорахунок тумби М3.pdf' },
};

async function kitchenPrice(request, env, pr = PROD.k) {
  const origin = request.headers.get('Origin') || '';
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
  const h = { ...cors(origin), 'Cache-Control': 'no-store' };
  const raw = await request.text();
  if (raw.length > 60000) return json({ ok: false, error: 'big' }, h);
  let d;
  try { d = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad' }, h); }
  const tgUser = await verifiedUser(d.initData, env.BOT_TOKEN);
  if (!tgUser) return json({ ok: false, error: 'tg' }, h);
  const id = String(tgUser.id);
  const u = await kuGet(env, id);
  // Безкоштовний день — як тестер, але не зберігається в ku: (неперелічувана властивість JSON не пише)
  const tmp = (k, v) => Object.defineProperty(u, k, { value: v, enumerable: false, writable: true, configurable: true });
  // Розробник (акаунт менеджера): без підтвердження номера й без ліміту — для тестів кухні й шафи
  if (id === String(env.CHAT_ID)) { if (!u.tester) tmp('tester', true); if (!u.phone) tmp('phone', 'розробник'); }
  if (!u.tester && await freeDay(env)) tmp('tester', true);
  const s = pr.slot(u);
  const st = () => json({ ok: true, ...kuStatus(u, s) }, h);
  if (d.action === 'status') return st();
  if (d.action === 'contact') {
    const p = await verifiedParams(d.contact, env.BOT_TOKEN);
    let c = null;
    try { c = p && JSON.parse(p.get('contact') || 'null'); } catch { c = null; }
    if (!c || String(c.user_id) !== id) return json({ ok: false, error: 'contact', ...kuStatus(u, s) }, h);
    const nu = await savePhone(env, tgUser, c.phone_number);
    if (nu) Object.assign(u, nu);
    return st();
  }
  if (!u.phone) return json({ ok: false, error: 'phone', ...kuStatus(u, s) }, h);

  if (d.action === 'price') {
    const cfg = pr.cfg(d.cfg);
    if (!cfg || pr.empty(cfg)) return json({ ok: false, error: 'empty' }, h);
    let started = '';
    if (!(s.until > Date.now())) {
      if (!d.start) return json({ ok: false, error: 'locked', ...kuStatus(u, s) }, h);
      if (u.tester) started = 'тестер, без ліміту';
      else if (s.used < FREE_CALCS) { s.used++; started = `безкоштовний ${s.used} з ${FREE_CALCS}`; }
      else if (s.credits > 0) { s.credits--; s.paid = (s.paid || 0) + 1; started = `оплачений (${CALC_PRICE} грн)`; }
      else return json({ ok: false, error: 'pay', ...kuStatus(u, s) }, h);
      s.until = Date.now() + SESSION_MS;
      await kuPut(env, id, u);
      await dayAdd(env, (t) => { t.calcs++; if (u.tester) t.calcTest++; else if (started.startsWith('оплачений')) t.calcPaid++; }, undefined, pr.key);
    }
    let q;
    try { q = pr.quote(cfg); } catch (e) { console.log(JSON.stringify({ kprice: 'fail', e: String(e) })); return json({ ok: false, error: 'calc' }, h); }
    if (started) {
      const lens = clean(d.walls, 40);
      await toManager(env, [`🧮 Прорахунок ${pr.gen} — ${started}`, `Хто: ${whoK(tgUser, u.phone)}`, lens ? `Стіни: ${esc(lens)} мм` : '',
        `<b>${thousandsK(q)}</b>`].filter(Boolean).join('\n'), true);
    }
    return json({ ok: true, ...q, ...kuStatus(u, s) }, h);
  }

  if (d.action === 'pay') {
    if (s.until > Date.now() || s.credits > 0) return st();
    if (!env.CARD) return json({ ok: false, error: 'card' }, h);
    if (!s.pay || Date.now() - s.pay.ts > 3 * 86400e3) {
      s.pay = { code: String(1000 + Math.floor(Math.random() * 9000)), ts: Date.now() };
      await kuPut(env, id, u);
      await dayAdd(env, (t) => { t.payReq++; }, undefined, pr.key);
      const code = s.pay.code;
      await tgApi(env, 'sendMessage', {
        chat_id: env.CHAT_ID, parse_mode: 'HTML',
        text: [`💳 Клієнт хоче ще один прорахунок ${pr.gen} (${CALC_PRICE} грн)`, `Хто: ${whoK(tgUser, u.phone)}`, `Код у коментарі до переказу: <b>${code}</b>`,
          '', 'Перевірте надходження на картку й натисніть кнопку.'].join('\n'),
        reply_markup: { inline_keyboard: [[{ text: '✅ Оплату отримано', callback_data: `${pr.cb}:ok:${id}:${code}` }, { text: '❌ Не надійшло', callback_data: `${pr.cb}:no:${id}:${code}` }]] },
      });
    }
    const r = await tgApi(env, 'sendMessage', {
      chat_id: id, parse_mode: 'HTML',
      text: [`Безкоштовні прорахунки ${pr.gen} (${FREE_CALCS}) вже використано. Наступний — <b>${CALC_PRICE} грн</b>.`, '',
        `Картка: <code>${esc(env.CARD)}</code>`, `Коментар до переказу: <b>${s.pay.code}</b>`, '',
        'Після переказу менеджер підтвердить оплату — і ціна відкриється в конструкторі. Ми напишемо сюди.'].join('\n'),
      reply_markup: managerBtn,
    });
    return json({ ok: !!r.ok, error: r.ok ? '' : 'chat', ...kuStatus(u, s) }, h);
  }
  return json({ ok: false, error: 'bad' }, h);
}

/** Менеджер натиснув «Оплату отримано» / «Не надійшло». */
async function onPayButton(env, cq) {
  const answer = (text) => tgApi(env, 'answerCallbackQuery', { callback_query_id: cq.id, text });
  if (String(cq.from.id) !== String(env.CHAT_ID)) return answer('');
  const m = /^(kp|wp|cp):(ok|no):(\d{1,15}):(\d{4})$/.exec(cq.data || '');
  if (!m) return answer('');
  const [, cb, act, id, code] = m;
  const pr = cb === 'wp' ? PROD.w : cb === 'cp' ? PROD.c : PROD.k;
  const u = await kuGet(env, id);
  const sl = pr.slot(u);
  const mark = (t) => cq.message && tgApi(env, 'editMessageText', {
    chat_id: cq.message.chat.id, message_id: cq.message.message_id, parse_mode: 'HTML',
    text: `${esc(cq.message.text || '')}\n\n${t}`, reply_markup: { inline_keyboard: [] },
  });
  if (!sl.pay || sl.pay.code !== code) { await mark('— вже оброблено'); return answer('Вже оброблено'); }
  delete sl.pay;
  if (act === 'ok') {
    sl.credits = (sl.credits || 0) + 1;
    await kuPut(env, id, u);
    await tgApi(env, 'sendMessage', { chat_id: id, text: `Оплату підтверджено ✅\n\nВідкрийте конструктор і натисніть «Прорахувати» — ціна відкриється на 1 годину, можна міняти ${pr.acc} й дивитися, як змінюється ціна.`, reply_markup: pr.btn() });
    await mark('✅ Підтверджено — клієнту відкрито прорахунок');
    return answer('Підтверджено');
  }
  await kuPut(env, id, u);
  await tgApi(env, 'sendMessage', { chat_id: id, text: 'Оплату поки що не знайшли. Якщо ви вже переказали — напишіть менеджеру, розберемося.', reply_markup: managerBtn });
  await mark('❌ Не надійшло');
  return answer('Клієнту написано');
}

/** Клієнт поділився номером через кнопку Telegram — приймаємо лише власний контакт. */
async function onContact(env, m) {
  const c = m.contact;
  if (!c || String(c.user_id) !== String(m.from.id)) {
    await tgApi(env, 'sendMessage', { chat_id: m.chat.id, text: 'Потрібен саме ваш номер — натисніть «📱 Підтвердити номер» у конструкторі.' });
    return;
  }
  const u = await savePhone(env, m.from, c.phone_number);
  if (!u) return;
  await tgApi(env, 'sendMessage', { chat_id: m.chat.id, text: `✅ Номер ${u.phone} підтверджено. Повертайтеся в конструктор — можна рахувати.`, reply_markup: kitchenBtn('🧮 Повернутися в конструктор') });
}
/** Записати підтверджений номер; менеджеру — один раз, коли клієнт новий. */
async function savePhone(env, from, phone) {
  const digits = String(phone || '').replace(/\D/g, '').slice(0, 15);
  if (digits.length < 9) return null;
  const id = String(from.id);
  const u = await kuGet(env, id);
  const fresh = !u.phone;
  if (u.phone === `+${digits}`) return u;
  u.phone = `+${digits}`;
  await kuPut(env, id, u);
  await env.M3.put(`kphone:${digits}`, id);
  if (fresh) await toManager(env, `📱 Новий клієнт конструктора кухні\nХто: ${whoK(from, u.phone)}`, true);
  if (fresh) await dayAdd(env, (s) => { s.phones++; });
  return u;
}

/** Менеджер: «безліміт +380…» — увімкнути/вимкнути клієнту прорахунки без ліміту (для тестів). */
async function toggleTester(env, arg) {
  const digits = String(arg || '').replace(/\D/g, '');
  const id = digits && (await env.M3.get(`kphone:${digits}`) || await env.M3.get(`kphone:38${digits}`));
  if (!id) return `Клієнта з номером ${esc(arg)} не знайдено — хай спершу підтвердить номер у конструкторі.`;
  const u = await kuGet(env, id);
  if (u.tester) delete u.tester; else u.tester = true;
  await kuPut(env, id, u);
  return u.tester ? `♾ ${esc(u.phone)}: прорахунки без ліміту.` : `${esc(u.phone)}: знову звичайні ліміти.`;
}

/** Кінець сьогоднішнього дня за Києвом, мс. */
function kyivMidnight(now = Date.now()) {
  const k = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'Europe/Kyiv' }));
  const off = Math.round((k.getTime() - now) / 60000) * 60000;
  k.setHours(24, 0, 0, 0);
  return k.getTime() - off;
}
/** Безкоштовний день: KV kfree = до коли (мс) усі прорахунки без ліміту й оплати. */
const freeDay = async (env) => +((await env.M3.get('kfree', { cacheTtl: 30 })) || 0) > Date.now();
/** Менеджер: «безкоштовно» — до півночі за Києвом усім без оплати; ще раз — вимкнути. */
async function toggleFreeDay(env) {
  if (await freeDay(env)) { await env.M3.delete('kfree'); return 'Безкоштовний день вимкнено: знову 2 безкоштовні, далі оплата.'; }
  await env.M3.put('kfree', String(kyivMidnight()));
  return '🎁 До кінця дня прорахунки всім без оплати й без ліміту. Вимкнути — «безкоштовно» ще раз.';
}

/** Менеджер: «скинути» — свої ліміти (для перевірки), «скинути +380…» — ліміти клієнта. */
async function resetLimits(env, from, arg) {
  let id = String(from.id);
  const digits = String(arg || '').replace(/\D/g, '');
  if (digits) {
    id = await env.M3.get(`kphone:${digits}`) || await env.M3.get(`kphone:38${digits}`) || '';
    if (!id) return `Клієнта з номером ${esc(arg)} не знайдено.`;
  }
  const u = await kuGet(env, id);
  Object.assign(u, { used: 0, credits: 0, until: 0 });
  delete u.pay;
  delete u.w; // і шафа
  delete u.c; // і тумби
  await kuPut(env, id, u);
  return `Ліміти скинуто${digits ? ` для ${esc(u.phone || arg)}` : ' (ваші)'}: знову ${FREE_CALCS} безкоштовні прорахунки.`;
}

// ---------- PDF прорахунку кухні: клієнту в чат з ботом (і копія менеджеру) ----------
// Тіло: перший рядок — JSON { initData }, далі байти PDF. Лише під час відкритої сесії прорахунку.
async function kitchenPdf(request, env, pr = PROD.k) {
  const origin = request.headers.get('Origin') || '';
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
  const h = { ...cors(origin), 'Cache-Control': 'no-store' };
  const buf = new Uint8Array(await request.arrayBuffer());
  const nl = buf.indexOf(10);
  if (nl < 0 || nl > 8192 || buf.length > 12 * 1024 * 1024) return json({ ok: false, error: 'bad' }, h);
  let head;
  try { head = JSON.parse(new TextDecoder().decode(buf.subarray(0, nl))); } catch { return json({ ok: false, error: 'bad' }, h); }
  const tgUser = await verifiedUser(head.initData, env.BOT_TOKEN);
  if (!tgUser) return json({ ok: false, error: 'tg' }, h);
  const id = String(tgUser.id);
  const u = await kuGet(env, id);
  if (!(pr.slot(u).until > Date.now())) return json({ ok: false, error: 'locked' }, h);
  const pdf = buf.subarray(nl + 1);
  if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') return json({ ok: false, error: 'bad' }, h);
  const rl = `${pr.key}pdf:${id}`;
  if (await env.M3.get(rl)) return json({ ok: false, error: 'often' }, h);
  await env.M3.put(rl, '1', { expirationTtl: 60 });
  const send = (chat, caption, quiet = false) => {
    const fd = new FormData();
    fd.append('chat_id', chat);
    if (quiet) fd.append('disable_notification', 'true');
    fd.append('caption', caption);
    fd.append('parse_mode', 'HTML');
    fd.append('document', new Blob([pdf], { type: 'application/pdf' }), pr.file);
    return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd }).then((r) => r.json()).catch(() => ({ ok: false }));
  };
  const r = await send(id, `Ваш прорахунок ${pr.gen} від М3. Ціна орієнтовна — точну менеджер порахує після заміру.`);
  await send(String(env.CHAT_ID), `📄 PDF прорахунку ${pr.gen}\nХто: ${whoK(tgUser, u.phone)}`, true);
  if (r.ok) await dayAdd(env, (t) => { t.pdfs++; }, undefined, pr.key);
  return json({ ok: !!r.ok }, h);
}

// ---------- Файли моделей (GLB, КП, присадка) — у KV замість git ----------
// Так репозиторій не розростається, а відміна видаляє файли насправді. Ключ KV: f:<файл>.
// Читати — будь-кому (як і сайт); записувати й видаляти — лише з ключем менеджера (REVOKE_KEY).
const FILE_RE = /^\/f\/([a-zA-Z0-9-]{1,64}\.(glb|kp\.bin|drill\.bin))$/;
const FILE_TYPES = { glb: 'model/gltf-binary', 'kp.bin': 'application/octet-stream', 'drill.bin': 'application/octet-stream' };
async function files(request, env, file, ext) {
  const key = `f:${file}`;
  if (request.method === 'GET' || request.method === 'HEAD') {
    const cache = caches.default;
    const hit = await cache.match(request);
    if (hit) return hit;
    const body = await env.M3.get(key, 'arrayBuffer');
    if (!body) return new Response('Not found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
    const res = new Response(body, {
      headers: { 'Content-Type': FILE_TYPES[ext], 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=60' },
    });
    await cache.put(request, res.clone());
    return res;
  }
  if (!env.REVOKE_KEY || request.headers.get('X-M3-Key') !== env.REVOKE_KEY) return new Response('Forbidden', { status: 403 });
  if (request.method === 'PUT') {
    const body = await request.arrayBuffer();
    if (!body.byteLength || body.byteLength > 25 * 1024 * 1024) return new Response('Bad size', { status: 413 });
    await env.M3.put(key, body);
    await caches.default.delete(new Request(request.url));
    return json({ ok: true, size: body.byteLength });
  }
  if (request.method === 'DELETE') {
    await env.M3.delete(key);
    await caches.default.delete(new Request(request.url));
    return json({ ok: true });
  }
  return new Response('Method not allowed', { status: 405 });
}

// ---------- Підсумок дня по конструктору кухні ----------
// KV kday:<РРРР-ММ-ДД за Києвом> — лічильники дня (40 днів). Відвідувачів рахуємо за Telegram id або хешем IP (сам IP не зберігаємо).
const DAY_CRON = '0 19 * * *';
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const kyivDay = (t = Date.now()) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const dayNew = () => ({ opens: 0, tgOpens: 0, ids: [], tgIds: 0, phones: 0, calcs: 0, calcPaid: 0, calcTest: 0, payReq: 0, pdfs: 0, orders: 0 });
async function dayAdd(env, fn, day = kyivDay(), prod = 'k') {
  const key = `${prod === 'w' ? 'wday' : prod === 'c' ? 'cday' : 'kday'}:${day}`;
  try {
    const s = { ...dayNew(), ...JSON.parse((await env.M3.get(key)) || '{}') };
    fn(s);
    await env.M3.put(key, JSON.stringify(s), { expirationTtl: 40 * 86400 });
  } catch (e) { console.log(JSON.stringify({ kday: 'fail', e: String(e) })); }
}
async function dayReport(env, day) {
  const s = { ...dayNew(), ...JSON.parse((await env.M3.get(`kday:${day}`)) || '{}') };
  const [y, m, d] = day.split('-');
  const free = s.calcs - s.calcPaid - s.calcTest;
  return [`📊 <b>Конструктор кухні за ${d}.${m}.${y}</b>`,
    `👀 Заходили: <b>${s.ids.length}</b> ${plural(s.ids.length, 'людина', 'людини', 'людей')} (відкриттів ${s.opens}) — з Telegram ${s.tgIds}, з браузера ${s.ids.length - s.tgIds}`,
    `📱 Нових номерів: ${s.phones}`,
    `🧮 Прорахунків: ${s.calcs}${s.calcs ? ` (безкоштовних ${free}, платних ${s.calcPaid}${s.calcTest ? `, тестових ${s.calcTest}` : ''})` : ''}`,
    `📄 PDF клієнтам: ${s.pdfs}`,
    `💳 Хотіли оплатити: ${s.payReq}`,
    `📨 Заявок: ${s.orders}`].join('\n')
    + await wardrobeDay(env, day);
}
/** Шафа (поки в розробці) — один рядок, якщо за день щось було. */
async function wardrobeDay(env, day) {
  const w = JSON.parse((await env.M3.get(`wday:${day}`)) || 'null');
  const cb = JSON.parse((await env.M3.get(`cday:${day}`)) || 'null');
  const ln = (t, x) => (x ? `\n\n${t}: заходили ${(x.ids || []).length}, прорахунків ${x.calcs || 0}, PDF ${x.pdfs || 0}, заявок ${x.orders || 0}` : '');
  return ln('🚪 Конструктор шафи', w) + ln('🗄 Тумби і комоди', cb);
}
/** Сторінка конструктора відкрита — порахувати відвідувача. */
async function kitchenVisit(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
  const h = { ...cors(origin), 'Cache-Control': 'no-store' };
  const raw = await request.text();
  let d = {};
  try { d = JSON.parse(raw.slice(0, 5000)); } catch { d = {}; }
  const tgUser = d.initData ? await verifiedUser(d.initData, env.BOT_TOKEN) : null;
  let who;
  if (tgUser) who = `t${tgUser.id}`;
  else {
    const ip = request.headers.get('CF-Connecting-IP') || 'x';
    const dg = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`m3:${ip}:${kyivDay()}`)));
    who = `i${[...dg.slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  await dayAdd(env, (s) => {
    s.opens++;
    if (tgUser) s.tgOpens++;
    if (!s.ids.includes(who) && s.ids.length < 2000) { s.ids.push(who); if (tgUser) s.tgIds++; }
  }, undefined, d.product === 'w' || d.product === 'c' ? d.product : 'k');
  return json({ ok: true }, h);
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const fm = FILE_RE.exec(path);
    if (fm) return files(request, env, fm[1], fm[2]);
    if (path === '/revoke' && request.method === 'POST') return revoke(request, env);
    if (path === '/republished' && request.method === 'POST') return republished(request, env);
    if (path === '/register' && request.method === 'POST') return register(request, env);
    if (path === '/tg' && request.method === 'POST') return onUpdate(request, env);
    if (path === '/drillkey' && request.method === 'POST') return drillKey(request, env);
    if (path === '/sheetpdf' && request.method === 'POST') return sheetPdf(request, env);
    if (path === '/kitchen' && request.method === 'POST') return kitchenOrder(request, env);
    if (path === '/kprice') return kitchenPrice(request, env);
    if (path === '/kpdf') return kitchenPdf(request, env);
    if (path === '/kvisit') return kitchenVisit(request, env);
    if (path === '/wprice') return kitchenPrice(request, env, PROD.w);
    if (path === '/wpdf') return kitchenPdf(request, env, PROD.w);
    if (path === '/cprice') return kitchenPrice(request, env, PROD.c);
    if (path === '/cpdf') return kitchenPdf(request, env, PROD.c);
    return onEvent(request, env);
  },
  async scheduled(event, env, ctx) {
    // 19:00 UTC (21:00 Київ взимку) — підсумок дня по конструктору кухні; 07:00 — нагадування «клієнт мовчить»
    if (event.cron === DAY_CRON) ctx.waitUntil(dayReport(env, kyivDay()).then((t) => toManager(env, t)));
    else ctx.waitUntil(remindSilent(env));
  },
};
