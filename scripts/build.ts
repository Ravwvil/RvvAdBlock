// Сборка расширения в dist/ (или dist-e2e/ для профиля e2e).
//   node scripts/build.ts [--profile=prod|e2e] [--test-output]
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { runConversion } from './lib/convert-lists.ts';
import { buildDirectory } from './lib/build-directory.ts';
import {
  buildManifest,
  referencedFiles,
  type Manifest,
  type RulesetResource,
} from './lib/manifest.ts';
import { ESBUILD_TARGET, isMacMetadata, listFiles, ROOT, SRC_DIR } from './lib/paths.ts';
import { YOUTUBE_SCRIPT_FILE } from '../src/shared/youtube.ts';
import { COSMETIC_META_PATH, shardPath, type CosmeticMeta } from '../src/shared/cosmetic-format.ts';
import type { FilterListId } from '../src/shared/filter-lists.ts';
import { SCRIPTLETS_META_PATH, type ScriptletsMeta } from '../src/shared/scriptlets.ts';

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'prod' },
    'test-output': { type: 'boolean', default: false },
  },
});
const profile = values.profile;
if (profile !== 'prod' && profile !== 'e2e') {
  throw new Error(`Неизвестный профиль сборки: ${profile}`);
}
// Playwright не должен удалять сборку, подключённую в пользовательском Chrome.
const destination = join(
  ROOT,
  profile === 'e2e' ? 'dist-e2e' : values['test-output'] ? 'build/e2e-prod' : 'dist',
);

/** Точки входа TypeScript → файлы в dist. */
const ENTRIES: readonly { src: string; out: string; format: 'esm' | 'iife' }[] = [
  { src: 'background/index.ts', out: 'background.js', format: 'esm' },
  { src: 'content/content.ts', out: 'content.js', format: 'iife' },
  // Имя файла совпадает с YOUTUBE_SCRIPT_FILE (src/shared/youtube.ts).
  { src: 'youtube/main.ts', out: 'youtube.js', format: 'iife' },
  { src: 'popup/popup.ts', out: 'popup/popup.js', format: 'esm' },
  { src: 'options/options.ts', out: 'options/options.js', format: 'esm' },
];

/**
 * Константы, известные на этапе сборки. Профиль e2e добавляет хост локальной тестовой страницы
 * к доменам YouTube (RVV_E2E_YOUTUBE_DOMAINS в src/shared/youtube.ts), чтобы проверять скрипт без
 * реального сайта.
 */
const DEFINE: Record<string, string> = {
  RVV_E2E_YOUTUBE_DOMAINS: profile === 'e2e' ? JSON.stringify(['youtube.localhost']) : 'undefined',
};

/** Расширения статических файлов из src/, которые копируются как есть. */
const STATIC_EXT = new Set(['.html', '.css', '.png']);

async function bundle(outDir: string): Promise<void> {
  // При ошибке одного файла остальные должны закончить запись до очистки временной папки.
  const results = await Promise.allSettled(
    ENTRIES.map((entry) =>
      build({
        entryPoints: [join(SRC_DIR, entry.src)],
        outfile: join(outDir, entry.out),
        bundle: true,
        format: entry.format,
        platform: 'browser',
        target: ESBUILD_TARGET,
        charset: 'utf8',
        define: DEFINE,
        // Без минификации: код в Chrome Web Store должен быть читаемым для проверки.
        minify: false,
        sourcemap: false,
        logLevel: 'warning',
      }),
    ),
  );
  const errors = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  );
  if (errors.length) throw new AggregateError(errors, 'Не удалось собрать скрипты расширения');
}

function copyStatic(outDir: string): void {
  for (const file of listFiles(SRC_DIR)) {
    if (!STATIC_EXT.has(extname(file))) continue;
    const target = join(outDir, relative(SRC_DIR, file));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(file, target);
  }
  for (const dir of ['_locales', 'licenses']) {
    cpSync(join(ROOT, dir), join(outDir, dir), {
      recursive: true,
      filter: (path) => !isMacMetadata(basename(path)),
    });
  }
  cpSync(join(ROOT, 'LICENSE'), join(outDir, 'licenses', 'GPL-3.0.txt'));
}

function writeManifest(
  outDir: string,
  rulesets: readonly RulesetResource[],
  redirectFiles: readonly string[],
): Manifest {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const template = JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8')) as Manifest;
  const manifest = buildManifest(template, { version: pkg.version, rulesets, redirectFiles });
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

/**
 * Файлы, на которые ссылается код расширения, а не манифест: service worker читает их по путям из
 * cosmetic/meta.json и scriptlets/meta.json, и рассинхрон имени дал бы ошибку в рантайме.
 */
function dataFiles(outDir: string): string[] {
  const cosmetic = JSON.parse(
    readFileSync(join(outDir, COSMETIC_META_PATH), 'utf8'),
  ) as CosmeticMeta;
  const scriptlets = JSON.parse(
    readFileSync(join(outDir, SCRIPTLETS_META_PATH), 'utf8'),
  ) as ScriptletsMeta;
  const files = new Set<string>([COSMETIC_META_PATH, SCRIPTLETS_META_PATH]);
  for (const [list, meta] of Object.entries(cosmetic.lists)) {
    if (meta.genericFile) files.add(meta.genericFile);
    if (meta.genericWithout?.file) files.add(meta.genericWithout.file);
    for (let i = 0; i < cosmetic.shardCount; i++) files.add(shardPath(list as FilterListId, i));
  }
  for (const bundle of [...scriptlets.bundles, ...scriptlets.dynamic]) files.add(bundle.file);
  return [...files];
}

function verify(outDir: string, manifest: Manifest): void {
  // Скрипт YouTube регистрируется из кода, а не манифестом, поэтому проверяем его отдельно.
  const files = [...referencedFiles(manifest), YOUTUBE_SCRIPT_FILE, ...dataFiles(outDir)];
  const missing = files.filter((f) => !existsSync(join(outDir, f)));
  if (missing.length > 0) {
    throw new Error(`В сборке нет файлов, на которые ссылается манифест: ${missing.join(', ')}`);
  }
}

const started = performance.now();
await buildDirectory(destination, join(ROOT, 'build'), async (outDir) => {
  const { rulesets, redirectFiles } = await runConversion({ profile, outDir });
  await bundle(outDir);
  copyStatic(outDir);
  verify(outDir, writeManifest(outDir, rulesets, redirectFiles));
});
console.log(
  `Сборка (${profile}) готова: ${relative(ROOT, destination)}/ за ${Math.round(performance.now() - started)} мс`,
);
