// Код uBlock Origin (GPL-3.0-or-later) в vendor/ubo/: модули скриптлетов и заглушки для $redirect.
// Скачивает его только `npm run filters:update` — последний релиз uBO с GitHub; sha256 каждого
// файла записывается в vendor/ubo/meta.json. Сборка сверяет суммы и в сеть не ходит.
// Файлы берутся как есть и не правятся: обновление — это новая версия uBO целиком.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ResourceType } from '../../src/converter/dnr-types.ts';
import type { RedirectResolver, RedirectTarget } from '../../src/converter/network.ts';
import { ROOT } from './paths.ts';

export const UBO_DIR = join(ROOT, 'vendor', 'ubo');
const META_FILE = 'meta.json';
const REPO = 'gorhill/uBlock';

/** Каталог заглушек: одинаковый в vendor/ubo и в пакете расширения. */
export const WAR_DIR = 'web_accessible_resources';

/** Каталоги репозитория uBO, которые берутся целиком. */
const DIRECTORIES = [
  { from: 'src/js/resources', to: 'js/resources' },
  { from: 'src/web_accessible_resources', to: WAR_DIR },
] as const;

/** Отдельные файлы: зависимости модулей скриптлетов, таблица заглушек, лицензия. */
const FILES = [
  { from: 'src/js/arglist-parser.js', to: 'js/arglist-parser.js' },
  { from: 'src/js/jsonpath.js', to: 'js/jsonpath.js' },
  { from: 'src/js/urlskip.js', to: 'js/urlskip.js' },
  { from: 'src/js/redirect-resources.js', to: 'js/redirect-resources.js' },
  { from: 'LICENSE.txt', to: 'LICENSE.txt' },
] as const;

/** Файлы web_accessible_resources uBO, которые не заглушки, а часть его интерфейса. */
const NOT_REDIRECT_RESOURCES = new Set([
  'README.txt',
  'click2load.html',
  'dom-inspector.html',
  'epicker-ui.html',
]);

export interface UboVendorMeta {
  /** Тег релиза uBO, например «1.75.0». */
  readonly version: string;
  readonly publishedAt: string;
  readonly downloadedAt: string;
  readonly source: string;
  readonly license: 'GPL-3.0-or-later';
  /** sha256 каждого файла; путь относительно vendor/ubo/, через «/». */
  readonly files: Readonly<Record<string, string>>;
}

export type Fetcher = (url: string) => Promise<Buffer>;

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

const relativePath = (path: string): string => relative(UBO_DIR, path).split(sep).join('/');

export function readUboMeta(): UboVendorMeta {
  const path = join(UBO_DIR, META_FILE);
  if (!existsSync(path)) {
    throw new Error('Нет vendor/ubo/meta.json: выполните npm run filters:update');
  }
  return JSON.parse(readFileSync(path, 'utf8')) as UboVendorMeta;
}

/**
 * Проверяет, что vendor/ubo содержит ровно те файлы, что записаны в meta.json, с теми же sha256:
 * ручная правка или лишний файл роняют сборку.
 */
export function verifyUboVendor(): UboVendorMeta {
  const meta = readUboMeta();
  const problems: string[] = [];
  const present = new Set(listFiles(UBO_DIR).map(relativePath));
  present.delete(META_FILE);
  for (const [file, hash] of Object.entries(meta.files)) {
    if (!present.delete(file)) {
      problems.push(`нет файла ${file}`);
      continue;
    }
    if (sha256(readFileSync(join(UBO_DIR, file))) !== hash) problems.push(`изменён ${file}`);
  }
  for (const file of present) problems.push(`лишний файл ${file}`);
  if (problems.length > 0) {
    throw new Error(
      `vendor/ubo не совпадает с meta.json (${problems.join('; ')}). ` +
        'Код uBO не правится вручную — обновите его через npm run filters:update.',
    );
  }
  return meta;
}

interface GitHubRelease {
  readonly tag_name: string;
  readonly published_at: string;
}

interface GitHubEntry {
  readonly name: string;
  readonly type: string;
  readonly path: string;
}

/**
 * Скачивает последний релиз uBO в vendor/ubo. Сначала всё загружается в память и только потом
 * записывается, чтобы сбой сети не оставил vendor/ubo наполовину обновлённым.
 */
export async function updateUboVendor(
  fetchBytes: Fetcher,
): Promise<{ meta: UboVendorMeta; previous: string | null }> {
  const json = async <T>(url: string): Promise<T> =>
    JSON.parse((await fetchBytes(url)).toString('utf8')) as T;
  const release = await json<GitHubRelease>(`https://api.github.com/repos/${REPO}/releases/latest`);
  const tag = release.tag_name;
  if (!/^[\w.-]+$/.test(tag)) throw new Error(`Странный тег релиза uBO: ${tag}`);
  const previous = existsSync(join(UBO_DIR, META_FILE)) ? readUboMeta().version : null;
  if (previous === tag) {
    try {
      return { meta: verifyUboVendor(), previous };
    } catch {
      // Файлы повреждены — скачиваем ту же версию заново.
    }
  }
  const raw = (path: string): string => `https://raw.githubusercontent.com/${REPO}/${tag}/${path}`;

  const wanted: { from: string; to: string }[] = [...FILES];
  for (const dir of DIRECTORIES) {
    const entries = await json<GitHubEntry[]>(
      `https://api.github.com/repos/${REPO}/contents/${dir.from}?ref=${tag}`,
    );
    for (const entry of entries) {
      if (entry.type !== 'file') continue;
      if (dir.to === WAR_DIR && NOT_REDIRECT_RESOURCES.has(entry.name)) continue;
      wanted.push({ from: entry.path, to: `${dir.to}/${entry.name}` });
    }
  }

  const downloaded = new Map<string, Buffer>();
  for (const file of wanted) downloaded.set(file.to, await fetchBytes(raw(file.from)));

  rmSync(UBO_DIR, { recursive: true, force: true });
  const files: Record<string, string> = {};
  for (const [path, bytes] of [...downloaded].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const target = join(UBO_DIR, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    files[path] = sha256(bytes);
  }
  const meta: UboVendorMeta = {
    version: tag,
    publishedAt: release.published_at,
    downloadedAt: new Date().toISOString(),
    source: `https://github.com/${REPO}/tree/${tag}`,
    license: 'GPL-3.0-or-later',
    files,
  };
  writeFileSync(join(UBO_DIR, META_FILE), JSON.stringify(meta, null, 2) + '\n');
  return { meta, previous };
}

/** Модуль из vendor/ubo (ES module uBO как есть). */
async function importVendored(path: string): Promise<unknown> {
  return import(pathToFileURL(join(UBO_DIR, path)).href);
}

interface RedirectResourceDetails {
  readonly alias?: string | readonly string[];
  readonly params?: readonly string[];
  readonly requiresTrust?: boolean;
}

/** Запросы, которым подходит заглушка любого вида: списки uBO подменяют ими и xhr, и object. */
const ANY_CONTENT_TYPES: readonly ResourceType[] = ['xmlhttprequest', 'other', 'object'];

/** Какие запросы можно подменить заглушкой — по типу её содержимого, как в uBO. */
function typesForResource(file: string): ResourceType[] {
  const ext = /\.([^.]+)$/.exec(file)?.[1] ?? '';
  const own: ResourceType[] = (() => {
    switch (ext) {
      case 'js':
        return ['script'];
      case 'css':
        return ['stylesheet'];
      case 'html':
        return ['sub_frame'];
      case 'gif':
      case 'png':
        return ['image'];
      case 'mp3':
      case 'mp4':
        return ['media'];
      case 'txt':
        return ['script'];
      case 'json':
      case 'xml':
        return [];
      default:
        // «empty» — пустой ответ, подходит любому подзапросу.
        return ['script', 'stylesheet', 'sub_frame', 'image', 'media'];
    }
  })();
  return [...new Set([...own, ...ANY_CONTENT_TYPES])].sort();
}

export interface RedirectCatalog {
  readonly resolve: RedirectResolver;
  /** Файлы заглушек (относительно vendor/ubo/web_accessible_resources). */
  readonly files: readonly string[];
}

/** Таблица заглушек uBO: имя и псевдонимы → файл в пакете. */
export async function loadRedirectCatalog(): Promise<RedirectCatalog> {
  const module = (await importVendored('js/redirect-resources.js')) as {
    default: ReadonlyMap<string, RedirectResourceDetails>;
  };
  const targets = new Map<string, RedirectTarget>();
  const files: string[] = [];
  for (const [file, details] of module.default) {
    // Заглушки с параметрами (click2load.html) и «доверенные» не подходят для DNR.
    if (details.params || details.requiresTrust) continue;
    if (!existsSync(join(UBO_DIR, WAR_DIR, file))) continue;
    const target: RedirectTarget = { path: `/${WAR_DIR}/${file}`, types: typesForResource(file) };
    files.push(file);
    const aliases =
      typeof details.alias === 'string' ? [details.alias] : [...(details.alias ?? [])];
    for (const name of [file, ...aliases]) targets.set(name, target);
  }
  return { resolve: (name) => targets.get(name) ?? null, files: files.sort() };
}
