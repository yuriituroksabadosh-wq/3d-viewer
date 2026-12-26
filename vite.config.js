import { defineConfig } from 'vite';
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';

// Папка data/ не є "public" для Vite, тому після збірки копіюємо її в dist/data
function copyData() {
  return {
    name: 'copy-data',
    apply: 'build',
    closeBundle() {
      cpSync('data', 'dist/data', { recursive: true });
    },
  };
}

export default defineConfig({
  // Відносні шляхи: працює і в корені домену, і в підпапці (GitHub Pages тощо)
  base: './',
  plugins: [copyData()],
  // Дві сторінки: 3D-перегляд і конструктор кухні
  build: { rollupOptions: { input: { home: resolve(import.meta.dirname, 'home.html'), main: resolve(import.meta.dirname, 'index.html'), kitchen: resolve(import.meta.dirname, 'kitchen.html'), wardrobe: resolve(import.meta.dirname, 'wardrobe.html'), cabinet: resolve(import.meta.dirname, 'cabinet.html') } } },
});