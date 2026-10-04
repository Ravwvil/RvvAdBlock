// Сетевые правила для entity-доменов («site.*» в $domain= — сайт на любом домене верхнего уровня).
// declarativeNetRequest такие домены не выражает, поэтому из фильтров получаются шаблоны правил
// (entity-rules.json в пакете), а service worker создаёт по ним динамические правила для хостов,
// на которых пользователь побывал (src/background/entity-rules.ts). Формат и чистые функции —
// общие для сборки и service worker.
import { isPublicSuffixLike } from './domain.ts';
import type { FilterListId } from './filter-lists.ts';
import { hostnameChain } from './scriptlet-keys.ts';

export const ENTITY_RULES_PATH = 'entity-rules.json';
/**
 * id динамического правила — ENTITY_RULE_ID_BASE + номер шаблона. Меньшие id заняты: правило
 * области действия защиты (id 1, src/background/reconcile.ts).
 */
export const ENTITY_RULE_ID_BASE = 1000;
/** rulesetId динамических правил в getMatchedRules (chrome.declarativeNetRequest.DYNAMIC_RULESET_ID). */
export const DYNAMIC_RULESET_ID = '_dynamic';

/** Поле условия, в которое подставляются хосты: страницы-источники запроса или сама страница. */
export type EntityDomainField = 'initiatorDomains' | 'requestDomains';

export interface EntityRuleTemplate {
  /** Список, из которого правило: включается и выключается вместе с ним. */
  readonly list: FilterListId;
  /** Entity («site.*»), для хостов которых создаётся правило. */
  readonly entities: readonly string[];
  readonly field: EntityDomainField;
  /** Правило DNR без id и без поля field (его заполняет service worker). */
  readonly rule: {
    readonly priority: number;
    readonly action: object;
    readonly condition: object;
  };
}

export interface EntityRulesFile {
  /** Сначала блокирующие шаблоны (block и подмена на заглушку), затем остальные. */
  readonly templates: readonly EntityRuleTemplate[];
  /** Сколько первых шаблонов — блокирующие (для счётчика в popup). */
  readonly blockCount: number;
}

/** Запомненные хосты: [entity, домен], от старых к новым. */
export type EntityHosts = readonly (readonly [string, string])[];

/** Ключ chrome.storage.local для EntityHosts. */
export const ENTITY_HOSTS_KEY = 'entityHosts';
/** Больше не храним: самые старые записи вытесняются. */
export const MAX_ENTITY_HOSTS = 500;

/**
 * Все entity, под которые хост подходит по написанию: пары [entity, домен]. Домен — та часть
 * хоста, которой соответствует entity: у «www.site.co.uk» для «site.*» это «site.co.uk» (правило
 * DNR с таким доменом покрывает и поддомены). Совпадение «широкое»: сюда попадает и
 * [«oxy.*», «oxy.company.com»] — см. isExactEntityMatch.
 */
export function hostEntities(host: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const domain of hostnameChain(host)) {
    for (let end = domain.lastIndexOf('.'); end > 0; end = domain.lastIndexOf('.', end - 1)) {
      pairs.push([`${domain.slice(0, end)}.*`, domain]);
    }
  }
  return pairs;
}

/**
 * Точное ли совпадение: часть домена, которую entity заменяет на «*», похожа на публичный
 * суффикс. Списка публичных суффиксов в пакете нет, а без проверки «oxy.*» подошёл бы хосту
 * oxy.company.com и «radio.*» — radio.ya.ru. Поэтому правило такое:
 * - всё, что блокирует, закрывает или меняет запрос, действует только при точном совпадении;
 * - всё, что разрешает (исключения), — и при широком: лишнее исключение на чужом сайте лишь
 *   пропустит рекламу, а недостающее на своём (site.pp.ua, site.pages.dev) сломало бы сайт.
 */
export function isExactEntityMatch(entity: string, domain: string): boolean {
  // entity — «имя.*», домен — «имя.суффикс».
  return isPublicSuffixLike(domain.slice(entity.length - 1));
}

/** Какие из заданных entity подходят хосту (широкое совпадение): пары [entity, домен]. */
export function matchEntities(host: string, entities: ReadonlySet<string>): [string, string][] {
  return hostEntities(host).filter(([entity]) => entities.has(entity));
}

/** Шаблон разрешает запросы (исключение), а не блокирует и не меняет их. */
export function isPermissiveTemplate(template: Pick<EntityRuleTemplate, 'rule'>): boolean {
  const type = (template.rule.action as { type?: unknown }).type;
  return type === 'allow' || type === 'allowAllRequests';
}

/** Добавляет пары; при переполнении вытесняет самые старые. Без новых пар возвращает тот же список. */
export function addEntityHosts(
  learned: EntityHosts,
  pairs: readonly (readonly [string, string])[],
): EntityHosts {
  const fresh = pairs.filter(([e, d]) => !learned.some(([le, ld]) => le === e && ld === d));
  if (fresh.length === 0) return learned;
  const next = [...learned, ...fresh];
  return next.slice(Math.max(0, next.length - MAX_ENTITY_HOSTS));
}

/** Проверка данных из хранилища: повреждённые записи отбрасываются. */
export function normalizeEntityHosts(raw: unknown): EntityHosts {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[])
    .filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string',
    )
    .slice(-MAX_ENTITY_HOSTS);
}

export interface EntityDynamicRule {
  readonly id: number;
  readonly priority: number;
  readonly action: object;
  readonly condition: object;
}

/**
 * Динамические правила для запомненных хостов: по правилу на шаблон включённого списка, у
 * которого есть хотя бы один хост. Блокирующим шаблонам хост годится только при точном
 * совпадении с entity, разрешающим — при любом (см. isExactEntityMatch). Домены отсортированы —
 * правило не меняется от порядка визитов.
 */
export function entityDynamicRules(
  file: EntityRulesFile,
  enabledLists: readonly FilterListId[],
  learned: EntityHosts,
): EntityDynamicRule[] {
  const byEntity = new Map<string, { domain: string; exact: boolean }[]>();
  for (const [entity, domain] of learned) {
    const hosts = byEntity.get(entity) ?? [];
    hosts.push({ domain, exact: isExactEntityMatch(entity, domain) });
    byEntity.set(entity, hosts);
  }
  const lists = new Set<string>(enabledLists);
  const rules: EntityDynamicRule[] = [];
  file.templates.forEach((template, index) => {
    if (!lists.has(template.list)) return;
    const permissive = isPermissiveTemplate(template);
    const domains = new Set<string>();
    for (const entity of template.entities) {
      for (const host of byEntity.get(entity) ?? []) {
        if (permissive || host.exact) domains.add(host.domain);
      }
    }
    if (domains.size === 0) return;
    rules.push({
      id: ENTITY_RULE_ID_BASE + index,
      priority: template.rule.priority,
      action: template.rule.action,
      condition: { ...template.rule.condition, [template.field]: [...domains].sort() },
    });
  });
  return rules;
}

/** Диапазон id блокирующих динамических правил (для счётчика заблокированного в popup). */
export function entityBlockIdRange(file: Pick<EntityRulesFile, 'blockCount'>): {
  readonly firstId: number;
  readonly blockMaxId: number;
} {
  return { firstId: ENTITY_RULE_ID_BASE, blockMaxId: ENTITY_RULE_ID_BASE + file.blockCount - 1 };
}
