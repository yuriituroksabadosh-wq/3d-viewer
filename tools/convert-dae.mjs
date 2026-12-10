// Конвертер моделі з БАЗИСу (COLLADA .dae + папка текстур) у стиснутий GLB для сайту.
// Використання:  npm run convert -- "шлях\до\Модель.dae" назва-латиницею
//                або "шлях\до\m3-viewer.json" — модель без .dae, з геометрії скрипта БАЗИС 1.6+ (tools/geom-build.mjs)
// Результат:     data/<назва>.glb
//
// Кроки: assimp (той самий рушій, яким БАЗИС пише .dae) -> GLB,
// потім glTF-Transform: дедуплікація, інстансинг, стиснення сіток (meshopt) і текстур (webp, до 1024 px).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, instance, prune, weld, textureCompress, meshopt, getBounds, mergeDocuments } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { daeToDocument } from './dae-parse.mjs';
import { fetchHwImages } from './hw-images.mjs';
import { geomToDocument, textureMap } from './geom-build.mjs';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const [daeArg, slug] = args.filter((a) => !a.startsWith("--"));
// Повне замовлення з БАЗИСу часто містить ім'я клієнта, а сайт публічний — додаємо лише на явний запит
const withOrder = args.includes("--with-order");
if (!daeArg || !slug || !/^[a-zA-Z0-9-]{1,64}$/.test(slug)) {
  console.error('Використання: npm run convert -- "шлях\\до\\Модель.dae" назва-латиницею');
  process.exit(1);
}

const daePath = path.resolve(daeArg);
const daeDir = path.dirname(daePath);
const outPath = path.resolve('data', `${slug}.glb`);
const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' МБ';

// Збирає всі файли, на які посилається .dae (текстури), з розкодованими шляхами
function referencedFiles(daeText) {
  const refs = new Set();
  for (const m of daeText.matchAll(/<init_from>([^<]+)<\/init_from>/g)) {
    const raw = m[1].trim();
    if (!/\.(jpe?g|png|bmp|tga|gif|webp)$/i.test(raw)) continue;
    refs.add(decodeURIComponent(raw).replace(/\\/g, '/'));
  }
  return [...refs];
}

// Назва ефекту/матеріалу → дифузний колір [r, g, b] (як записав БАЗИС, без масштабування)
function effectColors(daeText) {
  const map = new Map();
  for (const m of daeText.matchAll(/<effect\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/effect>/g)) {
    const c = /<diffuse>\s*<color[^>]*>([^<]+)<\/color>/.exec(m[2]);
    if (!c) continue;
    const rgb = c[1].trim().split(/\s+/).slice(0, 3).map(Number);
    if (rgb.length === 3 && rgb.every(Number.isFinite)) map.set(m[1], rgb);
  }
  return map;
}

// id вузла → назва з атрибута name (з розкодуванням XML-сутностей)
function nodeNamesById(daeText) {
  const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const map = new Map();
  for (const m of daeText.matchAll(/<node\b([^>]*)>/g)) {
    const id = /\bid="([^"]*)"/.exec(m[1]);
    const name = /\bname="([^"]*)"/.exec(m[1]);
    if (id && name) map.set(id[1], unxml(name[1]));
  }
  return map;
}

console.log('1/3 Читаю', daePath, mb(fs.statSync(daePath).size));
// Без .dae: вхід — m3-viewer.json з розділом geom
const fromGeom = /\.json$/i.test(daePath);
const daeBytes = fromGeom ? Buffer.alloc(0) : fs.readFileSync(daePath);
const refs = referencedFiles(daeBytes.toString('utf8'));

// ---- 2. glTF-Transform: оптимізація ----
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

// ---- 1. DAE -> документ glTF: свій швидкий розбір; якщо не впорався — assimp ----
let doc;
let tmp = null;
const t0 = Date.now();
if (fromGeom) {
  const raw = fs.readFileSync(daePath);
  let text = new TextDecoder('utf-8').decode(raw);
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1251').decode(raw);
  const g = JSON.parse(text.replace(/^\uFEFF/, '')).geom;
  if (!g || !Array.isArray(g.panels) || !g.panels.length) {
    console.error('У m3-viewer.json немає геометрії (потрібен скрипт «Експорт для 3D-перегляду» 1.6+).');
    process.exit(1);
  }
  const r = geomToDocument(g, textureMap(path.resolve('.cache', 'texmap.json')));
  doc = r.doc;
  console.log(`2/3 без .dae: плит ${r.panels}, фурнітури (габарити) ${r.boxes}, пропущено ${r.skipped}; матеріалів з текстурою ${r.textured}, кольором ${r.colored} — ${((Date.now() - t0) / 1000).toFixed(1)} с`);
} else if (!args.includes('--assimp')) {
  try {
    doc = daeToDocument(daePath);
    console.log(`2/3 розібрано за ${((Date.now() - t0) / 1000).toFixed(1)} с (без assimp)`);
  } catch (err) {
    console.warn('   швидкий розбір не впорався (' + err.message + ') — пробую assimp');
  }
}
if (!doc) doc = await viaAssimp();

async function viaAssimp() {
  // ---- 1. assimp: DAE -> GLB (текстури поки зовнішні) ----
  const ajs = await require('assimpjs')();
  const files = new ajs.FileList();
  files.AddFile(path.basename(daePath), new Uint8Array(daeBytes));

  // Тимчасова папка: туди кладемо GLB і копії текстур під тими самими відносними шляхами
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dae2glb-'));
  let missing = 0;
  for (const rel of refs) {
    const src = path.join(daeDir, rel);
    if (!fs.existsSync(src)) { console.warn('   немає текстури:', rel); missing++; continue; }
    const bytes = fs.readFileSync(src);
    files.AddFile(rel, new Uint8Array(bytes));
    files.AddFile(path.basename(rel), new Uint8Array(bytes));
    fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(src, path.join(tmp, rel));
  }
  console.log(`   текстур: ${refs.length}, не знайдено: ${missing}`);

  const result = ajs.ConvertFileList(files, 'glb2');
  if (!result.IsSuccess() || result.FileCount() === 0) {
    console.error('assimp не зміг конвертувати файл:', result.GetErrorCode());
    process.exit(1);
  }
  const rawGlb = path.join(tmp, 'raw.glb');
  fs.writeFileSync(rawGlb, result.GetFile(0).GetContent());
  console.log('2/3 assimp → GLB', mb(fs.statSync(rawGlb).size));


  return io.read(rawGlb);
}

// Стіни: якщо в БАЗИСі «Заміри» приховані, SaveTo пише в .dae порожній вузол (№45, №49). Тоді добудовуємо
// їх з геометрії скрипта (m3-viewer.json → geom, той самий світовий простір, мм, Y угору)
if (!fromGeom) addRoomFromGeom(doc);
function addRoomFromGeom(target) {
  const jsonPath = path.join(daeDir, 'm3-viewer.json');
  if (!fs.existsSync(jsonPath)) return;
  let g;
  try {
    const raw = fs.readFileSync(jsonPath);
    let text = new TextDecoder('utf-8').decode(raw);
    if (text.includes('�')) text = new TextDecoder('windows-1251').decode(raw);
    g = JSON.parse(text.replace(/^﻿/, '')).geom;
  } catch { return; }
  const isRoom = (p) => Array.isArray(p.path) && /^замір/i.test(String(p.path[0] || ''));
  const panels = g && Array.isArray(g.panels) ? g.panels.filter(isRoom) : [];
  if (!panels.length) return;
  // Чи є в .dae хоч одна сітка під «Замір…»
  const hasMesh = (n) => !!n.getMesh() || n.listChildren().some(hasMesh);
  if (target.getRoot().listNodes().some((n) => /^замір/i.test(n.getName()) && hasMesh(n))) return;
  const r = geomToDocument({ panels, boxes: [] }, textureMap(path.resolve('.cache', 'texmap.json')));
  const scene = target.getRoot().getDefaultScene() || target.getRoot().listScenes()[0];
  mergeDocuments(target, r.doc);
  for (const s of target.getRoot().listScenes()) {
    if (s === scene) continue;
    for (const n of s.listChildren()) scene.addChild(n);
    s.dispose();
  }
  // Буфери з двох документів — в один (GLB тримає лише один)
  const buffers = target.getRoot().listBuffers();
  for (const acc of target.getRoot().listAccessors()) acc.setBuffer(buffers[0]);
  for (const b of buffers.slice(1)) b.dispose();
  console.log(`   стіни з геометрії скрипта (у .dae «Заміри» порожні — приховані в БАЗИСі): ${r.panels}`);
}

const root = doc.getRoot();

// assimp називає вузли за id з .dae (латинська «каша»), а людські назви лежать в атрибуті name.
// Відновлюємо їх: «Фасад», «Стіна», назви фурнітури тощо.
const names = nodeNamesById(daeBytes.toString('utf8'));
let renamed = 0;
for (const node of root.listNodes()) {
  const id = node.getName();
  const human = names.get(id) ?? names.get(id.replace(/_\d+$/, ''));
  if (human !== undefined && human !== id) { node.setName(human); renamed++; }
}
console.log(`   відновлено назв вузлів: ${renamed}`);

// БАЗИС пише кольори в .dae у діапазоні 0–255 замість 0–1, і assimp обрізає їх до білого.
// Беремо колір із .dae, переводимо в лінійний простір (як вимагає glTF) і ставимо матеріалу без текстури.
const colors = effectColors(daeBytes.toString('utf8'));
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
let recolored = 0;
for (const mat of root.listMaterials()) {
  const name = mat.getName();
  const rgb = colors.get(name) ?? colors.get(name.split('\r')[0]);
  const title = name.split('\r')[0].toLowerCase();
  if (rgb && !mat.getBaseColorTexture()) {
    const scale = Math.max(...rgb) > 1 ? 255 : 1;
    mat.setBaseColorFactor([...rgb.map((c) => toLinear(c / scale)), 1]);
    recolored++;
  }
  if (/хром|сталь|нікел|металл|метал/.test(title)) { mat.setMetallicFactor(1); mat.setRoughnessFactor(0.35); }
  else if (/скло|стекло/.test(title)) { mat.setMetallicFactor(0); mat.setRoughnessFactor(0.1); }
  else { mat.setMetallicFactor(0); }
}
console.log(`   відновлено кольорів матеріалів: ${recolored}`);
console.log(`   до: вузлів ${root.listNodes().length}, сіток ${root.listMeshes().length}, матеріалів ${root.listMaterials().length}, текстур ${root.listTextures().length}`);

await doc.transform(
  dedup(),
  instance({ min: 5 }),
  weld(),
  prune({ keepLeaves: true }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024] }),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);

const scene = root.getDefaultScene() || root.listScenes()[0];

// Параметри виробу з БАЗИСу (скрипт «Експорт для 3D-перегляду» пише m3-viewer.json поруч із моделлю)
const infoPath = path.join(daeDir, "m3-viewer.json");
let drillPanels = null;
let drillExtra = {}; // специфікація фурнітури й шапка для аркушів блоків (лише менеджеру)
if (fs.existsSync(infoPath)) {
  // UTF-8 (через fs) або cp1251 (запасний запис скрипта через system.writeTextFile)
  const rawInfo = fs.readFileSync(infoPath);
  let infoText = new TextDecoder("utf-8").decode(rawInfo).replace(/^﻿/, "");
  if (infoText.includes("�")) infoText = new TextDecoder("windows-1251").decode(rawInfo);
  const meta = JSON.parse(infoText);
  const m3 = {
    name: String(meta.name || "").trim(),
    prefix: String(meta.prefix || "").trim(),
    article: String(meta.article || "").trim(),
    order: withOrder ? meta.order || "" : "",
    // Кріплення без геометрії в .dae (шканти, конфірмати…): точка й осі з БАЗИСу
    fasteners: Array.isArray(meta.fasteners) ? meta.fasteners : [],
    probes: Array.isArray(meta.probes) ? meta.probes : [],
  };
  scene.setExtras({ ...scene.getExtras(), m3 });
  // Присадка — НЕ в модель (вона публічна), а окремим зашифрованим файлом лише для менеджера
  if (Array.isArray(meta.drill) && meta.drill.length) drillPanels = meta.drill;
  // У шапку аркуша — лише номер замовлення (префікс) і назва виробу, без імені замовника
  if (Array.isArray(meta.spec) && meta.spec.length) await fetchHwImages(meta.spec);
  drillExtra = { spec: Array.isArray(meta.spec) ? meta.spec : [], info: { name: m3.name, prefix: m3.prefix } };
  console.log(`   кріплень з БАЗИСу: ${m3.fasteners.length}`);
  console.log(`   параметри виробу: «${m3.name}» ${m3.prefix}${withOrder ? ", замовлення: " + m3.order : " (замовлення не додано: --with-order)"}`);
} else {
  console.log("   m3-viewer.json не знайдено — назва виробу буде з адреси (запустіть у БАЗИСі «Експорт для 3D-перегляду»)");
}
const b = getBounds(scene);
const size = b.max.map((v, i) => v - b.min[i]);
console.log(`   після: вузлів ${root.listNodes().length}, сіток ${root.listMeshes().length}, текстур ${root.listTextures().length}`);
console.log('   габарити (одиниці файлу):', size.map((v) => v.toFixed(3)).join(' × '));

fs.mkdirSync(path.dirname(outPath), { recursive: true });
await io.write(outPath, doc);
if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
console.log('3/3 Готово:', outPath, mb(fs.statSync(outPath).size));

// Присадка: data/<назва>.drill.bin — AES-256-GCM, [12 байт IV][шифротекст]. Ключ = HMAC-SHA256(токен бота, "m3-drill"):
// окремо не зберігається, воркер віддає його лише менеджеру (перевіряє підпис Telegram і id).
const drillOut = path.join(path.dirname(outPath), `${slug}.drill.bin`);
if (drillPanels) {
  const { createHmac, createCipheriv, randomBytes } = await import('node:crypto');
  const token = JSON.parse(fs.readFileSync(path.resolve('bot.config.json'), 'utf8')).botToken;
  const key = createHmac('sha256', token).update('m3-drill').digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ v: 1, panels: drillPanels, ...drillExtra }), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  fs.writeFileSync(drillOut, Buffer.concat([iv, body]));
  const holes = drillPanels.reduce((s, p) => s + (p.h ? p.h.length : 0), 0);
  console.log(`Присадка: деталей ${drillPanels.length}, отворів ${holes} → ${path.basename(drillOut)} (зашифровано)`);
} else if (fs.existsSync(drillOut)) {
  fs.rmSync(drillOut); // стара присадка до нової моделі не підходить
}

// КП з папки замовлення: PDF, назва якого починається на «КП» (наприклад, КП_48.pdf), шифруємо автоматично
const kpFiles = fs.readdirSync(daeDir).filter((f) => /^кп.*[.]pdf$/i.test(f));
if (kpFiles.length) {
  // Якщо КП кілька — беремо всі (за назвою), клієнт перемикає їх кнопками
  kpFiles.sort((a, b) => a.localeCompare(b, 'uk', { numeric: true }));
  console.log('КП знайдено:', kpFiles.join(', '));
  const docs = kpFiles.map((f) => path.join(daeDir, f));
  const contract = contractPdf(daeDir);
  if (contract) docs.push(contract);
  execFileSync(process.execPath, [path.resolve('tools', 'encrypt-kp.mjs'), ...docs, slug], { stdio: 'inherit' });
} else {
  console.log('КП у папці не знайдено (файл має починатися на «КП» і бути .pdf) — модель буде без КП');
}

/** Договір з папки замовлення — окремою вкладкою поруч із КП (тим самим ключем).
 *  Договір*.docx (його заповнює кошторис) → PDF через Word у тимчасову папку; готовий Договір*.pdf — якщо він новіший. */
function contractPdf(dir) {
  const pick = (re) => fs.readdirSync(dir).filter((f) => re.test(f) && !f.startsWith('~$'))
    .map((f) => ({ p: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
  const docx = pick(/^договір.*[.]docx$/i);
  const pdf = pick(/^договір.*[.]pdf$/i);
  if (pdf && (!docx || pdf.t >= docx.t)) { console.log('Договір:', path.basename(pdf.p)); return pdf.p; }
  if (!docx) { console.log('Договору в папці немає (Договір_NN.docx) — КП без договору'); return null; }
  const out = path.join(os.tmpdir(), path.basename(docx.p).replace(/[.]docx$/i, '.pdf'));
  fs.rmSync(out, { force: true });
  // Шляхи — через змінні середовища: кирилиця й пробіли не ламають команду
  const ps = '$ErrorActionPreference="Stop"; $w = New-Object -ComObject Word.Application; $w.Visible = $false; $w.DisplayAlerts = 0; '
    + 'try { $d = $w.Documents.Open($env:M3_IN, $false, $true); $d.ExportAsFixedFormat($env:M3_OUT, 17); $d.Close(0) } finally { $w.Quit() }';
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { env: { ...process.env, M3_IN: docx.p, M3_OUT: out }, stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 });
  } catch (e) {
    console.log('Договір: не вдалося зробити PDF через Word (' + String(e.stderr || e.message).trim().split(/\r?\n/)[0] + ') — КП без договору');
    return null;
  }
  if (!fs.existsSync(out)) { console.log('Договір: Word не створив PDF — КП без договору'); return null; }
  console.log('Договір:', path.basename(docx.p), '→ PDF');
  return out;
}
