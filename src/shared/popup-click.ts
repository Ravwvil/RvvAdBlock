// Запись о последнем нажатии во фрейме: content script её пишет, service worker читает через
// chrome.scripting.executeScript в том же изолированном мире (см. src/background/popups.ts).
// Модуль без зависимостей: его подключает content script, который должен оставаться маленьким.

/** Имя свойства глобального объекта изолированного мира, в котором лежит запись. */
export const CLICK_RECORD_KEY = '__rvvLastClick';

/** В этот интервал доверенное нажатие прекращает наблюдение за новой вкладкой. */
export interface PopupWatch {
  readonly type: 'popup:watch';
  readonly from: number;
  readonly until: number;
}

export function isPopupWatch(value: unknown): value is PopupWatch {
  if (!value || typeof value !== 'object' || !('type' in value)) return false;
  return (
    value.type === 'popup:watch' &&
    'from' in value &&
    typeof value.from === 'number' &&
    Number.isSafeInteger(value.from) &&
    'until' in value &&
    typeof value.until === 'number' &&
    Number.isSafeInteger(value.until) &&
    value.from < value.until
  );
}

export const KEEP_POPUP = 'popup:keep';

export interface ClickRecord {
  /** Date.now() в момент нажатия. */
  readonly time: number;
  /** Адрес ссылки, на которую нажали; '' — нажатие не на ссылку. */
  readonly href: string;
}
