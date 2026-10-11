// Что расширение делает на сайте вкладки, кроме блокировки запросов, — для popup: правила списков
// для этого сайта и окна с рекламой, которые оно закрыло.

/** Ответ service worker на запрос «siteInfo». */
export interface SiteInfo {
  /** Сколько правил скрытия, стилей и процедурных фильтров в списках именно для этого сайта. */
  readonly cosmetic: number;
  /** Скриптлеты, у которых в списках есть правила для этого сайта (общие правила не в счёт). */
  readonly scriptlets: readonly string[];
}

/** Закрытое окно с рекламой. Хранится только хост: адрес целиком расширению не нужен. */
export interface ClosedPopup {
  /** Вкладка, страница которой открыла окно. */
  readonly tabId: number;
  /** Хост этой страницы: журнал показывается, пока вкладка остаётся на том же сайте. */
  readonly source: string;
  /** Хост закрытого окна. */
  readonly host: string;
}

/**
 * Ключ chrome.storage.session: журнал живёт в памяти до перезапуска браузера и на диск не
 * попадает. Вкладки окна инкогнито в него не записываются.
 */
export const CLOSED_POPUPS_KEY = 'closedPopups';
/** Больше не храним: самые старые записи вытесняются. */
export const MAX_CLOSED_POPUPS = 100;

/** Проверка данных из хранилища: повреждённые записи отбрасываются. */
export function normalizeClosedPopups(raw: unknown): ClosedPopup[] {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[])
    .filter((entry): entry is ClosedPopup => {
      if (typeof entry !== 'object' || entry === null) return false;
      const e = entry as Record<string, unknown>;
      return (
        typeof e.tabId === 'number' && typeof e.source === 'string' && typeof e.host === 'string'
      );
    })
    .slice(-MAX_CLOSED_POPUPS);
}

export function addClosedPopup(log: readonly ClosedPopup[], entry: ClosedPopup): ClosedPopup[] {
  return [...log, entry].slice(-MAX_CLOSED_POPUPS);
}

/** Окна, закрытые у страницы сайта source во вкладке tabId: хост и сколько раз, частые — выше. */
export function closedPopupsOf(
  log: readonly ClosedPopup[],
  tabId: number,
  source: string,
): { host: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of log) {
    if (entry.tabId !== tabId || entry.source !== source) continue;
    counts.set(entry.host, (counts.get(entry.host) ?? 0) + 1);
  }
  return [...counts]
    .map(([host, count]) => ({ host, count }))
    .sort((a, b) => b.count - a.count || (a.host < b.host ? -1 : 1));
}
