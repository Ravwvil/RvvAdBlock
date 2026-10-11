// Разбор косметических фильтров: `##selector`, `domain##selector`, исключения `#@#`,
// процедурные и стили: uBO «##…:has-text()…:style()», ABP/AdGuard «#?#», AdGuard «#$#» и «#$?#».
// Левую часть (домены, выражения, модификаторы AdGuard) разбирает filter-domains.ts.
// Скриптлеты (##+js, #%#) разбирает src/converter/scriptlet.ts; здесь они только пропускаются.
import type { ProceduralFilter } from '../shared/procedural.ts';
import { domainKey, parseFilterScope } from './filter-domains.ts';
import { compileExpression } from './procedural.ts';
import { skip, type Skip } from './reasons.ts';
import { checkSelector } from './selector.ts';

export type CosmeticKind = 'hide' | 'style' | 'procedural';

export interface CosmeticFilter {
  readonly exception: boolean;
  /**
   * Домены (ASCII/punycode), entity-ключи вида «google.*» или выражения «/…/» для хоста.
   * Пусто — фильтр общий (generic).
   */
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

/**
 * Делит строку на левую часть, разделитель и выражение. COSMETIC_RE допускает слева только простой
 * список доменов. Модификаторы AdGuard, выражение вместо домена (/^www\.site/##…) и путь
 * (site.de/page/#@#…) — тоже косметика, а не сетевой фильтр: тогда левая часть — всё до первого
 * разделителя.
 */
function splitLine(line: string): readonly [string, string, string] | null {
  const m = COSMETIC_RE.exec(line);
  if (m) return [m[1] ?? '', m[2] ?? '', m[3] ?? ''];
  const loose = COSMETIC_SEPARATOR_RE.exec(line);
  if (!loose) return null;
  return [line.slice(0, loose.index), loose[0], line.slice(loose.index + loose[0].length)];
}

/** Возвращает null, если строка не является косметическим фильтром. */
export function parseCosmeticFilter(line: string): CosmeticFilter | Skip | null {
  const parts = splitLine(line);
  if (!parts) return line.startsWith('[$') ? skip('adguard-modifier') : null;
  const [left, separator, rest] = parts;
  const expression = rest.trim();
  const scope = parseFilterScope(left);
  if ('skip' in scope) return scope;
  const { path } = scope;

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
  for (const raw of scope.items) {
    const item = raw.trim();
    if (item === '' || item === '*') continue;
    const negated = item.startsWith('~');
    const key = domainKey(negated ? item.slice(1) : item);
    if (typeof key !== 'string') return key;
    (negated ? exclude : include).add(key);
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
