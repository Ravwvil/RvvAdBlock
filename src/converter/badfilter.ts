// $badfilter: фильтр с этим модификатором отменяет такой же фильтр без него — в любом из
// встроенных списков (как в uBO). Если в $badfilter есть $domain= и его домены — часть доменов
// фильтра, отменяется только эта часть: фильтр остаётся с оставшимися доменами.
import { canonicalOptionName, splitNetworkFilter } from './network-options.ts';

const DOMAIN_OPTION_RE = /^(domain|from)=/i;
/** Регулярное выражение: его регистр значим (\\d и \\D — разное). */
const REGEX_PATTERN_RE = /^\/.+\/$/;

interface NormalizedFilter {
  /**
   * Фильтр без $domain= и $badfilter в каноническом виде: модификаторы без псевдонимов («3p» —
   * это «third-party»), в нижнем регистре и отсортированы; шаблон адреса — в нижнем регистре, если
   * фильтр не требует точного (нет $match-case, шаблон не выражение). Так «||a.com^$3p,badfilter»
   * отменяет «||a.com^$third-party», как в uBO.
   */
  readonly key: string;
  /** Элементы $domain= (с «~», если есть), отсортированы; пусто — модификатора нет. */
  readonly domains: readonly string[];
  readonly badfilter: boolean;
}

function normalize(line: string): NormalizedFilter {
  const { exception, pattern, options } = splitNetworkFilter(line);
  const rest: string[] = [];
  let domains: string[] = [];
  let badfilter = false;
  for (const raw of options) {
    const option = raw.trim();
    const lower = option.toLowerCase();
    if (lower === 'badfilter') {
      badfilter = true;
    } else if (DOMAIN_OPTION_RE.test(option)) {
      domains = option
        .slice(option.indexOf('=') + 1)
        .split('|')
        .map((d) => d.trim().toLowerCase())
        .filter((d) => d !== '');
    } else {
      // Значение модификатора (например, CSP) сохраняет регистр, имя — нет.
      const eq = option.indexOf('=');
      rest.push(
        eq < 0
          ? canonicalOptionName(option)
          : canonicalOptionName(option.slice(0, eq)) + option.slice(eq),
      );
    }
  }
  const exact = REGEX_PATTERN_RE.test(pattern) || rest.includes('match-case');
  const key = `${exception ? '@@' : ''}${exact ? pattern : pattern.toLowerCase()}$${rest.sort().join(',')}`;
  return { key, domains: [...new Set(domains)].sort(), badfilter };
}

export interface BadfilterSource {
  readonly rulesetId: string;
  readonly line: number;
}

/** Что сделать с фильтром: отменить целиком, переписать с другими доменами или оставить. */
export type BadfilterVerdict =
  | (({ readonly cancel: true } | { readonly rewrite: string }) & {
      readonly sources?: readonly BadfilterSource[];
    })
  | null;

export class BadfilterIndex {
  /** key → наборы доменов из $badfilter (пустой набор — фильтр без $domain=). */
  private readonly entries = new Map<
    string,
    { domains: readonly string[]; source?: BadfilterSource }[]
  >();

  /** Запоминает строку, если это $badfilter. */
  add(line: string, rulesetId?: string, position?: number): void {
    if (!/badfilter/i.test(line)) return;
    const filter = normalize(line);
    if (!filter.badfilter) return;
    const list = this.entries.get(filter.key) ?? [];
    list.push({
      domains: filter.domains,
      ...(rulesetId && position ? { source: { rulesetId, line: position } } : {}),
    });
    this.entries.set(filter.key, list);
  }

  resolve(line: string): BadfilterVerdict {
    if (this.entries.size === 0) return null;
    const filter = normalize(line);
    if (filter.badfilter) return null;
    const list = this.entries.get(filter.key);
    if (!list) return null;
    let domains = filter.domains;
    let changed = false;
    const matched: { sources?: BadfilterSource[] } = {};
    for (const { domains: bad, source } of list) {
      if (bad.length === domains.length && bad.every((d, i) => d === domains[i])) {
        if (source) (matched.sources ??= []).push(source);
        return { cancel: true, ...matched };
      }
      // Частичная отмена: все домены $badfilter есть в фильтре.
      if (bad.length > 0 && bad.every((d) => domains.includes(d))) {
        if (source) (matched.sources ??= []).push(source);
        domains = domains.filter((d) => !bad.includes(d));
        changed = true;
      }
    }
    if (!changed) return null;
    // Без положительных доменов фильтр стал бы общим — такого uBO не допускает.
    if (!domains.some((d) => !d.startsWith('~'))) return { cancel: true, ...matched };
    return { rewrite: withDomains(line, domains), ...matched };
  }
}

/** Та же строка фильтра с другим списком $domain=. */
function withDomains(line: string, domains: readonly string[]): string {
  const { exception, pattern, options } = splitNetworkFilter(line);
  const rewritten = options.map((option) =>
    DOMAIN_OPTION_RE.test(option.trim())
      ? `${option.trim().split('=')[0]}=${domains.join('|')}`
      : option,
  );
  return `${exception ? '@@' : ''}${pattern}$${rewritten.join(',')}`;
}
