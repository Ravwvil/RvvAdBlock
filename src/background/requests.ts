// Проверка входящих сообщений: service worker не полагается на то, что запрос собран правильно.
// Типы сообщений — src/shared/messages.ts.
import { isRecord } from '../shared/settings.ts';
import { isFilterListId } from '../shared/filter-lists.ts';
import {
  SURVEY_MAX_TOKEN_LENGTH,
  SURVEY_MAX_TOKENS,
  type ActionRefreshRequest,
  type CosmeticRequest,
  type SiteInfoRequest,
  type SurveyRequest,
  type UiRequest,
} from '../shared/messages.ts';

/** Предельная длина имени хоста (RFC 1035). */
const MAX_HOST_LENGTH = 253;

function fields(message: unknown): Record<string, unknown> | null {
  return typeof message === 'object' && message !== null
    ? (message as Record<string, unknown>)
    : null;
}

/** Поле top: его присылают только фреймы; null — страница не http(s). */
function isReportedTop(top: unknown): boolean {
  return (
    top === undefined || top === null || (typeof top === 'string' && top.length <= MAX_HOST_LENGTH)
  );
}

export function isCosmeticRequest(message: unknown): message is CosmeticRequest {
  const m = fields(message);
  return (
    m?.type === 'cosmetic:request' &&
    (m.token === undefined || typeof m.token === 'string') &&
    isReportedTop(m.top)
  );
}

export function isSurveyRequest(message: unknown): message is SurveyRequest {
  const m = fields(message);
  return (
    m?.type === 'cosmetic:survey' &&
    (m.token === undefined || typeof m.token === 'string') &&
    Array.isArray(m.tokens) &&
    m.tokens.length <= SURVEY_MAX_TOKENS &&
    m.tokens.every((t) => typeof t === 'string' && t.length <= SURVEY_MAX_TOKEN_LENGTH) &&
    (m.quirks === undefined || typeof m.quirks === 'boolean') &&
    isReportedTop(m.top)
  );
}

export function isActionRefresh(message: unknown): message is ActionRefreshRequest {
  return fields(message)?.type === 'action:refresh';
}

export function isSiteInfoRequest(message: unknown): message is SiteInfoRequest {
  const m = fields(message);
  return m?.type === 'siteInfo' && typeof m.host === 'string' && m.host.length <= MAX_HOST_LENGTH;
}

export function isUiRequest(message: unknown): message is UiRequest {
  const m = fields(message);
  switch (m?.type) {
    case 'getSettings':
      return true;
    case 'setEnabled':
    case 'setYoutubeAds':
    case 'setYoutubeFromLists':
    case 'setScriptlets':
    case 'setPopups':
      return typeof m.enabled === 'boolean';
    case 'allowSite':
    case 'disallowSite':
    case 'removeAllowlistEntry':
    case 'enableSite':
    case 'disableSite':
    case 'removeSiteEntry':
      // Сюда приходит и адрес страницы целиком, поэтому предел — как у адреса.
      return typeof m.host === 'string' && m.host.length <= 2048;
    case 'setMode':
      return m.mode === 'selected' || m.mode === 'all';
    case 'setRulesetEnabled':
      return isFilterListId(m.id) && typeof m.enabled === 'boolean';
    case 'importSettings': {
      // Неполный объект normalizeSettings молча дополнит умолчаниями — все списки и сайты
      // сбросятся. Те же обязательные поля, что у разбора файла (settings-file.ts); поля,
      // появившиеся позже, могут отсутствовать — их нормализация дополнит.
      const settings = m.settings;
      return (
        isRecord(settings) &&
        typeof settings.enabled === 'boolean' &&
        Array.isArray(settings.sites) &&
        Array.isArray(settings.allowlist)
      );
    }
    default:
      return false;
  }
}
