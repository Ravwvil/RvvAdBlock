// Лимиты chrome.declarativeNetRequest.
// Источник: https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
// Сверено с документацией 23.09.2026. Значения продублированы здесь, потому что сборка
// выполняется в Node, где объекта chrome нет. При обновлении Chrome — сверить заново.

/** Максимум статических rulesets в "rule_resources". */
export const MAX_NUMBER_OF_STATIC_RULESETS = 100;

/** Максимум одновременно включённых статических rulesets. */
export const MAX_NUMBER_OF_ENABLED_STATIC_RULESETS = 50;

/**
 * Гарантированное число статических правил на все включённые rulesets вместе.
 * Сверх него Chrome может выделить правила из общего пула всех расширений, но это не гарантировано,
 * поэтому сборка требует, чтобы ВСЕ наши rulesets вместе укладывались в этот лимит.
 */
export const GUARANTEED_MINIMUM_STATIC_RULES = 30_000;

/** Максимум regex-правил; статические и динамические правила считаются раздельно. */
export const MAX_NUMBER_OF_REGEX_RULES = 1000;

/** Каждое regex-правило после компиляции должно занимать меньше 2 КБ. */
export const MAX_REGEX_COMPILED_BYTES = 2048;

/** Максимум динамических правил (из них «небезопасных» — не больше 5000). */
export const MAX_NUMBER_OF_DYNAMIC_RULES = 30_000;
export const MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES = 5000;

/** Квота getMatchedRules: вызовов за интервал (вызовы по жесту пользователя не считаются). */
export const MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL = 20;
export const GETMATCHEDRULES_QUOTA_INTERVAL_MINUTES = 10;
