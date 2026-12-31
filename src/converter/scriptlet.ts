// Разбор скриптлетов из списков: uBO «домены##+js(имя, аргументы…)» и «домены#@#+js(…)»,
// AdGuard «домены#%#//scriptlet('имя', 'аргумент'…)» и «#@%#//scriptlet(…)».
//
// Код скриптлетов — uBlock Origin как есть (vendor/ubo), а для имён, которых в нём нет, — AdGuard
// Scriptlets (vendor/adguard); аргументы из списков — только данные. Аргументы разбирает парсер
// uBO, имена сверяются с таблицей скриптлетов: и то и другое передаётся снаружи
// (ScriptletCatalog), потому что конвертер не зависит от vendor/.
import { isPatternKey } from '../shared/domain.ts';
import type { ScriptletWorld } from '../shared/scriptlets.ts';
import { domainKey, parseFilterScope } from './filter-scope.ts';
import { skip, type Skip } from './reasons.ts';

export interface ScriptletInfo {
  /** Каноническое имя: uBO — «set-constant.js», AdGuard — «prevent-element-src-loading». */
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
}

const UBO_RE = /^([^\s]*?)#(@?)#\+js\((.*)\)$/;
const ADG_RE = /^([^\s]*?)#(@?)%#\/\/scriptlet\((.*)\)$/;
/** AdGuard: «#%#» без «//scriptlet» — произвольный JavaScript. */
const ADG_JS_RE = /^[^\s]*?#@?%#/;

/**
 * Код в разметке или атрибутах: <script>, обработчик события (on…=), srcdoc, адрес javascript:
 * или data: у элемента, который такой адрес выполняет (iframe, object, embed). Сущности
 * («&#106;avascript:») и табы внутри схемы раскодируются браузером, поэтому проверка идёт по
 * нормализованной строке.
 */
const HTML_ENTITY_RE = /&#(?:x[0-9a-f]+|\d+);?|&[a-z]+;/gi;
const ENTITY_MAP: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  tab: '\t',
  newline: '\n',
};
const CODE_IN_MARKUP_RE =
  /<script\b|\son[a-z]+\s*=|\bsrcdoc\s*=|(?:javascript|data:text\/html|data:application\/xhtml|data:image\/svg)\s*:/i;
const URL_BEARING_ELEMENTS_RE =
  /\b(?:iframe|object|embed)\b[^>]*\b(?:src|data)\s*=\s*["']?\s*data:/i;

/** Строка без HTML-сущностей и управляющих пробелов — как её увидит браузер. */
function decodeMarkup(value: string): string {
  const decoded = value.replace(HTML_ENTITY_RE, (entity) => {
    if (entity.startsWith('&#')) {
      const code = /^&#x/i.test(entity)
        ? parseInt(entity.slice(3), 16)
        : parseInt(entity.slice(2), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    }
    return ENTITY_MAP[entity.slice(1, -1).toLowerCase()] ?? entity;
  });
  // Браузер выкидывает табы и переводы строк из схемы URL: «java\tscript:» — это javascript:.
  return decoded.replace(/[\t\n\r]/g, '');
}

/**
 * Вызов вставил бы на страницу код из списка — элемент, созданный скриптлетом AdGuard
 * trusted-create-element или uBO trusted-create-html. Произвольный JS из списков не выполняется
 * (решения владельца от 11.10 и 18.10.2026).
 */
function injectsCode(name: string, args: readonly string[]): boolean {
  if (name === 'trusted-create-element') {
    const [, tag = '', attributes = ''] = args;
    const markup = decodeMarkup(attributes);
    return (
      tag.trim().toLowerCase() === 'script' ||
      CODE_IN_MARKUP_RE.test(markup) ||
      URL_BEARING_ELEMENTS_RE.test(`<${tag} ${markup}>`)
    );
  }
  if (name === 'trusted-create-html.js') {
    const markup = decodeMarkup(args[1] ?? '');
    return CODE_IN_MARKUP_RE.test(markup) || URL_BEARING_ELEMENTS_RE.test(markup);
  }
  return false;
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

  if (body === '') {
    // «#@#+js()» — отключить все скриптлеты; «##+js()» смысла не имеет.
    return exception
      ? { exception, include, exclude: [...new Set(exclude)], scriptlet: null, args: [] }
      : skip('invalid-scriptlet');
  }
  const parsed = options.catalog.parseArgs(body, adg !== null);
  if (!parsed || parsed.length === 0 || parsed[0] === '') return skip('invalid-scriptlet');
  const [rawName = '', ...args] = parsed;
  // AdGuard вызывает скриптлеты uBO с префиксом «ubo-».
  const name = adg ? rawName.replace(/^ubo-/, '') : rawName;
  const scriptlet = options.catalog.resolve(name);
  if (!scriptlet) return skip('scriptlet-unknown', name.replace(/\.js$/, ''));
  if (!exception) {
    if (injectsCode(scriptlet.name, args)) return skip('js-injection');
    if (scriptlet.requiresTrust && !options.trusted) {
      return skip('scriptlet-untrusted', scriptlet.name.replace(/\.js$/, ''));
    }
    // У DAI есть собственный сетевой запрос с параметрами плеера. Обычный IMA остаётся.
    if (scriptlet.name === 'google-ima-dai.js') return skip('scriptlet-external-stream');
    // Два известных признака имитации просмотра. Проверяем только подстановку:
    // тот же текст в образце поиска может служить для удаления вызова.
    if (
      scriptlet.name === 'trusted-replace-node-text.js' &&
      args[0]?.toLowerCase() === 'script' &&
      /\/rewarded\/complete\b|\bAIP_REWARDEDCOMPLETE\s*\(/i.test(args[2] ?? '')
    ) {
      return skip('scriptlet-rewarded-completion');
    }
  }
  return {
    exception,
    include,
    exclude: [...new Set(exclude)].sort(),
    scriptlet,
    args,
  };
}
