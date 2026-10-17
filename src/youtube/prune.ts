// Удаление рекламы из данных плеера YouTube.
// Ролики-вставки YouTube приходят не отдельными запросами, которые можно заблокировать через DNR,
// а внутри ответа плеера (ytInitialPlayerResponse, /youtubei/v1/player) в полях adPlacements,
// adSlots и playerAds. Если убрать эти поля до того, как их прочитает плеер, реклама не показывается.
// Тот же приём используют правила uBlock Origin (json-prune / set для youtube.com).

type JsonObject = Record<string, unknown>;

/** Рекламные поля ответа плеера при первой загрузке страницы (ytInitialPlayerResponse). */
export const INITIAL_AD_KEYS = ['adPlacements', 'adSlots', 'playerAds'] as const;
/**
 * Рекламные поля, которые убираются из ответов плеера по сети. playerAds там не трогаем:
 * так сейчас делают правила uBO, удаление этого поля YouTube использует для обнаружения.
 */
export const RESPONSE_AD_KEYS = ['adPlacements', 'adSlots'] as const;

export type AdKey = (typeof INITIAL_AD_KEYS)[number];

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null;
}

function stripKeys(response: JsonObject, keys: readonly AdKey[]): boolean {
  let changed = false;
  for (const key of keys) {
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

function pruneReelEntries(container: unknown): boolean {
  if (!isObject(container)) return false;
  const entries = container.entries;
  if (!Array.isArray(entries) || !entries.some(isAdReel)) return false;
  // Меняем массив на месте: на него уже могут ссылаться.
  const kept: unknown[] = entries.filter((entry) => !isAdReel(entry));
  entries.splice(0, entries.length, ...kept);
  return true;
}

/** Убирает рекламные ролики из ленты Shorts (ответ reel_watch_sequence или его обёртка). */
export function pruneShorts(value: unknown): boolean {
  if (!isObject(value)) return false;
  const direct = pruneReelEntries(value);
  return pruneReelEntries(value.reelWatchSequenceResponse) || direct;
}

/**
 * Убирает рекламные карточки (элементы с adSlotRenderer) из всех itemSectionRenderer.contents на
 * любой глубине — как правило uBO для m.youtube.com:
 * json-edit-fetch-response, ..itemSectionRenderer.contents.*[?.adSlotRenderer].
 */
export function pruneAdSlotItems(value: unknown): boolean {
  if (Array.isArray(value)) {
    let changed = false;
    for (const item of value) changed = pruneAdSlotItems(item) || changed;
    return changed;
  }
  if (!isObject(value)) return false;
  let changed = false;
  const section = value.itemSectionRenderer;
  if (isObject(section) && Array.isArray(section.contents)) {
    const contents = section.contents as unknown[];
    const kept = contents.filter((item) => !(isObject(item) && item.adSlotRenderer));
    if (kept.length !== contents.length) {
      contents.splice(0, contents.length, ...kept);
      changed = true;
    }
  }
  for (const child of Object.values(value)) changed = pruneAdSlotItems(child) || changed;
  return changed;
}

function pruneObject(value: JsonObject, keys: readonly AdKey[]): boolean {
  let changed = stripKeys(value, keys);
  // Обёртки ответа (/next, /get_watch) кладут ответ плеера в поле playerResponse.
  if (isObject(value.playerResponse)) changed = stripKeys(value.playerResponse, keys) || changed;
  return pruneShorts(value) || changed;
}

/**
 * Убирает рекламу из разобранного JSON: ответа плеера, его обёрток или ленты Shorts.
 * Меняет значение на месте и возвращает true, если что-то удалено. Прочие данные не трогает.
 */
export function pruneAds(value: unknown, keys: readonly AdKey[] = INITIAL_AD_KEYS): boolean {
  if (Array.isArray(value)) {
    // /get_watch отдаёт массив частей: [{ playerResponse }, { response }].
    let changed = false;
    for (const item of value) if (isObject(item)) changed = pruneObject(item, keys) || changed;
    return changed;
  }
  return isObject(value) && pruneObject(value, keys);
}
