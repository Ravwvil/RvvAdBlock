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

export type DomainType = 'firstParty' | 'thirdParty';

export type DnrActionType = 'block' | 'allow' | 'allowAllRequests';

export interface DnrCondition {
  urlFilter?: string;
  regexFilter?: string;
  isUrlFilterCaseSensitive?: boolean;
  initiatorDomains?: string[];
  excludedInitiatorDomains?: string[];
  requestDomains?: string[];
  resourceTypes?: ResourceType[];
  excludedResourceTypes?: ResourceType[];
  domainType?: DomainType;
}

export interface DnrRule {
  id: number;
  priority: number;
  action: { type: DnrActionType };
  condition: DnrCondition;
}

/** Правило до присвоения id. */
export type DnrRuleDraft = Omit<DnrRule, 'id'>;

/**
 * Приоритеты правил из списков. При равном приоритете Chrome ставит allow/allowAllRequests
 * выше block, поэтому обычные исключения (@@) могут иметь тот же приоритет, что и блокировки.
 * $important-блокировка перебивает обычные исключения, $important-исключение — всё.
 * Белый список пользователя (динамическое правило) имеет приоритет выше любого из этих.
 */
export const PRIORITY = {
  block: 1,
  allow: 1,
  blockImportant: 2,
  allowImportant: 3,
} as const;
