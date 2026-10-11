// Левая часть правил скрытия и правил со скриптлетами — всё, что стоит перед «##», «#%#» и т. п.:
// список доменов, выражение вместо домена (uBO «/^www\.site\d+\.xyz$/##…», AdGuard
// «[$domain=/site\d+/]##…») и модификаторы AdGuard «[$path=…]», «[$domain=…]».
import { toAsciiHostname } from '../shared/domain.ts';
import { skip, type Skip } from './reasons.ts';

export interface FilterScope {
  /** Домены, как они записаны в правиле: «site.com», «~site.com», «site.*», «/выражение/». */
  readonly items: readonly string[];
  /** Шаблон для задачи matches-path и «[$path=…]» как в списке (часть ключа); null — пути нет. */
  readonly path: { readonly pattern: string; readonly key: string } | null;
}

/**
 * Конец выражения «/…/», которое начинается в позиции start: индекс после закрывающей «/» или -1,
 * если выражения здесь нет. Закрывает его «/», за которой идёт один из разделителей или конец
 * текста; после «\» и внутри класса символов «[…]» косая черта выражение не закрывает.
 */
function patternEnd(text: string, start: number, terminators: string): number {
  let inClass = false;
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (inClass) inClass = c !== ']';
    else if (c === '[') inClass = true;
    else if (c === '/' && i > start + 1) {
      if (i + 1 === text.length || terminators.includes(text[i + 1] ?? '')) return i + 1;
    }
  }
  return -1;
}

/**
 * Делит текст по разделителю, не разрывая экранированные «\x» и выражения «/…/». Выражение может
 * начинаться в начале текста и после символов из starts; кончается оно перед разделителем или
 * символом из terminators.
 */
function splitOutsidePatterns(
  text: string,
  separator: string,
  starts: string,
  terminators = '',
): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? '';
    const mayStart = c === '/' && (i === 0 || starts.includes(text[i - 1] ?? ''));
    const end = mayStart ? patternEnd(text, i, separator + terminators) : -1;
    if (end > 0) {
      current += text.slice(i, end);
      i = end - 1;
    } else if (c === '\\') {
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
 * Разбирает левую часть правила. Модификаторы AdGuard «[$…]»: поддерживаются $path и $domain,
 * остальные ($app, $url) — нет. Блок кончается последней «]» левой части: в выражениях AdGuard
 * скобки классов символов не экранирует. В обычных значениях экранируются «[», «]», «,» и «\».
 */
export function parseFilterScope(left: string): FilterScope | Skip {
  if (!left.startsWith('[$')) return { items: splitOutsidePatterns(left, ',', ',~'), path: null };
  let end = left.lastIndexOf(']');
  while (end > 0 && left[end - 1] === '\\') end = left.lastIndexOf(']', end - 1);
  if (end < 0) return skip('adguard-modifier');

  let path: FilterScope['path'] = null;
  let domains: string[] | null = null;
  for (const part of splitOutsidePatterns(left.slice(2, end), ',', '=|~', '|')) {
    const eq = part.indexOf('=');
    const name = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const raw = eq < 0 ? '' : part.slice(eq + 1);
    if (name === 'path') {
      const value = raw.replace(/\\([[\],\\])/g, '$1');
      const pattern = adguardPathPattern(value);
      if (typeof pattern !== 'string') return pattern;
      path = { pattern, key: `[$path=${value}]` };
    } else if (name === 'domain') {
      if (raw === '') return skip('adguard-modifier', 'domain');
      domains = splitOutsidePatterns(raw, '|', '|~');
    } else {
      return skip('adguard-modifier', name);
    }
  }
  // Домены задаются либо списком после блока, либо модификатором $domain — но не обоими способами.
  const rest = left.slice(end + 1);
  if (domains !== null && rest.trim() !== '') return skip('adguard-modifier', 'domain');
  return { items: domains ?? splitOutsidePatterns(rest, ',', ',~'), path };
}

/**
 * Домен из правила → ключ, по которому правило ищется для хоста: хост в punycode, entity «site.*»
 * или выражение «/…/» как в списке (с ним сверяется хост документа, см. matchesPattern в
 * src/shared/scriptlet-keys.ts). Путь вместо домена («site.de/page/») не поддерживается.
 */
export function domainKey(name: string): string | Skip {
  if (name.startsWith('/')) {
    if (name.length < 3 || !name.endsWith('/')) return skip('domain-syntax');
    try {
      new RegExp(name.slice(1, -1));
    } catch {
      return skip('domain-syntax');
    }
    return name;
  }
  if (name.includes('/')) return skip('domain-syntax');
  const entity = name.endsWith('.*');
  const ascii = toAsciiHostname(entity ? name.slice(0, -2) : name, { allowSingleLabel: true });
  if (!ascii) return skip('invalid-domain');
  return entity ? `${ascii}.*` : ascii;
}
