// Комерційна пропозиція (КП): зашифрований PDF на сайті + ключ у посиланні після «#».
// Без ключа файл не розшифрувати; ключ на сервер не потрапляє.
// Кілька КП в одному файлі: «M3KP» + довжина JSON (4 байти LE) + JSON [{name,size}] + PDF підряд.

import { openSheet } from './extras.js';
import { startParam } from './telegram.js';
import { fetchFile } from './files.js';

/** Ключ з адреси: …#kp=<ключ> або …?kp=<ключ> */
export function kpKey() {
  // 0) пряме посилання Telegram: ?startapp=<назва>__<ключ>
  const sp = startParam();
  if (sp && sp.kp) return sp.kp;
  // 1) після # (звичайне посилання); 2) параметр ?kp= — для кнопки в Telegram-боті,
  //    бо Telegram дописує свої дані після # і може затерти ключ
  const m = /(?:^|[#&])kp=([A-Za-z0-9_-]{43})/.exec(window.location.hash);
  if (m) return m[1];
  const q = new URLSearchParams(window.location.search).get("kp");
  return q && /^[A-Za-z0-9_-]{43}$/.test(q) ? q : null;
}

const fromB64url = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

/** Розпакувати: один PDF або пакет кількох. Повертає [{ name, bytes }]. */
export function unpackKp(buf) {
  if (String.fromCharCode(...buf.subarray(0, 4)) !== 'M3KP') return [{ name: '', bytes: buf }];
  const len = new DataView(buf.buffer, buf.byteOffset + 4, 4).getUint32(0, true);
  const list = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + len)));
  let pos = 8 + len;
  return list.map((it) => {
    const bytes = buf.slice(pos, pos + it.size);
    pos += it.size;
    return { name: it.name, bytes };
  });
}

/** Підпис кнопки: «КП_45_кухня» → «Кухня» (без «КП» і номера замовлення); якщо нічого не лишилось — «Варіант 1»… */
// «Договір_49» → «Договір»; єдиний КП поруч із договором → «КП»
const isContract = (name) => /^договір/i.test(name);
function label(name, i, kpCount) {
  if (isContract(name)) return 'Договір';
  const s = name.replace(/^кп[\s_.№-]*(\d+[\s_.-]*)?/i, '').replace(/_+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : kpCount === 1 ? 'КП' : `Варіант ${i + 1}`;
}

/** Чи є КП для моделі (файл існує і є ключ). Повертає функцію відкриття або null. */
export async function prepareKp(name) {
  const keyText = kpKey();
  if (!keyText || !window.crypto?.subtle) return null;
  const res = await fetchFile(`${name}.kp.bin`);
  if (!res) return null;
  const blob = new Uint8Array(await res.arrayBuffer());

  let docs = null;
  async function decrypt() {
    if (docs) return docs;
    const key = await crypto.subtle.importKey('raw', fromB64url(keyText), 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.subarray(0, 12) }, key, blob.subarray(12));
    docs = unpackKp(new Uint8Array(plain));
    return docs;
  }

  return async function openKp(title) {
    const body = document.createElement('div');
    body.className = 'kp';
    const tabs = document.createElement('div');
    tabs.className = 'kp-tabs';
    const status = document.createElement('div');
    status.className = 'hint';
    status.textContent = 'Відкриваю КП…';
    const pages = document.createElement('div');
    pages.className = 'kp-pages';
    const download = document.createElement('button');
    download.className = 'btn btn-wide';
    download.type = 'button';
    download.textContent = 'Завантажити PDF';
    body.append(tabs, status, pages, download);
    openSheet('Комерційна пропозиція', body);

    let list;
    try {
      list = await decrypt();
    } catch {
      status.textContent = 'Не вдалося відкрити КП: посилання пошкоджене або застаріле. Попросіть нове посилання.';
      download.remove();
      return;
    }

    let cur = 0;
    let run = 0; // щоб старе малювання не дописувало сторінки після перемикання
    download.addEventListener('click', () => {
      const d = list[cur];
      const url = URL.createObjectURL(new Blob([d.bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = list.length > 1 ? `${d.name} — ${title}.pdf` : `КП — ${title}.pdf`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    });

    async function show(i) {
      cur = i;
      const my = ++run;
      [...tabs.children].forEach((b, j) => b.classList.toggle('on', j === i));
      pages.textContent = '';
      status.textContent = 'Відкриваю КП…';
      // pdf.js вантажимо лише тепер, щоб не важчав основний застосунок
      try {
        const pdfjs = await import('pdfjs-dist/build/pdf.min.mjs');
        const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const doc = await pdfjs.getDocument({ data: list[i].bytes.slice() }).promise;
        if (my !== run) return;
        status.textContent = `Сторінок: ${doc.numPages}`;
        const width = Math.min(pages.clientWidth || 480, 900);
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        for (let p = 1; p <= doc.numPages; p++) {
          const page = await doc.getPage(p);
          if (my !== run) return;
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (width / base.width) * ratio });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.width = '100%';
          pages.append(canvas);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        }
      } catch (err) {
        console.error(err);
        if (my === run) status.textContent = 'Не вдалося показати сторінки. Натисніть «Завантажити PDF».';
      }
    }

    if (list.length > 1) {
      list.forEach((d, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'kp-tab';
        b.textContent = label(d.name, i, list.filter((x) => !isContract(x.name)).length);
        b.addEventListener('click', () => { if (i !== cur) show(i); });
        tabs.append(b);
      });
    } else tabs.remove();
    show(0);
  };
}
