// Разбор косметических фильтров: `##selector`, `domain##selector`, исключения `#@#`,
// процедурные и стили: uBO «##…:has-text()…:style()», ABP/AdGuard «#?#», AdGuard «#$#» и «#$?#»,
// модификаторы AdGuard «[$path=…]» и «[$domain=…]» перед правилом.
// Скриптлеты (##+js, #%#) разбирает src/converter/scriptlet.ts; здесь они только пропускаются.
import { toAsciiHostname } from '../shared/domain.ts';
import type { ProceduralFilter } from '../shared/procedural.ts';
import { compileExpression } from './procedural.ts';
import { skip, type Skip } from './reasons.ts';
import { checkSelector } from './selector.ts';

export type CosmeticKind = 'hide' | 'style' | 'procedural';

export interface CosmeticFilter {
  readonly exception: boolean;
  /** Домены (ASCII/punycode) или entity-ключи вида «google.*». Пусто — фильтр общий (generic). */
  readonly include: readonly string[];
  /** Домены с «~» — там фильтр не действует. */
  readonly exclude: readonly string[];
  /**
   * Для hide — CSS-селектор. Для style и procedural — ключ фильтра (нормализованное выражение):
   * по нему исключения #@# отменяют именно этот фильтр.
   */
  readonly selector: string;
  readonly kind: CosmeticKind;
  /** style: готовое CSS-правило «селектор{объявления}». */
  readonly css?: string;
  /** procedural: скомпилированный фильтр для content script. */
  readonly procedural?: ProceduralFilter;
}

// Левая часть — список доменов (без символов, характерных для сетевых фильтров),
// затем один из разделителей: ##, #@#, #?#, #@?#, #$#, #@$#, #$?#, #@$?#, #%#, #@%#, $$, $@$.
const COSMETIC_RE = /^([^\s/|^$@"!]*?)(#@?(?:\$\?|\?|\$|%)?#|\$@?\$)(.*)$/;
/** Разделитель косметики где угодно в строке: в сетевых фильтрах его не бывает. */
const COSMETIC_SEPARATOR_RE = /#@?(?:\$\?|\?|\$|%)?#/;

/**
 * Выражение, похожее на процедурное: его стоит отдать компилятору, даже если css-tree не
 * разобрал его как селектор (regex в аргументе, вложенный :has и т. п.).
 */
const PROCEDURAL_HINT_RE =
  /:(?:-abp-[a-z]+|has-text|contains|upward|nth-ancestor|xpath|matches-[a-z-]+|min-text-length|others|watch-attrs?|if|if-not|remove(?:-attr|-class)?|style|has)\(/i;

/** Нормализованный ключ выражения: без лишних пробелов по краям. */
const expressionKey = (text: string): string => text.trim();

/** Модификаторы AdGuard перед правилом: «[$path=/search]ya.ru##.ad», «[$domain=a.com]##.ad». */
interface AdguardModifiers {
  /** Правило без блока модификаторов. */
  readonly rule: string;
  /** Шаблон для задачи matches-path и «[$path=…]» как в списке (часть ключа); null — пути нет. */
  readonly path: { readonly pattern: string; readonly key: string } | null;
  /** Домены из $domain= в том виде, в каком они пишутся слева от «##»; null — модификатора нет. */
  readonly domains: string | null;
}

/** Делит текст по разделителю, не разрывая экранированные «\x». */
function splitUnescaped(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? '';
    if (c === '\\') {
      current += text.slice(i, i + 2);
      i++;
    } else if (c === separator) {
      parts.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * Шаблон $path AdGuard → регулярное выражение для пути страницы с параметрами (pathname + search).
 * Как у шаблонов сетевых правил: «|» в начале и в конце — привязка к краю, «*» — что угодно,
 * «^» — разделитель, «/…/» — регулярное выражение. Без значения — только главная страница.
 * Регистр не учитывается.
 */
export function adguardPathPattern(value: string): string | Skip {
  let source: string;
  if (value === '') {
    source = '^/$';
  } else if (value.length > 2 && value.startsWith('/') && value.endsWith('/')) {
    source = value.slice(1, -1);
  } else {
    const start = value.startsWith('|');
    const end = value.length > 1 && value.endsWith('|');
    const body = value.slice(start ? 1 : 0, end ? -1 : undefined);
    if (body === '') return skip('adguard-modifier', 'path');
    source =
      (start ? '^' : '') +
      body
        .replace(/[.+?${}()|[\]\\]/g, '\\$&')
        .replace(/\*+/g, '.*')
        .replace(/\^/g, '(?:[^\\w.%-]|$)') +
      (end ? '$' : '');
  }
  try {
    new RegExp(source, 'i');
  } catch {
    return skip('adguard-modifier', 'path');
  }
  return `/${source}/i`;
}

/**
 * Разбирает блок «[$…]» перед косметическим правилом AdGuard. Поддерживаются $path и $domain со
 * списком обычных доменов; $app, $url и домены-regex — нет. В значениях экранируются «[», «]»,
 * «,» и «\».
 */
function parseAdguardModifiers(line: string): AdguardModifiers | Skip {
  let end = -1;
  for (let i = 2; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === ']') {
      end = i;
      break;
    }
  }
  if (end < 0) return skip('adguard-modifier');
  let path: AdguardModifiers['path'] = null;
  let domains: string | null = null;
  for (const part of splitUnescaped(line.slice(2, end), ',')) {
    const eq = part.indexOf('=');
    const name = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const value = (eq < 0 ? '' : part.slice(eq + 1)).replace(/\\([[\],\\])/g, '$1');
    if (name === 'path') {
      const pattern = adguardPathPattern(value);
      if (typeof pattern !== 'string') return pattern;
      path = { pattern, key: `[$path=${value}]` };
    } else if (name === 'domain') {
      if (value === '' || value.includes('/')) return skip('adguard-modifier', 'domain');
      domains = value.split('|').join(',');
    } else {
      return skip('adguard-modifier', name);
    }
  }
  return { rule: line.slice(end + 1), path, domains };
}

/** Возвращает null, если строка не является косметическим фильтром. */
export function parseCosmeticFilter(line: string): CosmeticFilter | Skip | null {
  let modifiers: AdguardModifiers | null = null;
  if (line.startsWith('[$')) {
    const parsed = parseAdguardModifiers(line);
    if ('skip' in parsed) return parsed;
    modifiers = parsed;
  }
  const m = COSMETIC_RE.exec(modifiers ? modifiers.rule : line);
  // Косметика uBO с regex-доменом (/^www\.site/##…) или с путём (site.de/page/#@#…) —
  // не сетевой фильтр, хотя слева от разделителя есть «/».
  if (!m) return COSMETIC_SEPARATOR_RE.test(line) ? skip('cosmetic-domain-syntax') : null;
  // Домены задаются либо слева от «##», либо модификатором $domain — но не обоими способами.
  const modifierDomains = modifiers?.domains ?? null;
  if (modifierDomains !== null && (m[1] ?? '').trim() !== '') {
    return skip('adguard-modifier', 'domain');
  }
  const domainsPart = modifierDomains ?? m[1] ?? '';
  const separator = m[2] ?? '';
  const expression = (m[3] ?? '').trim();
  const path = modifiers?.path ?? null;

  let extended = false;
  let braces = false;
  switch (separator) {
    case '##':
    case '#@#':
      break;
    case '#?#':
    case '#@?#':
      extended = true;
      break;
    case '#$#':
    case '#@$#':
      braces = true;
      break;
    case '#$?#':
    case '#@$?#':
      extended = true;
      braces = true;
      break;
    case '#%#':
    case '#@%#':
      return skip('scriptlet');
    default:
      return skip('html-filter');
  }
  if (expression.startsWith('+js(')) return skip('scriptlet');
  // «#$#» без фигурных скобок — сниппеты ABP, а не стиль AdGuard.
  if (braces && !expression.endsWith('}')) return skip('snippet');
  if (expression.startsWith('^')) return skip('html-filter');

  const include = new Set<string>();
  const exclude = new Set<string>();
  for (const raw of domainsPart.split(',')) {
    const item = raw.trim();
    if (item === '' || item === '*') continue;
    const negated = item.startsWith('~');
    const name = negated ? item.slice(1) : item;
    const entity = name.endsWith('.*');
    const ascii = toAsciiHostname(entity ? name.slice(0, -2) : name, { allowSingleLabel: true });
    if (!ascii) return skip('invalid-domain');
    (negated ? exclude : include).add(entity ? `${ascii}.*` : ascii);
  }
  const base = {
    exception: separator.includes('@'),
    include: [...include].sort(),
    exclude: [...exclude].sort(),
  };

  // Исключение для отдельных страниц сайта ключами фильтров не выразить.
  if (path && base.exception) return skip('adguard-modifier', 'path');

  const key = (path?.key ?? '') + expressionKey(expression);
  /**
   * Процедурный фильтр. С $path процедурным становится и обычное скрытие, и стиль: путь страницы
   * проверяет content script (задача matches-path), на одностраничных сайтах — при каждом пересчёте.
   */
  const procedural = (filter: ProceduralFilter): CosmeticFilter | Skip => {
    // Стили и процедурные фильтры применяются только на своих сайтах (как в uBO).
    if (base.include.length === 0 && !base.exception) {
      return skip('generic-procedural', 'procedural');
    }
    const tasks = path ? [['matches-path', path.pattern] as const, ...filter.tasks] : filter.tasks;
    return { ...base, selector: key, kind: 'procedural', procedural: { ...filter, tasks } };
  };

  // Простой селектор скрытия — самый частый случай, без компилятора.
  const simple = !extended && !braces ? checkSelector(expression) : skip('procedural');
  if (simple === null) {
    return path
      ? procedural({ selector: expression, tasks: [], action: ['hide'] })
      : { ...base, selector: expression, kind: 'hide' };
  }
  const styled = simple.skip === 'css-injection';
  if (simple.skip !== 'procedural' && !styled && !PROCEDURAL_HINT_RE.test(expression)) {
    return simple;
  }

  // «##sel { … }» (EasyList) — тот же стиль, что «#$#» у AdGuard.
  const compiled = compileExpression(expression, braces || styled);
  if ('skip' in compiled) return compiled;
  if (compiled.kind === 'procedural') return procedural(compiled.filter);
  if (compiled.kind === 'hide') {
    return path
      ? procedural({ selector: compiled.selector, tasks: [], action: ['hide'] })
      : { ...base, selector: compiled.selector, kind: 'hide' };
  }
  if (path) {
    return procedural({
      selector: compiled.selector,
      tasks: [],
      action: ['style', compiled.declarations],
    });
  }
  if (base.include.length === 0 && !base.exception) return skip('generic-procedural', 'style');
  return {
    ...base,
    selector: key,
    kind: 'style',
    css: `${compiled.selector}{${compiled.declarations}}`,
  };
}
