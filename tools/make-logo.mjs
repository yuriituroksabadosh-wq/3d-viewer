// Нове лого М3 (кругле, чорне з золотим кільцем) → PNG з прозорими кутами для сайту, PDF і креслень.
// node tools/make-logo.mjs [джерело.jpg]   (за замовчуванням brand/logo-m3-src.jpg)
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2] || path.join(root, 'brand', 'logo-m3-src.jpg');
const out = path.join(root, 'src', 'assets');

// Коло в джерелі 1254×1254: центр і радіус по зовнішньому краю золотого кільця (підібрано за картинкою)
const CX = +process.env.CX || 627, CY = +process.env.CY || 610, R = +process.env.R || 604;

const d = 2 * R;
const mask = Buffer.from(`<svg width="${d}" height="${d}"><circle cx="${R}" cy="${R}" r="${R}" fill="#fff"/></svg>`);
const round = await sharp(src)
  .extract({ left: CX - R, top: CY - R, width: d, height: d })
  .composite([{ input: mask, blend: 'dest-in' }])
  .png().toBuffer();

for (const [name, size] of [['logo-m3-round.png', 512], ['logo-m3-round-128.png', 128]]) {
  await sharp(round).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(out, name));
  console.log(name, size);
}
fs.mkdirSync(path.join(root, 'public'), { recursive: true });
await sharp(round).resize(180, 180).png().toFile(path.join(root, 'public', 'apple-touch-icon.png'));
