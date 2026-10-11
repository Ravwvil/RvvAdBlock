// Запомненные хосты: пары [ключ, хост] в chrome.storage.local, от старых к новым. Так помнятся
// хосты, подошедшие под правила, которые нельзя применить заранее: ключ — entity («site.*») у
// сетевых правил (entity-rules.ts) или id бандла у скриптлетов (scriptlets.ts).

export type HostPairs = readonly (readonly [string, string])[];

/** Больше не храним: самые старые пары вытесняются. */
export const MAX_HOST_PAIRS = 500;

/** Добавляет пары; при переполнении вытесняет самые старые. Без новых пар возвращает тот же список. */
export function addHostPairs(known: HostPairs, pairs: HostPairs): HostPairs {
  const fresh = pairs.filter(([key, host]) => !known.some(([k, h]) => k === key && h === host));
  if (fresh.length === 0) return known;
  return [...known, ...fresh].slice(-MAX_HOST_PAIRS);
}

/** Проверка данных из хранилища: повреждённые записи отбрасываются. */
export function normalizeHostPairs(raw: unknown): HostPairs {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[])
    .filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string',
    )
    .slice(-MAX_HOST_PAIRS);
}
