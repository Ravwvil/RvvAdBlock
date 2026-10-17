// Код uBlock Origin (GPL-3.0-or-later) в vendor/ubo/: модули скриптлетов и заглушки для $redirect.
// Как он скачивается и сверяется — см. vendor.ts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ResourceType } from '../../src/converter/dnr-types.ts';
import type { RedirectResolver, RedirectTarget } from '../../src/converter/network.ts';
import type { ScriptletCatalog, ScriptletInfo } from '../../src/converter/scriptlet.ts';
import type { ScriptletWorld } from '../../src/shared/scriptlets.ts';
import { ROOT } from './paths.ts';
import {
  readVendorMeta,
  updateVendor,
  verifyVendor,
  type Fetcher,
  type VendorMeta,
  type VendorSource,
} from './vendor.ts';

export const UBO_DIR = join(ROOT, 'vendor', 'ubo');

/** Каталог заглушек: одинаковый в vendor/ubo и в пакете расширения. */
export const WAR_DIR = 'web_accessible_resources';

const SOURCE: VendorSource = {
  dir: UBO_DIR,
  repo: 'gorhill/uBlock',
  license: 'GPL-3.0-or-later',
  // Зависимости модулей скриптлетов, таблица заглушек, лицензия.
  files: [
    { from: 'src/js/arglist-parser.js', to: 'js/arglist-parser.js' },
    { from: 'src/js/jsonpath.js', to: 'js/jsonpath.js' },
    { from: 'src/js/urlskip.js', to: 'js/urlskip.js' },
    { from: 'src/js/redirect-resources.js', to: 'js/redirect-resources.js' },
    { from: 'LICENSE.txt', to: 'LICENSE.txt' },
  ],
  directories: [
    { from: 'src/js/resources', to: 'js/resources' },
    {
      from: 'src/web_accessible_resources',
      to: WAR_DIR,
      // Не заглушки, а часть интерфейса uBO.
      skip: new Set(['README.txt', 'click2load.html', 'dom-inspector.html', 'epicker-ui.html']),
    },
  ],
};

export const verifyUboVendor = (): VendorMeta => verifyVendor(UBO_DIR);
export const updateUboVendor = (fetchBytes: Fetcher) => updateVendor(SOURCE, fetchBytes);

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

/** Запись реестра скриптлетов uBO (builtinScriptlets в js/resources/scriptlets.js). */
interface UboScriptletDetails {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly fn: { readonly name: string; toString(): string };
  readonly dependencies?: readonly string[];
  readonly world?: string;
  readonly requiresTrust?: boolean;
}

/** ArglistParser uBO (js/arglist-parser.js): разбор аргументов через запятую с кавычками. */
interface UboArglistParser {
  mustQuote: boolean;
  nextArg(
    pattern: string,
    beg?: number,
  ): { argBeg: number; argEnd: number; separatorEnd: number; transform: boolean; failed: boolean };
  normalizeArg(s: string, char?: string): string;
}

export interface ScriptletLibrary {
  readonly catalog: ScriptletCatalog;
  /** Имя JS-функции скриптлета («set-constant.js» → «setConstant»). */
  functionName(name: string): string;
  /**
   * Код для входного модуля бандла: функции скриптлетов (каждая ровно один раз, в стабильном
   * порядке) со всеми зависимостями — текстом или импортами, которые развернёт сборщик.
   */
  source(names: Iterable<string>): string;
  /** Чей это код — для заголовка бандла: проект, версия, лицензия, каталог. */
  credit(names: Iterable<string>): string;
}

/**
 * Таблица скриптлетов uBO. Аргументы разбираются так же, как это делает статический парсер uBO
 * (static-filtering-parser.js, parseExtPatternScriptletArgs): для AdGuard кавычки обязательны.
 */
export async function loadScriptletLibrary(): Promise<ScriptletLibrary> {
  const { builtinScriptlets } = (await importVendored('js/resources/scriptlets.js')) as {
    builtinScriptlets: readonly UboScriptletDetails[];
  };
  const { ArglistParser } = (await importVendored('js/arglist-parser.js')) as {
    ArglistParser: new (separator: string, mustQuote?: boolean) => UboArglistParser;
  };
  const byName = new Map<string, UboScriptletDetails>();
  const aliases = new Map<string, string>();
  for (const details of builtinScriptlets) {
    byName.set(details.name, details);
    for (const alias of details.aliases ?? []) aliases.set(alias, details.name);
  }
  // Заглушки-скрипты с «data: 'text'» uBO тоже внедряет через +js(…) (например, +js(nofab)):
  // это самодостаточные IIFE, их код оборачивается в функцию без аргументов.
  const resources = (await importVendored('js/redirect-resources.js')) as {
    default: ReadonlyMap<string, RedirectResourceDetails & { readonly data?: string }>;
  };
  for (const [file, details] of resources.default) {
    if (!file.endsWith('.js') || details.data !== 'text' || byName.has(file)) continue;
    const path = join(UBO_DIR, WAR_DIR, file);
    if (!existsSync(path)) continue;
    const fnName = `uboResource_${file.replace(/\W/g, '_')}`;
    const body = readFileSync(path, 'utf8');
    byName.set(file, {
      name: file,
      fn: { name: fnName, toString: () => `function ${fnName}() {\n${body}\n}` },
      ...(details.requiresTrust ? { requiresTrust: true } : {}),
    });
    const list = typeof details.alias === 'string' ? [details.alias] : (details.alias ?? []);
    for (const alias of list) aliases.set(alias.endsWith('.js') ? alias : `${alias}.js`, file);
  }

  const parseArgs = (body: string, adguard: boolean): string[] | null => {
    const parser = new ArglistParser(',');
    parser.mustQuote = adguard;
    const out: string[] = [];
    for (let i = 0; ;) {
      if (i >= body.length) break;
      const d = parser.nextArg(body, i);
      if (d.failed) return null;
      const arg = body.slice(d.argBeg, d.argEnd);
      out.push(d.transform ? parser.normalizeArg(arg) : arg);
      if (d.separatorEnd <= i) return null;
      i = d.separatorEnd;
    }
    return out;
  };

  const resolve = (raw: string): ScriptletInfo | null => {
    const token = raw.endsWith('.js') ? raw : `${raw}.js`;
    const name = aliases.get(token) ?? token;
    const details = byName.get(name);
    // «*.fn» — вспомогательные функции, а не скриптлеты.
    if (!details || name.endsWith('.fn')) return null;
    const world: ScriptletWorld = details.world === 'ISOLATED' ? 'ISOLATED' : 'MAIN';
    return { name, world, requiresTrust: details.requiresTrust === true };
  };

  const functionName = (name: string): string => {
    const details = byName.get(name);
    if (!details) throw new Error(`Нет скриптлета ${name} в vendor/ubo`);
    return details.fn.name;
  };

  const source = (names: Iterable<string>): string => {
    const code = new Map<string, string>();
    const queue = [...names];
    while (queue.length > 0) {
      const name = queue.shift() ?? '';
      const details = byName.get(name);
      if (!details) throw new Error(`Нет скриптлета или зависимости ${name} в vendor/ubo`);
      if (code.has(details.fn.name)) continue;
      code.set(details.fn.name, details.fn.toString());
      queue.push(...(details.dependencies ?? []));
    }
    return [...code.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, text]) => text)
      .join('\n\n');
  };

  const { version } = readVendorMeta(UBO_DIR);
  const credit = (): string =>
    `uBlock Origin ${version} (GPL-3.0-or-later), vendor/ubo/js/resources`;
  return { catalog: { parseArgs, resolve }, functionName, source, credit };
}

/**
 * Имена заглушек AdGuard, которых нет среди псевдонимов uBO, → файл uBO. Источник — таблица
 * совместимости AdGuard (github.com/AdguardTeam/Scriptlets, wiki/compatibility-table.md, раздел
 * «Redirects»), сверено 02.10.2026. Заглушек AdGuard без аналога в uBO (metrika-yandex-tag,
 * gemius, ati-smarttag и др.) здесь нет: фильтры с ними по-прежнему пропускаются.
 */
export const ADGUARD_REDIRECT_NAMES: Readonly<Record<string, string>> = {
  'amazon-apstag': 'amazon_apstag.js',
  fingerprintjs2: 'fingerprint2.js',
  fingerprintjs3: 'fingerprint3.js',
  'google-analytics': 'google-analytics_analytics.js',
  'google-analytics-ga': 'google-analytics_ga.js',
  noeval: 'noeval-silent.js',
  noopcss: 'noop.css',
  'prebid-ads': 'prebid-ads.js',
  'prevent-bab2': 'nobab2.js',
  'prevent-fab-3.2.0': 'nofab.js',
  'prevent-popads-net': 'popads.js',
  'scorecardresearch-beacon': 'scorecardresearch_beacon.js',
  'set-popads-dummy': 'popads-dummy.js',
};

/** Таблица заглушек uBO: имя и псевдонимы (uBO, AdGuard, ABP) → файл в пакете. */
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
  // Псевдонимы самого uBO важнее: имя из таблицы AdGuard добавляется, только если оно свободно.
  for (const [name, file] of Object.entries(ADGUARD_REDIRECT_NAMES)) {
    const target = targets.get(file);
    if (target && !targets.has(name)) targets.set(name, target);
  }
  return { resolve: (name) => targets.get(name) ?? null, files: files.sort() };
}
