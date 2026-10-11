// Чужой код в vendor/<имя>/: файлы релиза с GitHub как есть и meta.json с sha256 каждого файла.
// Скачивает их только `npm run filters:update`; сборка сверяет суммы и в сеть не ходит. Файлы не
// правятся: обновление — это новый релиз целиком.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { ROOT } from './paths.ts';

const META_FILE = 'meta.json';

export interface VendorMeta {
  /** Тег релиза, например «1.75.0». */
  readonly version: string;
  readonly publishedAt: string;
  readonly downloadedAt: string;
  readonly source: string;
  /** SPDX-выражение лицензии. */
  readonly license: string;
  /** sha256 каждого файла; путь относительно каталога, через «/». */
  readonly files: Readonly<Record<string, string>>;
}

export type Fetcher = (url: string) => Promise<Buffer>;

/** Что скачать: путь в репозитории → путь в каталоге vendor. */
export interface VendorFile {
  readonly from: string;
  readonly to: string;
}

export interface VendorSource {
  /** Каталог в репозитории проекта, например vendor/ubo. */
  readonly dir: string;
  /** «владелец/репозиторий» на GitHub. */
  readonly repo: string;
  readonly license: string;
  /** Отдельные файлы. */
  readonly files: readonly VendorFile[];
  /** Каталоги, которые берутся целиком (без вложенных); skip — имена файлов, которые не нужны. */
  readonly directories: readonly (VendorFile & { readonly skip?: ReadonlySet<string> })[];
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** «vendor/ubo» — для сообщений. */
const label = (dir: string): string => relative(ROOT, dir).split(sep).join('/');

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

export function readVendorMeta(dir: string): VendorMeta {
  const path = join(dir, META_FILE);
  if (!existsSync(path)) {
    throw new Error(`Нет ${label(dir)}/${META_FILE}: выполните npm run filters:update`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as VendorMeta;
}

/**
 * Проверяет, что в каталоге ровно те файлы, что записаны в meta.json, с теми же sha256: ручная
 * правка или лишний файл роняют сборку.
 */
export function verifyVendor(dir: string): VendorMeta {
  const meta = readVendorMeta(dir);
  const problems: string[] = [];
  const present = new Set(listFiles(dir).map((path) => relative(dir, path).split(sep).join('/')));
  present.delete(META_FILE);
  for (const [file, hash] of Object.entries(meta.files)) {
    if (!present.delete(file)) {
      problems.push(`нет файла ${file}`);
      continue;
    }
    if (sha256(readFileSync(join(dir, file))) !== hash) problems.push(`изменён ${file}`);
  }
  for (const file of present) problems.push(`лишний файл ${file}`);
  if (problems.length > 0) {
    throw new Error(
      `${label(dir)} не совпадает с meta.json (${problems.join('; ')}). ` +
        'Чужой код не правится вручную — обновите его через npm run filters:update.',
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
 * Скачивает последний релиз в каталог. Сначала всё загружается в память и только потом
 * записывается, чтобы сбой сети не оставил каталог наполовину обновлённым.
 */
export async function updateVendor(
  source: VendorSource,
  fetchBytes: Fetcher,
): Promise<{ meta: VendorMeta; previous: string | null }> {
  const { dir, repo } = source;
  const json = async <T>(url: string): Promise<T> =>
    JSON.parse((await fetchBytes(url)).toString('utf8')) as T;
  const release = await json<GitHubRelease>(`https://api.github.com/repos/${repo}/releases/latest`);
  const tag = release.tag_name;
  if (!/^[\w.-]+$/.test(tag)) throw new Error(`Странный тег релиза ${repo}: ${tag}`);
  const previous = existsSync(join(dir, META_FILE)) ? readVendorMeta(dir).version : null;
  if (previous === tag) {
    try {
      return { meta: verifyVendor(dir), previous };
    } catch {
      // Файлы повреждены — скачиваем ту же версию заново.
    }
  }

  const wanted: VendorFile[] = [...source.files];
  for (const directory of source.directories) {
    const entries = await json<GitHubEntry[]>(
      `https://api.github.com/repos/${repo}/contents/${directory.from}?ref=${tag}`,
    );
    for (const entry of entries) {
      if (entry.type !== 'file' || directory.skip?.has(entry.name)) continue;
      wanted.push({ from: entry.path, to: `${directory.to}/${entry.name}` });
    }
  }
  const downloaded = new Map<string, Buffer>();
  for (const file of wanted) {
    downloaded.set(
      file.to,
      await fetchBytes(`https://raw.githubusercontent.com/${repo}/${tag}/${file.from}`),
    );
  }

  rmSync(dir, { recursive: true, force: true });
  const files: Record<string, string> = {};
  for (const [path, bytes] of [...downloaded].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    files[path] = sha256(bytes);
  }
  const meta: VendorMeta = {
    version: tag,
    publishedAt: release.published_at,
    downloadedAt: new Date().toISOString(),
    source: `https://github.com/${repo}/tree/${tag}`,
    license: source.license,
    files,
  };
  writeFileSync(join(dir, META_FILE), JSON.stringify(meta, null, 2) + '\n');
  return { meta, previous };
}
