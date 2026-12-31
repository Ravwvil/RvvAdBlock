import { splitCosmeticLine } from '../../src/converter/cosmetic.ts';
import { parseFilterScope } from '../../src/converter/filter-scope.ts';
import { canonicalOptionName, splitNetworkFilter } from '../../src/converter/network-options.ts';
import { ListTrace, type TraceEntry } from '../../src/converter/trace.ts';
import { isSameOrSubdomain, toAsciiHostname } from '../../src/shared/domain.ts';
import { FILTER_LISTS } from '../../src/shared/filter-lists.ts';
import { convertStaticLists, type BuildProfile } from './convert-lists.ts';

export interface TraceQuery {
  readonly list?: string;
  readonly rule?: number;
  readonly reason?: string;
  readonly resource?: string;
  readonly page?: string;
}

function hostname(value: string): string {
  const name = toAsciiHostname(value, { allowSingleLabel: true });
  if (!name) throw new Error(`Укажите домен без схемы, порта и пути: ${value}`);
  return name;
}

/** Поиск явных доменов исходника, включая исключения. Маски и regex не исполняются. */
function mentions(text: string, resource?: string, page?: string): boolean {
  const matches = (host: string, value: string) => {
    const domain = toAsciiHostname(value.trim().replace(/^~/, '').replace(/>>$/, ''), {
      allowSingleLabel: true,
    });
    return domain !== null && isSameOrSubdomain(host, domain);
  };
  const cosmetic = splitCosmeticLine(text);
  if (cosmetic) {
    if (!page || resource) return false;
    const scope = parseFilterScope(cosmetic[0]);
    return 'items' in scope && scope.items.some((item) => matches(page, item));
  }
  const { pattern, options } = splitNetworkFilter(text);
  const pages: string[] = [];
  const resources: string[] = [];
  let hide = false;
  for (const option of options) {
    const [raw = '', value = ''] = option.split('=', 2);
    const name = canonicalOptionName(raw);
    if (name === 'domain') pages.push(...value.split('|'));
    if (name === 'to' || name === 'denyallow') resources.push(...value.split('|'));
    if (name === 'generichide' || name === 'elemhide') hide = true;
  }
  const host = /^(?:\|\||\|?https?:\/\/)([^/:?^|*]+)(?:[/:?^|]|$)/i.exec(pattern)?.[1];
  if (host) (hide ? pages : resources).push(host);
  return (
    (!resource || resources.some((item) => matches(resource, item))) &&
    (!page || pages.some((item) => matches(page, item)))
  );
}

export function tracePredicate(query: TraceQuery): (entry: TraceEntry) => boolean {
  const { list, rule, reason } = query;
  if (list !== undefined && !FILTER_LISTS.some(({ id }) => id === list))
    throw new Error(`Неизвестный список: ${list}`);
  if (rule !== undefined && (!list || !Number.isSafeInteger(rule) || rule < 1)) {
    throw new Error('Для --rule нужны положительный номер правила и --list с именем набора.');
  }
  const page = query.page === undefined ? undefined : hostname(query.page);
  const resource = query.resource === undefined ? undefined : hostname(query.resource);
  return (entry) =>
    (list === undefined || list === entry.rulesetId) &&
    (rule === undefined || !!entry.rules?.some((link) => link.ruleId === rule)) &&
    (reason === undefined || entry.reason === reason || !!entry.reason?.startsWith(reason + ':')) &&
    ((!page && !resource) || mentions(entry.text.trim(), resource, page));
}

export async function traceFilters(
  profile: BuildProfile,
  query: TraceQuery,
): Promise<TraceEntry[]> {
  const accept = tracePredicate(query);
  const traces = new Map<string, ListTrace>();
  for (const { id } of FILTER_LISTS) {
    if (!query.list || query.list === id) traces.set(id, new ListTrace(id));
  }
  // Нельзя конвертировать один список изолированно: $badfilter и другие исключения общие.
  await convertStaticLists(profile, traces);
  return [...traces.values()].flatMap((trace) => trace.entries.filter(accept));
}
