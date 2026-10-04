// Список публичных суффиксов (publicsuffix.org) в vendor/psl/: файл как есть и meta.json с sha256.
// Сборка сверяет sha256 и превращает список в psl.json (формат — src/shared/psl.ts). Обновляет его
// только `npm run filters:update`: расширение ничего не скачивает в рантайме.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toAsciiHostname } from '../../src/shared/domain.ts';
import { parseSuffixList, type SuffixListFile } from '../../src/shared/psl.ts';
import { ROOT } from './paths.ts';

export const PSL_URL = 'https://publicsuffix.org/list/public_suffix_list.dat';
export const PSL_DIR = join(ROOT, 'vendor', 'psl');
export const PSL_FILE = 'public_suffix_list.dat';
const META_FILE = 'meta.json';
/** Список для сборки e2e: только локальные суффиксы *.localhost. */
const E2E_PSL = join(ROOT, 'tests', 'e2e', 'fixtures', 'psl', PSL_FILE);

export interface PslMeta {
  readonly source: string;
  readonly license: 'MPL-2.0';
  /** «// VERSION:» из заголовка файла. */
  readonly version: string | null;
  /** «// COMMIT:» из заголовка файла. */
  readonly commit: string | null;
  readonly downloadedAt: string;
  readonly sha256: string;
  readonly bytes: number;
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export function readPslMeta(): PslMeta {
  const path = join(PSL_DIR, META_FILE);
  if (!existsSync(path)) {
    throw new Error('Нет vendor/psl/meta.json: выполните npm run filters:update -- --only=psl');
  }
  return JSON.parse(readFileSync(path, 'utf8')) as PslMeta;
}

/** Текст списка для сборки; у продакшен-сборки сверяется sha256 из meta.json. */
function readSource(profile: 'prod' | 'e2e'): { text: string; version: string | null } {
  if (profile === 'e2e') return { text: readFileSync(E2E_PSL, 'utf8'), version: 'e2e' };
  const meta = readPslMeta();
  const bytes = readFileSync(join(PSL_DIR, PSL_FILE));
  if (sha256(bytes) !== meta.sha256) {
    throw new Error(
      'vendor/psl/public_suffix_list.dat не совпадает с meta.json. Список не правится вручную — ' +
        'обновите его через npm run filters:update -- --only=psl.',
    );
  }
  return { text: bytes.toString('utf8'), version: meta.version };
}

export interface BuiltSuffixList {
  readonly file: SuffixListFile;
  readonly version: string | null;
}

/** Список для пакета: правила из нескольких меток, шаблоны и исключения, в punycode. */
export function buildSuffixList(profile: 'prod' | 'e2e'): BuiltSuffixList {
  const { text, version } = readSource(profile);
  const file = parseSuffixList(text, (domain) =>
    toAsciiHostname(domain, { allowSingleLabel: true }),
  );
  // Обрезанный или не тот файл: в настоящем списке тысячи правил из нескольких меток.
  if (profile === 'prod' && (file.rules.length < 5000 || file.wildcards.length === 0)) {
    throw new Error('vendor/psl/public_suffix_list.dat не похож на список публичных суффиксов');
  }
  return { file, version };
}

const headerField = (text: string, name: string): string | null =>
  new RegExp(`^// ${name}:\\s*(\\S.*)$`, 'm').exec(text)?.[1]?.trim() ?? null;

/** Скачивает свежий список в vendor/psl/ и записывает meta.json. */
export async function updatePslVendor(
  fetch: (url: string) => Promise<Buffer>,
): Promise<{ meta: PslMeta; previous: string | null }> {
  const previous = existsSync(join(PSL_DIR, META_FILE)) ? readPslMeta().version : null;
  const bytes = await fetch(PSL_URL);
  const text = bytes.toString('utf8');
  if (
    !text.includes('===BEGIN ICANN DOMAINS===') ||
    !text.includes('===BEGIN PRIVATE DOMAINS===')
  ) {
    throw new Error(`${PSL_URL}: ответ не похож на список публичных суффиксов`);
  }
  const meta: PslMeta = {
    source: PSL_URL,
    license: 'MPL-2.0',
    version: headerField(text, 'VERSION'),
    commit: headerField(text, 'COMMIT'),
    downloadedAt: new Date().toISOString(),
    sha256: sha256(bytes),
    bytes: bytes.length,
  };
  mkdirSync(PSL_DIR, { recursive: true });
  writeFileSync(join(PSL_DIR, PSL_FILE), bytes);
  writeFileSync(join(PSL_DIR, META_FILE), JSON.stringify(meta, null, 2) + '\n');
  return { meta, previous };
}
