// Удаление рекламы из данных плеера YouTube.
// Ролики-вставки YouTube приходят не отдельными запросами, которые можно заблокировать через DNR,
// а внутри ответа плеера (ytInitialPlayerResponse, /youtubei/v1/player) в полях adPlacements,
// adSlots и playerAds. Если убрать эти поля до того, как их прочитает плеер, реклама не показывается.
// Тот же приём используют правила uBlock Origin (json-prune / set для youtube.com).

type JsonObject = Record<string, unknown>;

/** Поля ответа плеера, в которых приходит реклама. */
export const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds'] as const;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null;
}

function stripAdKeys(response: JsonObject): boolean {
  let changed = false;
  for (const key of AD_KEYS) {
    if (key in response) {
      delete response[key];
      changed = true;
    }
  }
  return changed;
}

/** Рекламный ролик в ленте Shorts: entries[].command.reelWatchEndpoint.adClientParams.isAd. */
function isAdReel(entry: unknown): boolean {
  if (!isObject(entry) || !isObject(entry.command)) return false;
  const endpoint = entry.command.reelWatchEndpoint;
  if (!isObject(endpoint) || !isObject(endpoint.adClientParams)) return false;
  return Boolean(endpoint.adClientParams.isAd);
}

function pruneReelEntries(response: JsonObject): boolean {
  const entries = response.entries;
  if (!Array.isArray(entries) || !entries.some(isAdReel)) return false;
  // Меняем массив на месте: на него уже могут ссылаться.
  const kept: unknown[] = entries.filter((entry) => !isAdReel(entry));
  entries.splice(0, entries.length, ...kept);
  return true;
}

function pruneObject(value: JsonObject): boolean {
  let changed = stripAdKeys(value);
  // Обёртки ответа (/next, /get_watch) кладут ответ плеера в поле playerResponse.
  if (isObject(value.playerResponse)) changed = stripAdKeys(value.playerResponse) || changed;
  return pruneReelEntries(value) || changed;
}

/**
 * Убирает рекламу из разобранного JSON: ответа плеера, его обёрток или ленты Shorts.
 * Меняет значение на месте и возвращает true, если что-то удалено. Прочие данные не трогает.
 */
export function pruneAds(value: unknown): boolean {
  if (Array.isArray(value)) {
    // /get_watch отдаёт массив частей: [{ playerResponse }, { response }].
    let changed = false;
    for (const item of value) if (isObject(item)) changed = pruneObject(item) || changed;
    return changed;
  }
  return isObject(value) && pruneObject(value);
}
