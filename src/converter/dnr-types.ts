// Подмножество типов declarativeNetRequest, которое генерирует конвертер.
// Свои типы (а не @types/chrome), потому что конвертер работает в Node на этапе сборки.

export type ResourceType =
  | 'main_frame'
  | 'sub_frame'
  | 'stylesheet'
  | 'script'
  | 'image'
  | 'font'
  | 'object'
  | 'xmlhttprequest'
  | 'ping'
  | 'csp_report'
  | 'media'
  | 'websocket'
  | 'webtransport'
  | 'webbundle'
  | 'other';

/** Все типы ресурсов DNR (для $all). */
export const ALL_RESOURCE_TYPES: readonly ResourceType[] = [
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'webtransport',
  'webbundle',
  'other',
];

export type RequestMethod =
  'connect' | 'delete' | 'get' | 'head' | 'options' | 'patch' | 'post' | 'put' | 'other';

export const REQUEST_METHODS: readonly RequestMethod[] = [
  'connect',
  'delete',
  'get',
  'head',
  'options',
  'patch',
  'post',
  'put',
  'other',
];

export type DomainType = 'firstParty' | 'thirdParty';

/** Условие по заголовку ответа (Chrome 128+). Без значений — заголовок просто есть. */
export interface DnrHeaderCondition {
  /** Имя заголовка в нижнем регистре. */
  header: string;
  /** Маски значения: «*» — любые символы, «?» — один или ни одного; регистр не учитывается. */
  values?: string[];
  /** Заголовок есть, но его значение не подходит ни под одну из масок. */
  excludedValues?: string[];
}

export interface DnrCondition {
  urlFilter?: string;
  regexFilter?: string;
  isUrlFilterCaseSensitive?: boolean;
  initiatorDomains?: string[];
  excludedInitiatorDomains?: string[];
  requestDomains?: string[];
  excludedRequestDomains?: string[];
  requestMethods?: RequestMethod[];
  excludedRequestMethods?: RequestMethod[];
  resourceTypes?: ResourceType[];
  excludedResourceTypes?: ResourceType[];
  domainType?: DomainType;
  /** Правило сверяется, когда получены заголовки ответа, а не перед запросом. */
  responseHeaders?: DnrHeaderCondition[];
}

export interface DnrHeaderInfo {
  header: string;
  operation: 'append' | 'set' | 'remove';
  value?: string;
}

export interface DnrRedirect {
  /** Заглушка из пакета: «/web_accessible_resources/noop.js». */
  extensionPath?: string;
  transform?: {
    /** '' — убрать весь query. */
    query?: string;
    queryTransform?: { removeParams: string[] };
  };
}

export type DnrAction =
  | { type: 'block' }
  | { type: 'allow' }
  | { type: 'allowAllRequests' }
  | { type: 'redirect'; redirect: DnrRedirect }
  | {
      type: 'modifyHeaders';
      requestHeaders?: DnrHeaderInfo[];
      responseHeaders?: DnrHeaderInfo[];
    };

export type DnrActionType = DnrAction['type'];

export interface DnrRule {
  id: number;
  priority: number;
  action: DnrAction;
  condition: DnrCondition;
}

/** Правило до присвоения id. */
export type DnrRuleDraft = Omit<DnrRule, 'id'>;

/**
 * Приоритеты правил из списков. При равном приоритете Chrome упорядочивает действия так:
 * allow/allowAllRequests > block > upgradeScheme > redirect. Отсюда:
 * - перенаправление на заглушку (2) побеждает обычную блокировку (1), но уступает исключению (2);
 * - удаление параметров из URL (1) уступает и блокировке, и исключению;
 * - $important-блокировка (3) перебивает обычные исключения, $important-исключение (4) — всё;
 * - modifyHeaders ($csp, $permissions, $cookie) применяется, только если нет сработавшего
 *   allow-правила с приоритетом не ниже его (3): обычные исключения его не отменяют.
 * Белый список пользователя (динамическое правило) имеет приоритет выше любого из этих.
 */
export const PRIORITY = {
  block: 1,
  removeparam: 1,
  redirect: 2,
  allow: 2,
  blockImportant: 3,
  modifyHeaders: 3,
  redirectImportant: 4,
  allowImportant: 4,
} as const;

/** Максимальный приоритет правил из списков (белый список должен быть выше). */
export const MAX_LIST_PRIORITY = Math.max(...Object.values(PRIORITY));

/** Правило «блокирует» запрос: block или подмена на заглушку (их считает popup). */
export function isBlockingRule(rule: Pick<DnrRuleDraft, 'action'>): boolean {
  return (
    rule.action.type === 'block' ||
    (rule.action.type === 'redirect' && rule.action.redirect.extensionPath !== undefined)
  );
}
