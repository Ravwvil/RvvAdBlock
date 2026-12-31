// Сообщения между страницами расширения (popup, настройки), content script и service worker.
import type { FilterListId } from './filter-lists.ts';
import type { ProceduralFilter } from './procedural.ts';
import type { PathException, HideMode } from './cosmetic-path.ts';
import type { Settings } from './settings.ts';
import type { SiteMode } from './site-scope.ts';

/** Запросы от страниц расширения. Изменяющие запросы SW принимает только от них. */
export type UiRequest =
  | { readonly type: 'getSettings' }
  | { readonly type: 'setEnabled'; readonly enabled: boolean }
  /** Добавить сайт в белый список (host — домен или адрес, SW проверит сам). */
  | { readonly type: 'allowSite'; readonly host: string }
  /** Снять защиту-исключение с хоста: удаляются все записи, которые его покрывают. */
  | { readonly type: 'disallowSite'; readonly host: string }
  /** Удалить конкретную запись белого списка (страница настроек). */
  | { readonly type: 'removeAllowlistEntry'; readonly host: string }
  /** Режим работы: только на выбранных сайтах или везде, кроме белого списка. */
  | { readonly type: 'setMode'; readonly mode: SiteMode }
  /** Включить защиту на сайте (режим «selected»): добавить его в список сайтов. */
  | { readonly type: 'enableSite'; readonly host: string }
  /** Выключить защиту на сайте: удаляются все записи списка сайтов, которые его покрывают. */
  | { readonly type: 'disableSite'; readonly host: string }
  /** Удалить конкретную запись списка сайтов (страница настроек). */
  | { readonly type: 'removeSiteEntry'; readonly host: string }
  | { readonly type: 'setRulesetEnabled'; readonly id: FilterListId; readonly enabled: boolean }
  /** Убирать или нет рекламу в плеере YouTube. */
  | { readonly type: 'setYoutubeAds'; readonly enabled: boolean }
  /** YouTube: правила uBlock Origin из списков (true) или встроенный скрипт (false). */
  | { readonly type: 'setYoutubeFromLists'; readonly enabled: boolean }
  /** Включить или выключить скриптлеты из встроенных списков. */
  | { readonly type: 'setScriptlets'; readonly enabled: boolean }
  /** Включить или выключить закрытие всплывающих окон с рекламой. */
  | { readonly type: 'setPopups'; readonly enabled: boolean }
  /** Заменить все настройки настройками из файла (страница настроек, см. settings-file.ts). */
  | { readonly type: 'importSettings'; readonly settings: Settings };

/**
 * Запрос от content script: применить косметику к документу-отправителю. token — имя
 * атрибута-маркера для процедурных фильтров (случайное для каждого документа).
 */
export interface CosmeticRequest {
  readonly type: 'cosmetic:request';
  readonly token?: string;
  /**
   * Только из фреймов: хост страницы, в которой находится фрейм, как его видит content script.
   * Service worker использует его для страниц, которые Chrome загружает заранее (пререндер): у
   * них sender.tab указывает на другую страницу (см. src/background/sender.ts).
   */
  readonly top?: string | null;
}

/** Ответ на cosmetic:request: процедурные фильтры, которые выполняет content script. */
export interface CosmeticResponse {
  readonly procedural: readonly ProceduralFilter[];
  /** Только для документов с исключениями по пути. top задаётся во фреймах с такими исключениями у страницы. */
  readonly paths?: { readonly own: readonly PathException[]; readonly top?: HideMode };
}

/** Сколько class и id content script отправляет в одном сообщении. */
export const SURVEY_MAX_TOKENS = 2000;
/** Длина «.class» или «#id», длиннее которой простых общих селекторов в списках нет. */
export const SURVEY_MAX_TOKEN_LENGTH = 100;

/**
 * Запрос от content script: на странице появились новые class и id — вставить простые общие
 * селекторы скрытия, которые им соответствуют (см. SIMPLE_SELECTOR_RE в cosmetic-format.ts).
 */
export interface SurveyRequest {
  readonly type: 'cosmetic:survey';
  readonly token?: string;
  /** «.class» и «#id» со страницы; в режиме совместимости — в нижнем регистре. */
  readonly tokens: readonly string[];
  /** Страница в режиме совместимости: class и id сравниваются без учёта регистра. */
  readonly quirks?: boolean;
  /** Как в CosmeticRequest: только из фреймов. */
  readonly top?: string | null;
}

/** stop — общие селекторы на этой странице не применяются, наблюдать за ней дальше незачем. */
export interface SurveyResponse {
  readonly stop?: boolean;
}

/**
 * Запрос от content script главного фрейма: показать на значке вкладки, работает ли защита на её
 * сайте (src/background/action.ts). Данных в нём нет: что показать, service worker решает сам.
 */
export interface ActionRefreshRequest {
  readonly type: 'action:refresh';
}

/**
 * Запрос popup: что списки делают на сайте host (ответ — SiteInfo из site-info.ts). Принимается
 * только от страниц расширения.
 */
export interface SiteInfoRequest {
  readonly type: 'siteInfo';
  readonly host: string;
}

/** Коды ошибок совпадают с ключами локализации в _locales. */
export type ErrorCode =
  | 'errorInvalidHost'
  | 'errorAllowlistFull'
  | 'errorForbidden'
  | 'errorBadRequest'
  | 'errorPending'
  | 'errorUnknown';

/** Ошибка с кодом: service worker превращает её в ответ, страница — в текст для пользователя. */
export class RpcError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

export type UiResponse =
  | { readonly ok: true; readonly settings: Settings }
  /**
   * Настройки сохранены, но применить их сразу не удалось (например, не читался файл пакета):
   * страница показывает их как действующие с предупреждением, service worker повторяет
   * сверку при следующем пробуждении.
   */
  | { readonly ok: true; readonly settings: Settings; readonly pending: true }
  | { readonly ok: false; readonly error: ErrorCode };
