// Разбор скриптлетов из списков: uBO «домены##+js(имя, аргументы…)» и «домены#@#+js(…)»,
// AdGuard «домены#%#//scriptlet('имя', 'аргумент'…)» и «#@%#//scriptlet(…)».
//
// Код скриптлетов — uBlock Origin как есть (vendor/ubo), аргументы из списков — только данные.
// Аргументы разбирает парсер uBO, имена сверяются с его таблицей скриптлетов: и то и другое
// передаётся снаружи (ScriptletCatalog), потому что конвертер не зависит от vendor/.
import { isPatternKey } from '../shared/scriptlet-keys.ts';
import type { ScriptletWorld } from '../shared/scriptlets.ts';
import { domainKey, parseFilterScope } from './filter-domains.ts';
import { skip, type Skip } from './reasons.ts';

export type { ScriptletWorld };

export interface ScriptletInfo {
  /** Каноническое имя uBO: «set-constant.js». */
  readonly name: string;
  readonly world: ScriptletWorld;
  /** «Доверенный» скриптлет (trusted-*): только из списков uBO и AdGuard. */
  readonly requiresTrust: boolean;
}

export interface ScriptletCatalog {
  /** Разбирает содержимое скобок как uBO; null — синтаксическая ошибка. */
  parseArgs(body: string, adguard: boolean): string[] | null;
  /** Имя или псевдоним (с «.js» или без) → скриптлет; null — такого нет. */
  resolve(name: string): ScriptletInfo | null;
}

export interface ScriptletFilter {
  readonly exception: boolean;
  /**
   * Где действует: хосты (punycode), entity «site.*», выражения «/…/» для хоста, «host>>» (и во
   * фреймах этой страницы), «*» — везде. У исключения пустой список означает «везде».
   */
  readonly include: readonly string[];
  /** «~host» — где не действует. */
  readonly exclude: readonly string[];
  /** null — исключение «#@#+js()»: отключить все скриптлеты на этих доменах. */
  readonly scriptlet: ScriptletInfo | null;
  /** Аргументы после имени скриптлета. */
  readonly args: readonly string[];
}

export interface ScriptletParseOptions {
  readonly catalog: ScriptletCatalog;
  /** Список доверенный (uBO, AdGuard): разрешены trusted-* скриптлеты. */
  readonly trusted: boolean;
  /**
   * Домены, где работает собственный скрипт расширения (YouTube): скриптлеты списков там
   * не выполняются, чтобы не перехватывать одно и то же дважды.
   */
  readonly excludedDomains?: readonly string[];
}

const UBO_RE = /^([^\s]*?)#(@?)#\+js\((.*)\)$/;
const ADG_RE = /^([^\s]*?)#(@?)%#\/\/scriptlet\((.*)\)$/;
/** AdGuard: «#%#» без «//scriptlet» — произвольный JavaScript. */
const ADG_JS_RE = /^[^\s]*?#@?%#/;

/** Строка — правило со скриптлетом (или внедрением JS), даже если его не удастся разобрать. */
export function isScriptletLine(line: string): boolean {
  return UBO_RE.test(line) || ADG_JS_RE.test(line);
}

function isExcludedDomain(host: string, excluded: readonly string[]): boolean {
  return excluded.some((d) => host === d || host.endsWith('.' + d));
}

/**
 * Разбирает строку со скриптлетом. null — строка не про скриптлеты (её разбирает косметика).
 */
export function parseScriptletFilter(
  line: string,
  options: ScriptletParseOptions,
): ScriptletFilter | Skip | null {
  const ubo = UBO_RE.exec(line);
  const adg = ubo ? null : ADG_RE.exec(line);
  const match = ubo ?? adg;
  if (!match) return ADG_JS_RE.test(line) ? skip('js-injection') : null;
  const exception = match[2] === '@';
  const body = (match[3] ?? '').trim();
  const scope = parseFilterScope(match[1] ?? '');
  if ('skip' in scope) return scope;
  // Скриптлет выполняется до загрузки страницы и на весь документ: по пути его не ограничить.
  if (scope.path) return skip('adguard-modifier', 'path');

  const include: string[] = [];
  const exclude: string[] = [];
  for (const raw of scope.items) {
    const item = raw.trim();
    if (item === '') continue;
    const negated = item.startsWith('~');
    const name = negated ? item.slice(1) : item;
    if (name === '*') {
      if (!negated) include.push('*');
      continue;
    }
    const ancestors = name.endsWith('>>');
    const key = domainKey(ancestors ? name.slice(0, -2) : name);
    if (typeof key !== 'string') return key;
    // Выражение сверяется только с хостом самого документа.
    if (ancestors && isPatternKey(key)) return skip('domain-syntax');
    (negated ? exclude : include).push(ancestors ? `${key}>>` : key);
  }

  const excludedDomains = options.excludedDomains ?? [];
  const plain = (key: string): string => key.replace(/>>$/, '').replace(/\.\*$/, '');
  const kept = include.filter((key) => !isExcludedDomain(plain(key), excludedDomains));
  if (include.length > 0 && kept.length === 0) return skip('scriptlet-own-script');
  // Общие правила не должны попадать и на домены собственного скрипта.
  const excludeAll =
    kept.length === 0 || kept.includes('*') ? [...exclude, ...excludedDomains] : exclude;

  if (body === '') {
    // «#@#+js()» — отключить все скриптлеты; «##+js()» смысла не имеет.
    return exception
      ? { exception, include: kept, exclude: [...new Set(excludeAll)], scriptlet: null, args: [] }
      : skip('invalid-scriptlet');
  }
  const parsed = options.catalog.parseArgs(body, adg !== null);
  if (!parsed || parsed.length === 0 || parsed[0] === '') return skip('invalid-scriptlet');
  const [rawName = '', ...args] = parsed;
  // AdGuard вызывает скриптлеты uBO с префиксом «ubo-».
  const name = adg ? rawName.replace(/^ubo-/, '') : rawName;
  const scriptlet = options.catalog.resolve(name);
  if (!scriptlet) return skip('scriptlet-unknown', name.replace(/\.js$/, ''));
  if (scriptlet.requiresTrust && !options.trusted && !exception) {
    return skip('scriptlet-untrusted', scriptlet.name.replace(/\.js$/, ''));
  }
  return {
    exception,
    include: kept,
    exclude: [...new Set(excludeAll)].sort(),
    scriptlet,
    args,
  };
}
