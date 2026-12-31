// Повна автоматична публікація замовлення — без участі людини.
// Використання:  node tools/publish-order.mjs "шлях\до\папки замовлення"
//   (або перетягнути папку на «M3-publish.bat»; або скрипт БАЗИС запускає сам)
//
// Кроки: знайти .dae → конвертувати (+ КП) → git push → дочекатися оновлення сайту →
//        зробити прев'ю → надіслати картку в Telegram-бот.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Повний шлях (realpath): батник із БАЗИСу запускає нас коротким 8.3 (3D-VIE~1), і Vite з ним не знаходить бібліотеки
const ROOT = fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const SITE = 'https://yuriituroksabadosh-wq.github.io/3d-viewer/';
const LOG = path.join(ROOT, 'publish-log.txt');
process.chdir(ROOT);

// Публікація йде у ФОНІ: вікно, яке відкриває БАЗИС, лише запускає її й закривається саме.
// Раніше вся робота йшла в цьому вікні, і якщо його закрити, поки «Конвертую модель…», публікація вмирала мовчки
// (№30/2, 31.12). Результат — карткою в бот, помилка — повідомленням у бот і в publish-log.txt.
// --fg — по-старому, у цьому вікні.
if (!process.env.M3_PUBLISH_BG && !process.argv.includes('--fg')) {
  const child = spawn(process.execPath, process.argv.slice(1), {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, M3_PUBLISH_BG: '1' },
  });
  child.unref();
  console.log('Публікація пішла у фоні — це вікно можна закривати.');
  console.log('Коли буде готово, картка прийде в бот (зазвичай 1–3 хв). Помилку бот теж напише.');
  process.exit(0);
}

const log = (s) => {
  const line = `[${new Date().toLocaleTimeString('uk-UA')}] ${s}`;
  console.log(line);
  fs.appendFileSync(LOG, line + '\n');
};
// Будь-яке падіння (конвертер, git, прев'ю) — у лог, а не лише у вікно консолі, яке закривають
process.on('uncaughtException', (e) => { try { fs.appendFileSync(LOG, `[${new Date().toLocaleTimeString('uk-UA')}] ПОМИЛКА: ${(e && (e.stack || e.message)) || e}\n`); } catch {} console.error(e); tgFail((e && e.message) || e); process.exit(1); });
process.on('unhandledRejection', (e) => { throw e; });
// Закрили вікно консолі / Ctrl+C / вихід — теж у лог (якщо нічого не записалось, процес убили ззовні)
for (const sig of ['SIGHUP', 'SIGINT', 'SIGBREAK', 'SIGTERM']) {
  process.on(sig, () => { try { fs.appendFileSync(LOG, `[${new Date().toLocaleTimeString('uk-UA')}] ПЕРЕРВАНО: ${sig === 'SIGHUP' ? 'закрили вікно публікації' : sig}\n`); } catch {} process.exit(1); });
}
process.on('exit', (c) => { if (c) try { fs.appendFileSync(LOG, `[${new Date().toLocaleTimeString('uk-UA')}] Публікація завершилась з кодом ${c}\n`); } catch {} });
// Помилку — у бот (у фоні вікна немає, а лог ніхто не дивиться)
const tgFail = (msg) => {
  if (process.env.M3_NO_TG) return; // для тестів
  try {
    const code = "const fs=require('fs');const t=JSON.parse(fs.readFileSync('bot.config.json','utf8')).botToken;"
      + "const c=JSON.parse(fs.readFileSync('keys/telegram.json','utf8')).chatId;"
      + "fetch('https://api.telegram.org/bot'+t+'/sendMessage',{method:'POST',headers:{'content-type':'application/json'},"
      + "body:JSON.stringify({chat_id:c,text:process.argv[1]})}).then(()=>{},()=>{});";
    execFileSync(process.execPath, ['-e', code, '⚠️ Публікація не вдалась: ' + String(msg).slice(0, 600)], { cwd: ROOT, timeout: 20000, stdio: 'ignore' });
  } catch {}
};
const fail = (s) => {
  log('ПОМИЛКА: ' + s);
  tgFail(s);
  process.exit(1);
};
const node = (args) => execFileSync(process.execPath, args, { stdio: 'inherit', cwd: ROOT });
// Асинхронно: поки йде прев'ю, у цьому ж процесі має відповідати тимчасовий сервер Vite
// (execFileSync блокував процес — сервер мовчав, і прев'ю щоразу падало по таймауту через 2 хв)
const nodeAsync = (args) => new Promise((res, rej) => {
  spawn(process.execPath, args, { stdio: 'inherit', cwd: ROOT }).on('exit', (c) => (c === 0 ? res() : rej(new Error('код ' + c)))).on('error', rej);
});

// git: з PATH або зі стандартного місця
const GIT = ['C:/Program Files/Git/cmd/git.exe', 'C:/Program Files/Git/bin/git.exe'].find((p) => fs.existsSync(p)) || 'git';
const git = (args) => execFileSync(GIT, args, { cwd: ROOT, encoding: 'utf8' });

// ---- 1. Папка замовлення і модель ----
// Папка: з аргументу або з файла-заявки publish-request.txt (його пише скрипт БАЗИС —
// так шлях із пробілами й кирилицею не ламається при запуску через cmd)
let dir = (process.argv[2] || '').replace(/^"|"$/g, '').trim();
// Тест без .dae (скрипт 1.6+): друге слово/рядок заявки «nodae» або аргумент --nodae
let noDae = process.argv.includes('--nodae');
const REQUEST = path.join(ROOT, 'publish-request.txt');
if (!dir && fs.existsSync(REQUEST)) {
  const lines = fs.readFileSync(REQUEST, 'utf8').replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim());
  dir = lines[0];
  if (lines.includes('nodae')) noDae = true;
  fs.rmSync(REQUEST, { force: true });
}
if (dir && fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir);
if (!dir || !fs.existsSync(dir)) fail('Не вказано папку замовлення або її не існує: ' + dir);
log('Папка замовлення: ' + dir);

const daes = fs.readdirSync(dir).filter((f) => /[.]dae$/i.test(f))
  .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
if (!daes.length && !noDae) fail('У папці немає .dae — збережіть модель у БАЗИСі як COLLADA (*.dae) у цю папку.');
const dae = noDae ? path.join(dir, 'm3-viewer.json') : path.join(dir, daes[0].f);
log(noDae ? 'Модель: БЕЗ .dae — з геометрії скрипта (тест)' : 'Модель: ' + daes[0].f);

// ---- 2. Назва для посилання: назва виробу латиницею + номер папки ----
let meta = {};
const infoPath = path.join(dir, 'm3-viewer.json');
if (fs.existsSync(infoPath)) {
  const raw = fs.readFileSync(infoPath);
  let text = new TextDecoder('utf-8').decode(raw);
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1251').decode(raw);
  meta = JSON.parse(text.replace(/^\uFEFF/, ''));
} else {
  log('Увага: немає m3-viewer.json (скрипт «Експорт для 3D-перегляду» не запускався) — без назви, префікса й кріплень');
}
const TR = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ъ: '', ё: 'io' };
const translit = (s) => String(s || '').toLowerCase().split('').map((c) => (c in TR ? TR[c] : c)).join('')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const num = (/^([0-9]+)/.exec(path.basename(dir)) || /([0-9]+)/.exec(meta.prefix || '') || [])[1] || '';
const base = translit(meta.name || (noDae ? path.basename(dir) : path.basename(dae, path.extname(dae)))).slice(0, 40) || 'model';
// Випадковий хвіст у посиланні, щоб чужі моделі не можна було знайти перебором номерів («sanvuzol-k7f2q-49»).
// Хвіст — посередині: пошук за номером («стат 49», M3-extend 49, відміна) і далі бачить «…-49» у кінці.
// Повторна публікація того самого замовлення бере той самий хвіст (keys/slugs.json, поза git).
// Старі моделі без хвоста (вже розіслані посилання) лишаються як були.
const plain = [base, num].filter(Boolean).join('-');
const SLUGS = path.join(ROOT, 'keys', 'slugs.json');
const slugs = fs.existsSync(SLUGS) ? JSON.parse(fs.readFileSync(SLUGS, 'utf8')) : {};
let slug;
if (noDae) slug = plain + '-test';
else if (slugs[plain]) slug = slugs[plain];
else if (fs.existsSync(path.join(ROOT, 'data', `${plain}.glb`))) slug = plain;
else {
  const tail = [...randomBytes(5)].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
  slug = [base, tail, num].filter(Boolean).join('-');
  slugs[plain] = slug;
  fs.mkdirSync(path.dirname(SLUGS), { recursive: true });
  fs.writeFileSync(SLUGS, JSON.stringify(slugs, null, 2));
}
log('Назва в посиланні: ' + slug);

// ---- 3. Конвертація (+ шифрування КП з папки) ----
log('Конвертую модель…');
node([path.join('tools', 'convert-dae.mjs'), dae, slug]);
const glb = path.join(ROOT, 'data', `${slug}.glb`);
if (!fs.existsSync(glb)) fail('Конвертація не створила ' + glb);

// ---- 4. Публікація: лише файли цього замовлення ----
log('Викладаю на сайт…');
// Термін дії пропозиції: 14 днів (або meta.validDays зі скрипта БАЗИС); продовжити — M3-extend.bat
const OFFER_DAYS = Number(meta.validDays) > 0 ? Number(meta.validDays) : 14;
const expiryFile = path.join(ROOT, 'data', 'expiry.json');
const expiry = fs.existsSync(expiryFile) ? JSON.parse(fs.readFileSync(expiryFile, 'utf8')) : {};
const until = new Date(Date.now() + OFFER_DAYS * 86400e3);
expiry[slug] = `${until.getFullYear()}-${String(until.getMonth() + 1).padStart(2, '0')}-${String(until.getDate()).padStart(2, '0')}`;
fs.writeFileSync(expiryFile, JSON.stringify(expiry, null, 2) + '\n');
log(`Пропозиція дійсна до ${expiry[slug].split('-').reverse().join('.')} (${OFFER_DAYS} дн.)`);
// Модель, КП і присадка — у сховище воркера (KV), щоб git не розростався. Якщо воркер ще старий — як раніше, у git.
const WORKER = 'https://m3-notify.yurii-turok-sabadosh.workers.dev';
const blobs = ['glb', 'kp.bin', 'drill.bin'].map((e) => `${slug}.${e}`);
let stored = false;
try {
  const key = fs.readFileSync(path.join(ROOT, 'keys', 'revoke.txt'), 'utf8').trim();
  for (const b of blobs) {
    const p = path.join(ROOT, 'data', b);
    const r = fs.existsSync(p)
      ? await fetch(`${WORKER}/f/${b}`, { method: 'PUT', headers: { 'X-M3-Key': key }, body: fs.readFileSync(p) })
      : await fetch(`${WORKER}/f/${b}`, { method: 'DELETE', headers: { 'X-M3-Key': key } }); // старий КП/присадка — геть
    if (!r.ok) throw new Error(`${b}: ${r.status}`);
  }
  stored = true;
  log('Файли моделі — у сховищі воркера (не в git)');
} catch (e) {
  log('Сховище воркера недоступне (' + (e.message || e) + ') — викладаю файли в git, як раніше');
}
const files = [...(stored ? [] : blobs.map((b) => `data/${b}`)), 'data/expiry.json', ...(fs.existsSync(path.join(ROOT, 'data', 'hw')) ? fs.readdirSync(path.join(ROOT, 'data', 'hw')).map((f) => 'data/hw/' + f) : [])].filter((f) => fs.existsSync(path.join(ROOT, f)));
git(['add', '-f', ...files]); // -f: data/*.glb тощо в .gitignore (запасний шлях без воркера)
const staged = git(['diff', '--cached', '--name-only']).trim();
if (staged) {
  git(['-c', 'user.name=Yurii Turok', '-c', 'user.email=yurii.turok.sabadosh@gmail.com',
    'commit', '-q', '-m', `Замовлення ${slug}: модель${files.length > 1 ? ' і КП' : ''}`]);
  git(['push', '-q', 'origin', 'main']);
  log('Викладено: ' + files.join(', '));
} else {
  log('Файли не змінились — викладати нічого');
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
// Для списку «📦 3D-проєкти» в боті менеджера: назва виробу, номер і клієнт (назва папки замовлення без номера)
function projectInfo() {
  let folder = path.basename(path.resolve(dir));
  if (!/^[0-9]+[.]/.test(folder)) folder = path.basename(path.dirname(path.resolve(dir))); // підпапка «Шафа» → «50.Ірина Халатюк»
  const client = folder.replace(/^[0-9]+[.\s]*/, '').trim();
  return { title: meta.name || '', client, num };
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

// ---- 5. Прев'ю — локально, одразу (не чекаючи GitHub): тимчасовий сервер Vite на цьому комп'ютері ----
log('Роблю прев\'ю…');
let shot = false;
let devServer = null;
try {
  const { createServer } = await import('vite');
  devServer = await createServer({ root: ROOT, logLevel: 'silent', server: { port: 5174, strictPort: false } });
  await devServer.listen();
  const local = devServer.resolvedUrls?.local?.[0] || 'http://localhost:5174/';
  for (let i = 1; i <= 2 && !shot; i++) {
    try {
      await nodeAsync([path.join('tools', 'preview.mjs'), slug, local]);
      shot = true;
    } catch {
      log(`Прев'ю: спроба ${i} не вдалась${i < 2 ? ', повторюю…' : ''}`);
    }
  }
} catch (e) {
  log('Локальний сервер для прев\'ю не стартував: ' + (e.message || e));
} finally {
  if (devServer) await devServer.close();
}
if (!shot) log('Прев\'ю не вийшло — картка піде без фото');

// ---- 6. Картка в Telegram — одразу. Якщо замовник відкриє раніше, ніж оновиться сайт,
//         перегляд покаже «Модель ще публікується…» і сам спробує ще раз ----
log('Надсилаю картку в бот…');
node([path.join('tools', 'send-tg.mjs'), slug]);
log('Картку надіслано. Перешліть її замовнику (сайт оновиться приблизно за хвилину).');

// ---- 7. Контроль: чекаємо, поки сайт віддасть САМЕ ЦІ файли (звіряємо вміст) ----
const wanted = [
  ...files.map((f) => ({ f, url: SITE + f, hash: sha(fs.readFileSync(path.join(ROOT, f))) })),
  ...(stored ? blobs.filter((b) => fs.existsSync(path.join(ROOT, 'data', b)))
    .map((b) => ({ f: b, url: `${WORKER}/f/${b}`, hash: sha(fs.readFileSync(path.join(ROOT, 'data', b))) })) : []),
];
log('Перевіряю оновлення сайту…');
let ok = false;
for (let i = 0; i < 60 && !ok; i++) {
  try {
    ok = true;
    for (const { url, hash } of wanted) {
      const r = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok || sha(Buffer.from(await r.arrayBuffer())) !== hash) { ok = false; break; }
    }
  } catch { ok = false; /* мережа — пробуємо ще */ }
  if (!ok) await sleep(5000);
}
if (!ok) fail('Сайт не оновився за 5 хв. Перевірте інтернет і запустіть ще раз.');
log(`Готово: ${slug}. Сайт оновлено.`);

// ---- 7. Нова версія → воркеру: якщо модель чи КП змінились, підтвердження клієнта скидається,
// а тим, хто вже натискав «Підтверджую»/«Є корективи», бот пише «проєкт оновлено» (з посиланням як у картці).
// Старий воркер без /republished (404) чи без інтернету — публікацію не ламає.
try {
  const h = createHash('sha256');
  const glb = path.join(ROOT, 'data', `${slug}.glb`);
  if (fs.existsSync(glb)) h.update(fs.readFileSync(glb));
  for (const k of fs.readdirSync(dir).filter((x) => /^(кп.*[.]pdf|договір.*[.](pdf|docx))$/i.test(x)).sort()) h.update(k).update(fs.readFileSync(path.join(dir, k)));
  const ver = h.digest('hex').slice(0, 32);
  let url = `https://t.me/m3_prodject_bot/view?startapp=${slug}`;
  const keyFile = path.join(ROOT, 'keys', `${slug}.txt`);
  const km = fs.existsSync(keyFile) && fs.existsSync(path.join(ROOT, 'data', `${slug}.kp.bin`)) && /kp=([A-Za-z0-9_-]{43})/.exec(fs.readFileSync(keyFile, 'utf8'));
  if (km) url += `__${km[1]}`;
  const key = fs.readFileSync(path.join(ROOT, 'keys', 'revoke.txt'), 'utf8').trim();
  const r = await fetch(`${WORKER}/republished`, { method: 'POST', headers: { 'X-M3-Key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, ver, url, ...projectInfo() }) });
  const j = r.ok ? await r.json() : null;
  if (j && j.reset) log(`Нова версія: підтвердження скинуто, клієнтам «оновлено» — ${j.sent}`);
  else if (!r.ok) log(`Воркер не прийняв версію (${r.status}) — підтвердження не скинуто (задеплойте воркер)`);
} catch (e) {
  log('Версію воркеру не передано: ' + (e.message || e));
}
