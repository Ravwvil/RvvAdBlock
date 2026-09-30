// Разбор косметических фильтров: `##selector`, `domain##selector`, исключения `#@#`,
// процедурные и стили: uBO «##…:has-text()…:style()», ABP/AdGuard «#?#», AdGuard «#$#» и «#$?#».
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

/** Возвращает null, если строка не является косметическим фильтром. */
export function parseCosmeticFilter(line: string): CosmeticFilter | Skip | null {
  if (line.startsWith('[$')) return skip('adguard-modifier');
  const m = COSMETIC_RE.exec(line);
  // Косметика uBO с regex-доменом (/^www\.site/##…) или с путём (site.de/page/#@#…) —
  // не сетевой фильтр, хотя слева от разделителя есть «/».
  if (!m) return COSMETIC_SEPARATOR_RE.test(line) ? skip('cosmetic-domain-syntax') : null;
  const domainsPart = m[1] ?? '';
  const separator = m[2] ?? '';
  const expression = (m[3] ?? '').trim();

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

  // Простой селектор скрытия — самый частый случай, без компилятора.
  const simple = !extended && !braces ? checkSelector(expression) : skip('procedural');
  if (simple === null) return { ...base, selector: expression, kind: 'hide' };
  const styled = simple.skip === 'css-injection';
  if (simple.skip !== 'procedural' && !styled && !PROCEDURAL_HINT_RE.test(expression)) {
    return simple;
  }

  // «##sel { … }» (EasyList) — тот же стиль, что «#$#» у AdGuard.
  const compiled = compileExpression(expression, braces || styled);
  if ('skip' in compiled) return compiled;
  if (compiled.kind === 'hide') return { ...base, selector: compiled.selector, kind: 'hide' };
  // Стили и процедурные фильтры применяются только на своих сайтах (как в uBO).
  if (base.include.length === 0 && !base.exception)
    return skip('generic-procedural', compiled.kind);
  const key = expressionKey(expression);
  if (compiled.kind === 'style') {
    return {
      ...base,
      selector: key,
      kind: 'style',
      css: `${compiled.selector}{${compiled.declarations}}`,
    };
  }
  return { ...base, selector: key, kind: 'procedural', procedural: compiled.filter };
}
