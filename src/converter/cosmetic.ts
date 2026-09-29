// Разбор косметических фильтров: `##selector`, `domain##selector`, исключения `#@#`.
// Все прочие разновидности (#?#, #$#, #%#, ##+js, $$ …) распознаются только для того,
// чтобы корректно пропустить их с понятной причиной.
import { toAsciiHostname } from '../shared/domain.ts';
import { skip, type Skip } from './reasons.ts';
import { checkSelector } from './selector.ts';

export interface CosmeticFilter {
  readonly exception: boolean;
  /** Домены (ASCII/punycode) или entity-ключи вида «google.*». Пусто — фильтр общий (generic). */
  readonly include: readonly string[];
  /** Домены с «~» — там фильтр не действует. */
  readonly exclude: readonly string[];
  readonly selector: string;
}

// Левая часть — список доменов (без символов, характерных для сетевых фильтров),
// затем один из разделителей: ##, #@#, #?#, #@?#, #$#, #@$#, #$?#, #@$?#, #%#, #@%#, $$, $@$.
const COSMETIC_RE = /^([^\s/|^$@"!]*?)(#@?(?:\$\?|\?|\$|%)?#|\$@?\$)(.*)$/;
/** Разделитель косметики где угодно в строке: в сетевых фильтрах его не бывает. */
const COSMETIC_SEPARATOR_RE = /#@?(?:\$\?|\?|\$|%)?#/;

/** Возвращает null, если строка не является косметическим фильтром. */
export function parseCosmeticFilter(line: string): CosmeticFilter | Skip | null {
  if (line.startsWith('[$')) return skip('adguard-modifier');
  const m = COSMETIC_RE.exec(line);
  // Косметика uBO с regex-доменом (/^www\.site/##…) или с путём (site.de/page/#@#…) —
  // не сетевой фильтр, хотя слева от разделителя есть «/».
  if (!m) return COSMETIC_SEPARATOR_RE.test(line) ? skip('cosmetic-domain-syntax') : null;
  const domainsPart = m[1] ?? '';
  const separator = m[2] ?? '';
  const selector = (m[3] ?? '').trim();

  switch (separator) {
    case '##':
    case '#@#':
      break;
    case '#?#':
    case '#@?#':
    case '#$?#':
    case '#@$?#':
      return skip('procedural');
    case '#$#':
    case '#@$#':
      return skip('snippet');
    case '#%#':
    case '#@%#':
      return skip('scriptlet');
    default:
      return skip('html-filter');
  }
  if (selector.startsWith('+js(')) return skip('scriptlet');
  if (selector.startsWith('^')) return skip('html-filter');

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

  const problem = checkSelector(selector);
  if (problem) return problem;

  return {
    exception: separator === '#@#',
    include: [...include].sort(),
    exclude: [...exclude].sort(),
    selector,
  };
}
