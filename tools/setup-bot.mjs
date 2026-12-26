// Одноразове налаштування бота: команди «стат» і пересилання повідомлень клієнтів менеджеру.
// Запуск: M3-bot-setup.bat (один раз; повторний запуск безпечний).
//  1. Каже Telegram надсилати повідомлення боту на воркер (setWebhook). Секрет вебхука — HMAC від токена бота,
//     воркер рахує його так само, тож у Cloudflare нічого записувати не треба.
//  2. Додає команду /stat у меню бота (лише в чаті менеджера).

import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const WORKER = 'https://m3-notify.yurii-turok-sabadosh.workers.dev';

const token = JSON.parse(fs.readFileSync('bot.config.json', 'utf8')).botToken;
const secret = createHmac('sha256', token).update('m3-webhook').digest('hex');
const tg = (method, body) => fetch(`https://api.telegram.org/bot${token}/${method}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((x) => x.json());

console.log('1/3 Підключаю бота до воркера…');
const w = await tg('setWebhook', { url: `${WORKER}/tg`, secret_token: secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
if (!w.ok) { console.error('Telegram: ' + w.description); process.exit(1); }

console.log('2/3 Додаю команду в меню бота…');
const chatId = JSON.parse(fs.readFileSync(path.join('keys', 'telegram.json'), 'utf8')).chatId;
// Команди клієнта (кнопка «Меню» ліворуч від поля вводу): на кожну бот присилає inline-кнопку з ціною
const CLIENT_COMMANDS = [
  { command: 'kitchen', description: '🧮 Прорахунок кухні' },
  { command: 'wardrobe', description: '🚪 Конструктор шафи' },
  { command: 'cabinet', description: '🗄 Тумби і комоди' },
  { command: 'start', description: 'Головне меню' },
];
await tg('setMyCommands', {
  commands: [{ command: 'projects', description: '📦 3D-проєкти: /projects або /projects 49' }, ...CLIENT_COMMANDS, { command: 'stat', description: 'Статистика: /stat або /stat 46' }],
  scope: { type: 'chat', chat_id: chatId },
});

// Що клієнт бачить ще ДО «Запустити» і кнопка «Меню» (ліворуч від поля вводу) — у всіх чатах.
// Кнопка біля поля вводу — «М3»: відкриває головну (home.html) з усіма конструкторами.
// Головна відкривається з initData, і він зберігається при переході в конструктор — ціну видно.
// Команди (/kitchen, /wardrobe, /cabinet) лишаються: їх видно, якщо набрати «/».
const HOME_URL = `https://yuriituroksabadosh-wq.github.io/3d-viewer/home.html?v=${Date.now().toString(36)}`;
console.log('3/3 Опис бота і кнопка «М3»…');
const checks = [
  await tg('setMyCommands', { commands: CLIENT_COMMANDS }),
  await tg('setMyDescription', { description: 'М3 — меблі на замовлення.\n\n🧮 Порахуйте кухню за хвилину: оберіть модулі, фасади й стільницю — ціна одразу.\n🚪 Зберіть шафу-купе чи розпашну — теж з ціною.\n🗄 Комод, тумба приліжкова, підвісна чи у ванну — теж з ціною.\n✉️ Або напишіть менеджеру з будь-яким питанням.\n\nУсе в одному місці — кнопка «М3» біля поля вводу. Натисніть «Запустити» ↓' }),
  await tg('setMyShortDescription', { short_description: 'М3: прорахунок кухні, шафи й тумб за хвилину і зв\'язок з менеджером.' }),
  await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'М3', web_app: { url: HOME_URL } } }),
];
for (const c of checks) if (!c.ok) console.error('Telegram: ' + c.description);

console.log('\nГотово! Напишіть боту «стат» — він покаже, хто що відкривав.');
