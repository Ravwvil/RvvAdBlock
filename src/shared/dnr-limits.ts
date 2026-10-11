// Лимиты chrome.declarativeNetRequest.
// Источник: https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
// Сверено с документацией 23.09.2026. Значения продублированы здесь, потому что сборка
// выполняется в Node, где объекта chrome нет. При обновлении Chrome — сверить заново.

/** Максимум статических rulesets в "rule_resources". */
export const MAX_NUMBER_OF_STATIC_RULESETS = 100;

/** Максимум одновременно включённых статических rulesets. */
export const MAX_NUMBER_OF_ENABLED_STATIC_RULESETS = 50;

/**
 * Гарантированное число статических правил на все включённые rulesets вместе. Сверх него Chrome
 * выделяет правила из общего пула всех расширений, пока там есть место. Поэтому в манифесте
 * включены только списки, которые укладываются в этот лимит (manifestEnabled в
 * src/converter/limits.ts), остальные включает service worker.
 */
export const GUARANTEED_MINIMUM_STATIC_RULES = 30_000;

/** Максимум regex-правил; статические и динамические правила считаются раздельно. */
export const MAX_NUMBER_OF_REGEX_RULES = 1000;

/** Максимум «небезопасных» динамических правил (redirect, modifyHeaders…). */
export const MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES = 5000;
