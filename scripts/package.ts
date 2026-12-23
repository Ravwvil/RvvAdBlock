// Упаковка dist/ в zip для Chrome Web Store: artifacts/rvvadblock-<версия>.zip.
// manifest.json лежит в корне архива. Даты файлов фиксированы — архив воспроизводим.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { zipSync, type Zippable } from 'fflate';
import { listFiles, ROOT } from './lib/paths.ts';

const DIST = join(ROOT, 'dist');
const OUT_DIR = join(ROOT, 'artifacts');
// ZIP хранит локальное время без часового пояса. fflate берёт локальные поля Date.
const FIXED_MTIME = new Date(2026, 0, 1);

if (!existsSync(join(DIST, 'manifest.json'))) {
  throw new Error('Нет dist/manifest.json — сначала выполните `npm run build`.');
}
const manifest = JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8')) as {
  version: string;
};

const files: Zippable = {};
let totalBytes = 0;
for (const file of listFiles(DIST).sort()) {
  const name = relative(DIST, file).split(sep).join('/');
  // _metadata/ пишет сам Chrome, когда загружает dist/ как распакованное расширение (индексы
  // правил DNR, хеши файлов): в пакет это не входит, имена на «_» зарезервированы за браузером.
  if (name.startsWith('_metadata/')) continue;
  const data = readFileSync(file);
  totalBytes += data.byteLength;
  // PNG уже сжаты — хранить без повторного сжатия.
  files[name] = [data, { level: name.endsWith('.png') ? 0 : 9, mtime: FIXED_MTIME }];
}

mkdirSync(OUT_DIR, { recursive: true });
const zipPath = join(OUT_DIR, `rvvadblock-${manifest.version}.zip`);
const zip = zipSync(files);
writeFileSync(zipPath, zip);

const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(2);
console.log(
  `Пакет: ${relative(ROOT, zipPath)} — ${Object.keys(files).length} файлов, ` +
    `${mb(totalBytes)} МБ → ${mb(zip.length)} МБ`,
);
