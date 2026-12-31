import { splitCosmeticLine } from '../../src/converter/cosmetic.ts';
import { parseFilterScope } from '../../src/converter/filter-scope.ts';
import { canonicalOptionName, splitNetworkFilter } from '../../src/converter/network-options.ts';
import { ListTrace, type TraceEntry } from '../../src/converter/trace.ts';
import { isSameOrSubdomain, toAsciiHostname } from '../../src/shared/domain.ts';
import {
  DYNAMIC_RULESET_ID,
  ENTITY_RULE_ID_BASE,
  entityDynamicRules,
  matchEntities,
} from '../../src/shared/entity-rules.ts';
import { FILTER_LISTS } from '../../src/shared/filter-lists.ts';
import { addHostPairs, type HostPairs } from '../../src/shared/host-pairs.ts';
import { prepareSuffixList } from '../../src/shared/psl.ts';
import { convertLists, type BuildProfile } from './convert-lists.ts';
import { buildSuffixList } from './psl.ts';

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

function traceLists(list?: string) {
  const lists = FILTER_LISTS.filter(({ id }) => list === undefined || list === id);
  if (!lists.length) throw new Error(`Неизвестный список: ${list}`);
  return lists;
}

export function tracePredicate(query: TraceQuery): (entry: TraceEntry) => boolean {
  const { list, rule, reason } = query;
  traceLists(list);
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
  const traces = new Map(traceLists(query.list).map(({ id }) => [id, new ListTrace(id)]));
  // Нельзя конвертировать один список изолированно: $badfilter и другие исключения общие.
  await convertLists(profile, traces);
  return [...traces.values()].flatMap((trace) => trace.entries.filter(accept));
}

/** Модель визитов на защищённые сайты с пустой историей. Данные Chrome не читаются. */
export async function traceDynamicFilters(
  profile: BuildProfile,
  hosts: readonly string[],
  query: TraceQuery = {},
) {
  if (query.page !== undefined || query.resource !== undefined || query.reason !== undefined) {
    throw new Error('С --dynamic допустимы только --profile, --list и --rule.');
  }
  if (
    query.rule !== undefined &&
    (!Number.isSafeInteger(query.rule) || query.rule < ENTITY_RULE_ID_BASE)
  ) {
    throw new Error(`Для --dynamic укажите целый --rule от ${ENTITY_RULE_ID_BASE}.`);
  }
  const visits = hosts.map(hostname);
  const lists = traceLists(query.list);
  const ids = lists.map(({ id }) => id);
  const defaults = new Set(lists.filter((list) => list.enabledByDefault).map(({ id }) => id));
  const traces = new Map(ids.map((id) => [id, new ListTrace(id)]));
  const { entityRules } = await convertLists(profile, traces);
  const suffixes = prepareSuffixList(buildSuffixList(profile).file);
  const entities = new Set(entityRules.templates.flatMap((template) => template.entities));
  let learned: HostPairs = [];
  const matches = visits.flatMap((host) => {
    const pairs = matchEntities(host, entities, suffixes);
    learned = addHostPairs(learned, pairs);
    return pairs.map(([entity, domain]) => ({ host, entity, domain }));
  });
  const retained = matches.filter(({ entity, domain }) =>
    learned.some(([key, value]) => key === entity && value === domain),
  );
  return entityDynamicRules(entityRules, ids, learned, suffixes)
    .filter((rule) => query.rule === undefined || rule.id === query.rule)
    .map((rule) => {
      const templateIndex = rule.id - ENTITY_RULE_ID_BASE;
      const template = entityRules.templates[templateIndex];
      const sources = template && traces.get(template.list)?.templates.get(template);
      if (!template || !sources?.size) throw new Error(`Утерян источник шаблона ${templateIndex}`);
      return {
        rulesetId: DYNAMIC_RULESET_ID,
        ruleId: rule.id,
        templateIndex,
        list: template.list,
        enabledByDefault: defaults.has(template.list),
        sources: [...sources].map(({ line, text }) => ({ line, text })),
        entities: template.entities,
        field: template.field,
        hosts: retained.filter(({ entity }) => template.entities.includes(entity)),
        rule,
      };
    });
}
