// Код AdGuard Scriptlets (GPL-3.0) в vendor/adguard/: исходники скриптлетов и их вспомогательных
// функций. Нужен только для скриптлетов, которых нет в uBlock Origin (решение владельца от
// 11.10.2026): всё, что uBO умеет сам, по-прежнему выполняет код uBO. Как код скачивается и
// сверяется — см. vendor.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScriptletInfo } from '../../src/converter/scriptlet.ts';
import { ROOT } from './paths.ts';
import type { ScriptletLibrary } from './ubo-vendor.ts';
import {
  readVendorMeta,
  updateVendor,
  verifyVendor,
  type Fetcher,
  type VendorMeta,
  type VendorSource,
} from './vendor.ts';

export const ADGUARD_DIR = join(ROOT, 'vendor', 'adguard');
const SCRIPTLETS_DIR = 'src/scriptlets';

const SOURCE: VendorSource = {
  dir: ADGUARD_DIR,
  repo: 'AdguardTeam/Scriptlets',
  license: 'GPL-3.0',
  files: [{ from: 'LICENSE', to: 'LICENSE' }],
  directories: [
    { from: SCRIPTLETS_DIR, to: SCRIPTLETS_DIR },
    { from: 'src/helpers', to: 'src/helpers' },
  ],
};

export const verifyAdguardVendor = (): VendorMeta => verifyVendor(ADGUARD_DIR);
export const updateAdguardVendor = (fetchBytes: Fetcher) => updateVendor(SOURCE, fetchBytes);

export interface AdguardScriptlet {
  /** Основное имя: «prevent-element-src-loading». */
  readonly name: string;
  /** Экспортируемая функция модуля: «preventElementSrcLoading». */
  readonly exportName: string;
  /** Путь модуля для сборщика (абсолютный, через «/»). */
  readonly module: string;
}

/** Код, выполняющий строки (eval, new Function): такие скриптлеты в расширение не попадают. */
const DYNAMIC_CODE_RE = /\beval\s*\(|\bnew\s+Function\b|(?<![.\w$])Function\s*\(/;
const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Служебные модули каталога скриптлетов: списки и типы, а не скриптлеты. */
const NOT_SCRIPTLETS = new Set([
  'index.ts',
  'scriptlets.ts',
  'scriptlets-list.ts',
  'scriptlets-names-list.ts',
]);

/**
 * Скриптлеты AdGuard по именам и псевдонимам. Каждый модуль экспортирует функцию и массив имён
 * («export const preventElementSrcLoadingNames = ['prevent-element-src-loading', …]»): отсюда они
 * и читаются, без выполнения чужого кода при сборке. Скриптлеты-обёртки над заглушками
 * (src/redirects, в vendor их нет) и скриптлеты, выполняющие строки как код, не берутся.
 */
export function loadAdguardScriptlets(): ReadonlyMap<string, AdguardScriptlet> {
  const dir = join(ADGUARD_DIR, SCRIPTLETS_DIR);
  const byName = new Map<string, AdguardScriptlet>();
  for (const file of readdirSync(dir).sort()) {
    if (NOT_SCRIPTLETS.has(file)) continue;
    const text = readFileSync(join(dir, file), 'utf8');
    const names = /export const (\w+)Names\s*=\s*\[([\s\S]*?)\];/.exec(text);
    const exportName = names?.[1];
    if (!exportName || !new RegExp(`export function ${exportName}\\(`).test(text)) continue;
    if (DYNAMIC_CODE_RE.test(withoutComments(text))) continue;
    const list = [...(names[2] ?? '').matchAll(/'([^']+)'|"([^"]+)"/g)].map(
      (m) => m[1] ?? m[2] ?? '',
    );
    const [name] = list;
    if (!name) continue;
    const scriptlet = { name, exportName, module: join(dir, file).replaceAll('\\', '/') };
    for (const alias of list) if (!byName.has(alias)) byName.set(alias, scriptlet);
  }
  return byName;
}

/**
 * Библиотека скриптлетов uBO, дополненная скриптлетами AdGuard: имя сначала ищется в uBO и только
 * потом — в AdGuard. Каноническое имя скриптлета AdGuard — его основное имя без «.js» (у uBO имена
 * с «.js»), поэтому имена двух библиотек не пересекаются.
 *
 * Функция AdGuard получает первым аргументом описание вызова (source); в бандле её оборачивает
 * функция с обычной для бандла сигнатурой — только аргументы из списка. Модуль скриптлета
 * подключается импортом: зависимости разворачивает сборщик бандла.
 */
export function withAdguardScriptlets(ubo: ScriptletLibrary): ScriptletLibrary {
  const { version } = readVendorMeta(ADGUARD_DIR);
  const byAlias = loadAdguardScriptlets();
  const byName = new Map([...byAlias.values()].map((scriptlet) => [scriptlet.name, scriptlet]));
  const wrapper = (scriptlet: AdguardScriptlet): string => `adguard_${scriptlet.exportName}`;

  const resolve = (raw: string): ScriptletInfo | null => {
    const known = ubo.catalog.resolve(raw);
    if (known) return known;
    const scriptlet = byAlias.get(raw) ?? byAlias.get(raw.replace(/\.js$/, ''));
    if (!scriptlet) return null;
    // Скриптлеты AdGuard работают в мире страницы; trusted-* — только из доверенных списков.
    return {
      name: scriptlet.name,
      world: 'MAIN',
      requiresTrust: scriptlet.name.startsWith('trusted-'),
    };
  };

  const split = (names: Iterable<string>): { own: AdguardScriptlet[]; rest: string[] } => {
    const own: AdguardScriptlet[] = [];
    const rest: string[] = [];
    for (const name of names) {
      const scriptlet = byName.get(name);
      if (scriptlet) own.push(scriptlet);
      else rest.push(name);
    }
    return { own: own.sort((a, b) => (a.name < b.name ? -1 : 1)), rest };
  };

  return {
    catalog: { ...ubo.catalog, resolve },
    functionName: (name) => {
      const scriptlet = byName.get(name);
      return scriptlet ? wrapper(scriptlet) : ubo.functionName(name);
    },
    source: (names) => {
      const { own, rest } = split(names);
      const code = own.map((scriptlet) => {
        const impl = `${wrapper(scriptlet)}_impl`;
        // Описание вызова (Source в AdGuard Scriptlets): имя, аргументы, от чьего имени запуск.
        const source = `{ name: ${JSON.stringify(scriptlet.name)}, args, engine: 'extension', version: ${JSON.stringify(version)}, verbose: false }`;
        return [
          `import { ${scriptlet.exportName} as ${impl} } from ${JSON.stringify(scriptlet.module)};`,
          `function ${wrapper(scriptlet)}(...args) {`,
          `  return ${impl}(${source}, ...args);`,
          '}',
        ].join('\n');
      });
      return [...(rest.length > 0 ? [ubo.source(rest)] : []), ...code].join('\n\n');
    },
    credit: (names) => {
      const { own, rest } = split(names);
      return [
        ...(rest.length > 0 ? [ubo.credit(rest)] : []),
        ...(own.length > 0 ? [`AdGuard Scriptlets ${version} (GPL-3.0), vendor/adguard/src`] : []),
      ].join('; ');
    },
  };
}
